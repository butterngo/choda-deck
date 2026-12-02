import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import Database from 'better-sqlite3'
import { startCompanionServer, COMPANION_BIND, type CompanionServerHandle } from './server'
import type { CompanionServices } from './shared/service-factory'
import type { BackendTaskService } from '../../core/domain/backend-task-service.interface'
import { ensureLoopStatusColumns, writeLoopHeartbeat } from '../../core/sync/sync-loop-status'
import { CaptureNotFoundError, UnimplementedDestinationError } from './shared/capture/capture-contract'
import { COMPANION_MODULES, routesOf } from './registry'

// The health route reads only `_sync_state` and the loop-status columns.
function fixtureDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE _sync_state (id INTEGER PRIMARY KEY CHECK (id = 0), last_pull_at INTEGER NOT NULL DEFAULT 0)`)
  db.exec('INSERT INTO _sync_state (id, last_pull_at) VALUES (0, 0)')
  ensureLoopStatusColumns(db)
  return db
}

// Minimal fake — the router only touches these read methods.
const fakeSvc = {
  listProjects: async () => [{ id: 'choda-deck' }],
  findInbox: async () => [{ id: 'INBOX-1' }],
  findConversations: async () => [{ id: 'CONV-1' }],
  findWorkspaces: async () => [{ id: 'w1', projectId: 'choda-deck', label: 'Main', cwd: 'C:/x', archivedAt: null }],
  // TASK-1779 — the commits route resolves a workspace through this. Absent, it
  // throws a TypeError and the route 500s while every unit test stays green;
  // that is exactly how TASK-1748 shipped a route that 500'd for every task.
  getWorkspace: async (id: string) =>
    id === 'w1' ? { id, projectId: 'choda-deck', label: 'Main', cwd: 'C:/definitely-not-here', archivedAt: null } : null
} as unknown as BackendTaskService

describe('companion http server', () => {
  let handle: CompanionServerHandle
  let base: string
  const db = fixtureDb()

  beforeAll(async () => {
    writeLoopHeartbeat(db, {
      at: new Date().toISOString(),
      pulled: true,
      reachable: true,
      jwtState: 'refresh'
    })
    const services: CompanionServices = {
      svc: fakeSvc,
      db,
      dbPath: ':memory:',
      intervalMs: 30000,
      bridgeToken: 'test-token',
      close: () => db.close()
    }
    handle = await startCompanionServer(services, 0)
    base = `http://${COMPANION_BIND}:${handle.address.port}`
  })

  afterAll(async () => {
    await handle.close()
    db.close()
  })

  it('binds to 127.0.0.1 only', () => {
    expect(handle.address.bind).toBe('127.0.0.1')
  })

  it('serves the read endpoints', async () => {
    expect(await (await fetch(`${base}/projects`)).json()).toEqual({ projects: [{ id: 'choda-deck' }] })
    expect(await (await fetch(`${base}/inbox`)).json()).toEqual({ inbox: [{ id: 'INBOX-1' }] })
    expect(await (await fetch(`${base}/conversations`)).json()).toEqual({
      conversations: [{ id: 'CONV-1' }]
    })
    expect(await (await fetch(`${base}/workspaces`)).json()).toEqual({
      workspaces: [{ id: 'w1', projectId: 'choda-deck', label: 'Main', cwd: 'C:/x', archivedAt: null }]
    })
  })

  // TASK-1779 — WIRING, not behaviour. The handler's own suite covers parsing and
  // status codes against a real repo; what only a real router can prove is that
  // the route is reachable at all. A 404 here means the registration is missing,
  // and no amount of unit coverage would have said so.
  it('reaches the commits route through the real router', async () => {
    const res = await fetch(`${base}/workspaces/w1/commits`, {
      headers: { 'x-choda-bridge-token': 'test-token' }
    })
    // The fixture cwd does not exist, so 409 is the correct answer — and it
    // proves the handler ran rather than the router falling through.
    expect(res.status).toBe(409)
    expect((await res.json()).cwd).toBe('C:/definitely-not-here')
  })

  it('gates the commits route on the bridge token', async () => {
    const res = await fetch(`${base}/workspaces/w1/commits`)
    expect(res.status).toBe(401)
  })

  it('serves health with no credential in the body', async () => {
    const res = await fetch(`${base}/sync/health`)
    const body = await res.json()
    expect(body.loopAlive).toBe(true)
    expect(Object.keys(body).sort()).toEqual(['jwtState', 'lastPullAgeSec', 'loopAlive', 'reachable'])
    // jwtState is a posture label, never a token value
    expect(JSON.stringify(body)).not.toMatch(/Bearer|eyJ|token/i)
  })

  // TASK-3201 — the web checks a route id against this manifest instead of guessing
  // from a 404 body, so it must be exactly the registry's route ids.
  it('/healthz lists every registry route id', async () => {
    const body = await (await fetch(`${base}/healthz`)).json()
    expect(body.ok).toBe(true)
    const expected = routesOf(COMPANION_MODULES).map((r) => r.id)
    expect(new Set(body.routes)).toEqual(new Set(expected))
    expect(body.routes).toHaveLength(expected.length)
    expect(body.routes).toContain('status.healthz')
  })

  it('/healthz names the bundle the process was launched from and its pid', async () => {
    const body = await (await fetch(`${base}/healthz`)).json()
    expect(body.bundle).toBe(process.argv[1] ?? null)
    expect(body.pid).toBe(process.pid)
  })

  it('404s an unknown path and 405s a non-GET', async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404)
    expect((await fetch(`${base}/projects`, { method: 'POST' })).status).toBe(405)
  })

  // TASK-3594 — the screens these served were removed from the web app, and the
  // routes went with them. A 404 (not a 401 or a 501) proves no handler claimed
  // the path: the router fell through to its default.
  it.each([
    '/knowledge',
    '/graph/edges',
    '/docker/containers',
    '/workspace-symbols/main',
    '/assistant/health',
    '/sync/ledger',
    '/activity/digests',
    '/sync/log',
    '/vault/notes',
    '/search?q=x',
    '/workflow/focus?workspaceId=w1',
    '/tasks',
    '/workspace-docs?workspaceId=w1',
    '/claude-config'
  ])('answers 404 to the removed route GET %s', async (p) => {
    const res = await fetch(`${base}${p}`, { headers: { 'x-choda-bridge-token': 'test-token' } })
    expect(res.status).toBe(404)
    // TASK-3596 — the router's own 404 names itself and the raw path.
    expect(await res.json()).toEqual({ error: 'route-not-found', path: p.split('?')[0] })
  })

  it('no longer runs the removed mutating sync routes', async () => {
    for (const p of ['/sync/pull', '/sync/push']) {
      const res = await fetch(`${base}${p}`, { method: 'POST' })
      // TASK-3596 — no route owns the path at all, so the router answers 404
      // (the old router's catch-all GET-only guard answered 405); never 200.
      expect(res.status, p).toBe(404)
    }
  })

  // TASK-1330 — capture bridge on the no-dispatcher fixture.
  const capture = (body: unknown, token = 'test-token'): Promise<Response> =>
    fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-choda-bridge-token': token },
      body: JSON.stringify(body)
    })
  const validBody = { kind: 'text', destination: 'inbox', payload: 'hello', sourceUrl: 'http://x' }

  it('POST /capture 401s a missing/bad token', async () => {
    const noHeader = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(validBody)
    })
    expect(noHeader.status).toBe(401)
    expect((await capture(validBody, 'wrong')).status).toBe(401)
  })

  it('POST /capture 415s a non-JSON content-type', async () => {
    const res = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'x-choda-bridge-token': 'test-token' },
      body: 'nope'
    })
    expect(res.status).toBe(415)
  })

  it('POST /capture 400s malformed contract', async () => {
    expect((await capture({ kind: 'bogus', destination: 'inbox', payload: 'x', sourceUrl: 'http://x' })).status).toBe(400)
    expect((await capture({ kind: 'text', destination: 'nope', payload: 'x', sourceUrl: 'http://x' })).status).toBe(400)
    expect((await capture({ kind: 'text', destination: 'inbox', sourceUrl: 'http://x' })).status).toBe(400)
    expect((await capture({ kind: 'text', destination: 'inbox', payload: 'x' })).status).toBe(400)
  })

  it('POST /capture 413s an over-cap body', async () => {
    const big = { ...validBody, payload: 'x'.repeat(64 * 1024 + 1) }
    expect((await capture(big)).status).toBe(413)
  })

  it('POST /capture 501s a well-formed capture when no dispatcher is wired', async () => {
    const res = await capture(validBody)
    expect(res.status).toBe(501)
    expect((await res.json()).error).toMatch(/not implemented/i)
  })
})

describe('companion http server — capture dispatch', () => {
  it('routes a valid capture through the dispatcher and 501s an unimplemented destination', async () => {
    const db = fixtureDb()
    const services: CompanionServices = {
      svc: fakeSvc,
      db,
      dbPath: ':memory:',
      intervalMs: 30000,
      bridgeToken: 'tok',
      dispatch: {
        dispatch: async (c) => {
          if (c.destination === 'knowledge') throw new UnimplementedDestinationError('knowledge')
          return { id: 'INBOX-9', destination: c.destination }
        }
      },
      close: () => db.close()
    }
    const handle = await startCompanionServer(services, 0)
    const base = `http://${COMPANION_BIND}:${handle.address.port}`
    const post = (body: unknown): Promise<Response> =>
      fetch(`${base}/capture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-choda-bridge-token': 'tok' },
        body: JSON.stringify(body)
      })
    try {
      const ok = await post({ kind: 'text', destination: 'inbox', payload: 'hi', sourceUrl: 'http://x' })
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ id: 'INBOX-9', destination: 'inbox' })

      const notImpl = await post({ kind: 'text', destination: 'knowledge', payload: 'hi', sourceUrl: 'http://x' })
      expect(notImpl.status).toBe(501)
    } finally {
      await handle.close()
      db.close()
    }
  })

  // TASK-1425 — a dispatcher CaptureNotFoundError must surface as 404, not fall
  // through the rethrow at the bottom of the capture route into a blanket 500.
  it('404s a capture naming a project that does not exist', async () => {
    const db = fixtureDb()
    const services: CompanionServices = {
      svc: fakeSvc,
      db,
      dbPath: ':memory:',
      intervalMs: 30000,
      bridgeToken: 'tok',
      dispatch: {
        dispatch: async () => {
          throw new CaptureNotFoundError('project "nope" does not exist')
        }
      },
      close: () => db.close()
    }
    const handle = await startCompanionServer(services, 0)
    try {
      const res = await fetch(`http://${COMPANION_BIND}:${handle.address.port}/capture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-choda-bridge-token': 'tok' },
        body: JSON.stringify({
          kind: 'text',
          destination: 'inbox',
          payload: { text: 'hi', projectId: 'nope' },
          sourceUrl: 'http://x'
        })
      })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'project "nope" does not exist' })
    } finally {
      await handle.close()
      db.close()
    }
  })
})
