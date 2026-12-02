// TASK-1843 — the AI key that never leaves the adapter, and (TASK-3594) the one
// model route a kept screen still calls: GET /claude-config/models, the picker
// behind AC review. The file review route it used to drive was removed with the
// Claude-config screen.
//
// Every provider answer is an injected fetch. A test that needs the internet is
// a test nobody runs.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { startCompanionServer, COMPANION_BIND, type CompanionServerHandle } from './http-server'
import type { CompanionServices } from './service-factory'
import type { BackendTaskService } from '../../core/domain/backend-task-service.interface'
import { resolveAiKeyFile } from './azure-review'

const TOKEN = 'ai-review-token'
/** If this ever appears in a response, the key has leaked. */
const FIXTURE_KEY = 'sk-BUTTER-SECRET-KEY-DO-NOT-LEAK-0001'

let dataDir: string
let handle: CompanionServerHandle
let base: string

/** Every request the provider client makes, and what it answers. */
let providerCalls: string[]
let providerReply: (url: string) => Promise<Response>

const fakeSvc = {
  listProjects: async () => [],
  findInbox: async () => [],
  findConversations: async () => [],
  findWorkspaces: async () => []
} as unknown as BackendTaskService

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Azure's two listings: the resource's deployments and the model catalog. */
function listings(url: string): Promise<Response> {
  if (url.includes('/openai/deployments')) {
    return Promise.resolve(
      json({
        data: [
          { id: 'gpt-4.1-mini', model: 'gpt-4.1-mini', status: 'succeeded' },
          { id: 'embed', model: 'text-embedding-3-small', status: 'succeeded' }
        ]
      })
    )
  }
  return Promise.resolve(
    json({
      data: [
        { id: 'gpt-4.1-mini', capabilities: { chat_completion: true } },
        { id: 'text-embedding-3-small', capabilities: { chat_completion: false } }
      ]
    })
  )
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'choda-ai-data-'))
  const services = {
    svc: fakeSvc,
    db: null,
    dbPath: ':memory:',
    intervalMs: 30000,
    bridgeToken: TOKEN,
    dataDir,
    fetchImpl: (url: string) => {
      providerCalls.push(url)
      return providerReply(url)
    },
    close: () => {}
  } as unknown as CompanionServices

  handle = await startCompanionServer(services, 0)
  base = `http://${COMPANION_BIND}:${handle.address.port}`
})

afterAll(async () => {
  await handle?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

beforeEach(() => {
  providerCalls = []
  providerReply = listings
  for (const f of ['ai-key.txt', 'ai-provider.json']) {
    const fp = path.join(dataDir, f)
    if (fs.existsSync(fp)) fs.rmSync(fp)
  }
  delete process.env.CHODA_AI_KEY
})

function configureKey(): void {
  fs.writeFileSync(path.join(dataDir, 'ai-key.txt'), FIXTURE_KEY, { mode: 0o600 })
  fs.writeFileSync(
    path.join(dataDir, 'ai-provider.json'),
    JSON.stringify({
      provider: 'azure',
      endpoint: 'https://fixture-resource.openai.azure.com/openai/v1',
      deployment: 'gpt-4.1-mini'
    })
  )
}

const models = (token: string | null = TOKEN): Promise<Response> =>
  fetch(`${base}/claude-config/models`, {
    headers: token ? { 'x-choda-bridge-token': token } : {}
  })

describe('GET /claude-config/models', () => {
  it('answers 200 with the chat-capable deployments and the configured default', async () => {
    configureKey()
    const res = await models()
    const raw = await res.text()
    expect(res.status).toBe(200)
    expect(JSON.parse(raw)).toEqual({
      models: [{ id: 'gpt-4.1-mini', model: 'gpt-4.1-mini' }],
      selected: 'gpt-4.1-mini'
    })
    expect(raw).not.toContain(FIXTURE_KEY)
  })

  it('501s and never reaches the provider when no model is configured', async () => {
    const res = await models()
    expect(res.status).toBe(501)
    expect(providerCalls).toEqual([])
  })

  it('401s without the bridge token, before any provider call', async () => {
    configureKey()
    expect((await models(null)).status).toBe(401)
    expect(providerCalls).toEqual([])
  })

  it('502s a listing outage without forwarding the provider body', async () => {
    configureKey()
    providerReply = async () => json({ error: FIXTURE_KEY }, 500)
    const res = await models()
    const raw = await res.text()
    expect(res.status).toBe(502)
    expect(raw).not.toContain(FIXTURE_KEY)
  })

  it('405s a non-GET', async () => {
    expect((await fetch(`${base}/claude-config/models`, { method: 'POST' })).status).toBe(405)
  })

  it('the removed config routes are gone', async () => {
    configureKey()
    for (const p of ['/claude-config', '/claude-config/review', '/claude-config/validate-all']) {
      const res = await fetch(`${base}${p}`, { headers: { 'x-choda-bridge-token': TOKEN } })
      expect(res.status, p).toBe(404)
    }
    expect(providerCalls).toEqual([])
  })
})

describe('AC-7 — the key file is written 0o600', () => {
  const canRepresentMode = process.platform !== 'win32'

  it.skipIf(!canRepresentMode)('minting from the environment writes mode 0600', () => {
    process.env.CHODA_AI_KEY = FIXTURE_KEY
    const key = resolveAiKeyFile(dataDir)
    expect(key).toBe(FIXTURE_KEY)
    const mode = fs.statSync(path.join(dataDir, 'ai-key.txt')).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('the mint path runs and persists the key out of the environment', () => {
    // Runs everywhere. Windows cannot represent 0o600 in st_mode, so the mode
    // assertion above is skipped there rather than passing on a value the
    // filesystem invented — but the WRITE still has to happen, and that is what
    // this asserts.
    process.env.CHODA_AI_KEY = FIXTURE_KEY
    expect(resolveAiKeyFile(dataDir)).toBe(FIXTURE_KEY)
    expect(fs.readFileSync(path.join(dataDir, 'ai-key.txt'), 'utf8')).toBe(FIXTURE_KEY)

    // And once persisted, the environment is no longer consulted — a child
    // process inheriting a stale env must not override the file.
    process.env.CHODA_AI_KEY = 'a-different-key'
    expect(resolveAiKeyFile(dataDir)).toBe(FIXTURE_KEY)
  })

  it('an empty key file is treated as absent, like a truncated bridge token', () => {
    fs.writeFileSync(path.join(dataDir, 'ai-key.txt'), '   ')
    expect(resolveAiKeyFile(dataDir, {})).toBeNull()
  })
})
