// TASK-3636 — inbox_add through the real tool handler over an in-memory
// SqliteTaskService, with a fake clock for the 24 h window and a fake embedding
// provider (the real model is exercised by text-similarity-eval.test.ts).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteTaskService } from '../../sqlite-task-service'
import type { EmbeddingProvider } from '../../embedding/embedding-provider.interface'
import { NoopEmbeddingProvider } from '../../embedding/noop-embedding-provider'
import type { InstrumentedServer } from '../../../../adapters/mcp/instrumented-server'
import * as inboxTools from '../../../../adapters/mcp/mcp-tools/inbox-tools'
import { DUPLICATE_WINDOW_MS } from '../inbox-dedupe'
import { EmbeddingCache } from '../text-similarity'

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const HOUR = 60 * 60 * 1000

// Vectors by keyword so the test controls cosine exactly: texts sharing the
// same topic word get the same direction.
const TOPICS = ['backup', 'sync', 'companion', 'other']
class KeywordProvider implements EmbeddingProvider {
  readonly id = 'keyword-test'
  readonly dims = TOPICS.length
  calls = 0
  async embed(text: string): Promise<Float32Array> {
    this.calls++
    const t = text.toLowerCase()
    const i = TOPICS.findIndex((k) => t.includes(k))
    const v = new Float32Array(TOPICS.length)
    v[i === -1 ? TOPICS.length - 1 : i] = 1
    return v
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)))
  }
}

let svc: SqliteTaskService
let clock: number
let provider: EmbeddingProvider
let handler: Handler

function register(p: EmbeddingProvider): void {
  provider = p
  let captured: Handler | null = null
  const server = {
    registerTool: (name: string, _def: unknown, h: Handler) => {
      if (name === 'inbox_add') captured = h
    },
    registeredToolNames: []
  } as unknown as InstrumentedServer
  inboxTools.register(server, svc, {
    cache: new EmbeddingCache(async () => provider),
    now: () => clock
  })
  handler = captured!
}

async function inboxAdd(content: string, projectId = 'p'): Promise<Record<string, unknown>> {
  const res = await handler({ projectId, content })
  return JSON.parse(res.content[0].text) as Record<string, unknown>
}

function rowCount(): number {
  const row = svc.syncDatabase.prepare('SELECT COUNT(*) AS n FROM inbox_items').get() as {
    n: number
  }
  return row.n
}

beforeEach(() => {
  svc = new SqliteTaskService(':memory:')
  clock = Date.now()
  register(new KeywordProvider())
})
afterEach(() => svc.close())

describe('TASK-3636 inbox_add exact duplicates', () => {
  it('returns {id, duplicateOf} of an open item with the same content created < 24 h ago', async () => {
    const first = await inboxAdd('Backups are never pruned')
    clock += 23 * HOUR
    const again = await inboxAdd('  Backups   are never\npruned ')
    expect(again).toEqual({ id: first.id, duplicateOf: first.id })
  })

  it('leaves the inbox_items row count unchanged on a duplicate', async () => {
    await inboxAdd('Backups are never pruned')
    const before = rowCount()
    await inboxAdd('Backups are never pruned')
    expect(rowCount()).toBe(before)
  })

  it('inserts a new row when the open item was created > 24 h ago', async () => {
    const first = await inboxAdd('Backups are never pruned')
    clock += DUPLICATE_WINDOW_MS + HOUR
    const before = rowCount()
    const again = await inboxAdd('Backups are never pruned')
    expect(again.duplicateOf).toBeUndefined()
    expect(again.id).not.toBe(first.id)
    expect(rowCount()).toBe(before + 1)
  })

  it('does not treat an archived item, another project or different text as a duplicate', async () => {
    const archived = await inboxAdd('Backups are never pruned')
    await svc.archiveInbox(archived.id as string, 'test')
    const other = await inboxAdd('Backups are never pruned', 'q')
    const reworded = await inboxAdd('Backups are never pruned at all', 'q')
    const again = await inboxAdd('Backups are never pruned')
    for (const r of [other, reworded, again]) expect(r.duplicateOf).toBeUndefined()
    expect(rowCount()).toBe(4)
  })
})

describe('TASK-3636 inbox_add similar', () => {
  it('lists open inbox items and open tasks of the project at or above the threshold', async () => {
    const item = await inboxAdd('Old backups fill the disk')
    const task = await svc.createTask({ projectId: 'p', title: 'Prune backup files' })
    const done = await svc.createTask({ projectId: 'p', title: 'Backup on boot', status: 'DONE' })
    await svc.createTask({ projectId: 'p', title: 'Companion crash on start' })
    await svc.createTask({ projectId: 'q', title: 'Backup in another project' })

    const res = await inboxAdd('Backups are never pruned')
    const similar = res.similar as Array<{ id: string; kind: string; similarity: number }>
    expect(similar.map((s) => [s.id, s.kind]).sort()).toEqual(
      [
        [item.id, 'inbox'],
        [task.id, 'task']
      ].sort()
    )
    expect(similar.every((s) => s.similarity === 1)).toBe(true)
    expect(similar.map((s) => s.id)).not.toContain(done.id)
  })

  it('embeds each candidate once across calls (cache)', async () => {
    const keyword = provider as KeywordProvider
    await inboxAdd('Sync loses items')
    await inboxAdd('Companion shows a blank page')
    const before = keyword.calls
    await inboxAdd('Backups pile up')
    // only the new query is embedded; both open items come from the cache
    expect(keyword.calls - before).toBe(1)
  })

  it('with the noop provider, similar is [] and exact duplicates still resolve', async () => {
    register(new NoopEmbeddingProvider('test'))
    const first = await inboxAdd('Backups are never pruned')
    await svc.createTask({ projectId: 'p', title: 'Backups are never pruned' })
    const near = await inboxAdd('Backups are never pruned, really')
    expect(near.similar).toEqual([])
    expect(await inboxAdd('Backups are never pruned')).toEqual({
      id: first.id,
      duplicateOf: first.id
    })
  })

  it('without dedupe options inbox_add keeps the plain insert (remote path)', async () => {
    let plain: Handler | null = null
    const server = {
      registerTool: (name: string, _def: unknown, h: Handler) => {
        if (name === 'inbox_add') plain = h
      },
      registeredToolNames: []
    } as unknown as InstrumentedServer
    inboxTools.register(server, svc)
    await plain!({ projectId: 'p', content: 'same' })
    const res = JSON.parse((await plain!({ projectId: 'p', content: 'same' })).content[0].text)
    expect(res.similar).toBeUndefined()
    expect(rowCount()).toBe(2)
  })
})
