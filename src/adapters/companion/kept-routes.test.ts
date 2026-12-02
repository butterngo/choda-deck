// TASK-3594 — the reads the slimmed companion still calls, through the REAL
// router over a seeded temp SQLite database. Each handler has its own suite;
// what only this file proves is that removing the cut screens' routes left
// every kept one reachable and answering 200.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import Database from 'better-sqlite3'
import { SqliteTaskService } from '../../core/domain/sqlite-task-service'
import { startCompanionServer, COMPANION_BIND, type CompanionServerHandle } from './server'
import type { CompanionServices } from './shared/service-factory'

const TOKEN = 'kept-routes-token'

let tmp: string
let svc: SqliteTaskService
let db: Database.Database
let handle: CompanionServerHandle
let base: string
let taskId: string
let conversationId: string

/** Azure's two listings, so /claude-config/models answers without a network. */
function fakeAzure(url: string): Promise<Response> {
  const body = url.includes('/openai/deployments')
    ? { data: [{ id: 'gpt-4.1-mini', model: 'gpt-4.1-mini', status: 'succeeded' }] }
    : { data: [{ id: 'gpt-4.1-mini', capabilities: { chat_completion: true } }] }
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-routes-'))
  const dataDir = path.join(tmp, 'data')
  const artifactsDir = path.join(dataDir, 'artifacts')
  const wsDir = path.join(tmp, 'ws')
  fs.mkdirSync(artifactsDir, { recursive: true })
  fs.mkdirSync(path.join(wsDir, 'docs', 'reports'), { recursive: true })
  fs.writeFileSync(path.join(wsDir, 'docs', 'reports', 'report.md'), '# report\n')
  fs.writeFileSync(path.join(dataDir, 'ai-key.txt'), 'fixture-key')
  fs.writeFileSync(
    path.join(dataDir, 'ai-provider.json'),
    JSON.stringify({
      provider: 'azure',
      endpoint: 'https://fixture.openai.azure.com/openai/v1',
      deployment: 'gpt-4.1-mini'
    })
  )

  const dbPath = path.join(dataDir, 'choda-deck.db')
  svc = new SqliteTaskService(dbPath)
  await svc.initializeAsync()
  await svc.ensureProject('p', 'P', wsDir)
  await svc.addWorkspace('p', 'main', 'Main', wsDir)
  taskId = (await svc.createTask({ projectId: 'p', title: 'kept', status: 'READY' })).id
  conversationId = (await svc.createConversation({ projectId: 'p', title: 'thread', createdBy: 'Butter' })).id
  await svc.createInbox({ projectId: 'p', content: '[improve:main] a proposal' })
  db = new Database(dbPath, { readonly: true })

  const services: CompanionServices = {
    svc,
    db,
    dbPath,
    intervalMs: 30000,
    bridgeToken: TOKEN,
    artifactsDir,
    dataDir,
    fetchImpl: (url) => fakeAzure(url),
    close: () => db.close()
  }
  handle = await startCompanionServer(services, 0)
  base = `http://${COMPANION_BIND}:${handle.address.port}`
})

afterAll(async () => {
  await handle?.close()
  db?.close()
  await svc?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const get = (p: string): Promise<Response> =>
  fetch(`${base}${p}`, { headers: { 'x-choda-bridge-token': TOKEN } })

describe('kept reads answer 200 against a seeded database', () => {
  it.each([
    '/daily-report',
    '/attention',
    '/inbox/pending',
    '/runs',
    '/meetings',
    '/sync/health',
    '/claude-config/models',
    '/healthz',
    '/projects',
    '/workspaces',
    '/conversations'
  ])('GET %s', async (p) => {
    const res = await get(p)
    expect(res.status, await res.clone().text()).toBe(200)
  }, 30_000)

  it('GET /tasks/:id serves the seeded task', async () => {
    const res = await get(`/tasks/${taskId}`)
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe(taskId)
  })

  it('GET /conversations/:id serves the seeded thread', async () => {
    const res = await get(`/conversations/${conversationId}`)
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toContain(conversationId)
  })

  it('GET /workspace-docs/:ws/:path serves an existing file', async () => {
    const res = await get('/workspace-docs/main/docs/reports/report.md')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('# report\n')
  })

  it('GET /claude-config/models lists the stubbed deployment', async () => {
    expect(await (await get('/claude-config/models')).json()).toEqual({
      models: [{ id: 'gpt-4.1-mini', model: 'gpt-4.1-mini' }],
      selected: 'gpt-4.1-mini'
    })
  })
})
