// TASK-3596 — the router's own contract, over a fake module so a spy can prove a
// handler was NOT invoked: unknown path → 404 route-not-found, write route without
// the bridge token → 401, body over maxBody → 413, pattern-only match → 405, and
// params captured from the RAW url.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { request } from 'http'
import type Database from 'better-sqlite3'
import { startCompanionServer, COMPANION_BIND, type CompanionServerHandle } from './server'
import type { CompanionServices } from './shared/service-factory'
import type { CompanionModule, RouteContext } from './shared/types'
import type { BackendTaskService } from '../../core/domain/backend-task-service.interface'
import { sendJson } from './shared/http'

const TOKEN = 'router-token'
const seen = vi.fn<(ctx: RouteContext) => void>()

const handler = async (ctx: RouteContext): Promise<void> => {
  seen(ctx)
  sendJson(ctx.res, 200, { params: ctx.params, body: ctx.body?.toString('utf8') ?? null })
}

const fakeModule: CompanionModule = {
  id: 'fake',
  routes: [
    { id: 'fake.read', method: 'GET', pattern: '/things/:id', access: 'read', handler },
    { id: 'fake.files', method: 'GET', pattern: '/files/:ws/:path*', access: 'read', handler },
    {
      id: 'fake.write',
      method: 'POST',
      pattern: '/things/:id',
      access: 'write',
      maxBody: 16,
      handler
    }
  ]
}

let handle: CompanionServerHandle
let base: string

beforeAll(async () => {
  const services: CompanionServices = {
    svc: { listProjects: async () => [] } as unknown as BackendTaskService,
    db: {} as Database.Database,
    dbPath: ':memory:',
    intervalMs: 30000,
    bridgeToken: TOKEN,
    close: () => undefined
  }
  handle = await startCompanionServer(services, 0, [fakeModule])
  base = `http://${COMPANION_BIND}:${handle.address.port}`
})

afterAll(async () => {
  await handle.close()
})

beforeEach(() => seen.mockClear())

const post = (body: string, token?: string): Promise<Response> =>
  fetch(`${base}/things/42`, {
    method: 'POST',
    headers: token ? { 'x-choda-bridge-token': token } : {},
    body
  })

/** A POST with NO content-length (chunked), so only the streaming cap can stop it. */
function postChunked(body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${base}/things/42`,
      { method: 'POST', headers: { 'x-choda-bridge-token': TOKEN } },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      }
    )
    req.on('error', reject)
    req.write(body.slice(0, 10))
    req.end(body.slice(10))
  })
}

describe('companion router', () => {
  it('answers an unknown path with 404 route-not-found and the raw path', async () => {
    const res = await fetch(`${base}/nope/x?y=1`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'route-not-found', path: '/nope/x' })
  })

  it('401s a write route without (or with a wrong) bridge token and never runs it', async () => {
    expect((await post('{}')).status).toBe(401)
    expect((await post('{}', 'wrong-token!')).status).toBe(401)
    expect(seen).not.toHaveBeenCalled()
  })

  it('413s a body over maxBody and never runs the handler', async () => {
    expect((await post('x'.repeat(17), TOKEN)).status).toBe(413)
    expect(await postChunked('y'.repeat(40))).toBe(413)
    expect(seen).not.toHaveBeenCalled()
  })

  it('runs a write route with the token and a body within the cap', async () => {
    const res = await post('x'.repeat(16), TOKEN)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ params: { id: '42' }, body: 'x'.repeat(16) })
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('serves a read route without a token', async () => {
    const res = await fetch(`${base}/things/7`)
    expect(res.status).toBe(200)
    expect((await res.json()).params).toEqual({ id: '7' })
  })

  it('405s a method no route declares for a known pattern', async () => {
    const res = await fetch(`${base}/things/7`, { method: 'DELETE' })
    expect(res.status).toBe(405)
    expect(seen).not.toHaveBeenCalled()
  })

  it('matches the RAW url: dot segments and escapes reach the handler untouched', async () => {
    // http.request sends the path verbatim; fetch would collapse the dot segments.
    const body = await new Promise<string>((resolve, reject) => {
      const req = request(
        { host: COMPANION_BIND, port: handle.address.port, path: '/files/w1/a/../%2e%2e/b.md' },
        (res) => {
          let text = ''
          res.on('data', (c: Buffer) => (text += c.toString('utf8')))
          res.on('end', () => resolve(text))
        }
      )
      req.on('error', reject)
      req.end()
    })
    expect(JSON.parse(body).params).toEqual({ ws: 'w1', path: 'a/../%2e%2e/b.md' })
  })
})
