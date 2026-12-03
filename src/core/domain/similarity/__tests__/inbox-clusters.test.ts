// TASK-3637 — inbox_list({ groupBy: 'cluster' }) through the real tool handler
// over an in-memory SqliteTaskService. The fixture is the 18 open exact-duplicate
// groups (36 rows) frozen on 2026-12-03; the real-model run of the same fixture
// lives in inbox-clusters-eval.test.ts (CHODA_EMBEDDING_EVAL=1).

import * as fs from 'fs'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteTaskService } from '../../sqlite-task-service'
import type { EmbeddingProvider } from '../../embedding/embedding-provider.interface'
import { NoopEmbeddingProvider } from '../../embedding/noop-embedding-provider'
import type { InstrumentedServer } from '../../../../adapters/mcp/instrumented-server'
import * as inboxTools from '../../../../adapters/mcp/mcp-tools/inbox-tools'
import { EmbeddingCache } from '../text-similarity'

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

interface FixtureRow {
  id: string
  createdAt: string
  content: string
}
interface DuplicateGroupsFixture {
  groups: { members: FixtureRow[] }[]
}
interface ClusterOut {
  leaderId: string
  members: Array<{ id: string }>
}

const DUPLICATE_GROUPS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'open-duplicate-groups-2026-12-03.json'), 'utf8')
) as DuplicateGroupsFixture

// Fixed vectors by marker word, so the test sets every cosine exactly.
// A·B = 0.8, B·C = 0.8, A·C = 0.28 — a chain A~B~C where A and C are not alike.
const VECTORS: Record<string, number[]> = {
  alpha: [1, 0, 0],
  bravo: [0.8, 0.6, 0],
  charlie: [0.28, 0.96, 0],
  other: [0, 0, 1]
}
class MarkerProvider implements EmbeddingProvider {
  readonly id = 'marker-test'
  readonly dims = 3
  async embed(text: string): Promise<Float32Array> {
    const key = Object.keys(VECTORS).find((k) => text.toLowerCase().includes(k)) ?? 'other'
    return Float32Array.from(VECTORS[key])
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)))
  }
}

let svc: SqliteTaskService

function listHandler(provider: EmbeddingProvider | null): Handler {
  let captured: Handler | null = null
  const server = {
    registerTool: (name: string, _def: unknown, h: Handler) => {
      if (name === 'inbox_list') captured = h
    },
    registeredToolNames: []
  } as unknown as InstrumentedServer
  inboxTools.register(
    server,
    svc,
    provider ? { cache: new EmbeddingCache(async () => provider) } : undefined
  )
  return captured!
}

function insert(row: FixtureRow, projectId = 'p', status = 'raw'): void {
  svc.syncDatabase
    .prepare(
      `INSERT INTO inbox_items (id, project_id, content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(row.id, projectId, row.content, status, row.createdAt, row.createdAt)
}

async function call(handler: Handler, args: Record<string, unknown>): Promise<unknown> {
  return JSON.parse((await handler(args)).content[0].text)
}

async function clustersOf(
  provider: EmbeddingProvider,
  args: Record<string, unknown> = {}
): Promise<ClusterOut[]> {
  const out = (await call(listHandler(provider), { ...args, groupBy: 'cluster' })) as {
    clusters: ClusterOut[]
  }
  return out.clusters
}

const ids = (c: ClusterOut): string[] => c.members.map((m) => m.id)

beforeEach(() => {
  svc = new SqliteTaskService(':memory:')
})
afterEach(() => svc.close())

describe('TASK-3637 inbox_list groupBy cluster on the 2026-12-03 duplicate fixture', () => {
  it('the fixture holds the 18 groups / 36 rows captured on 2026-12-03', () => {
    expect(DUPLICATE_GROUPS.groups).toHaveLength(18)
    expect(DUPLICATE_GROUPS.groups.flatMap((g) => g.members)).toHaveLength(36)
  })

  it('without an embedding model, returns each of the 18 groups as exactly one leader cluster', async () => {
    // Inserted newest group first so the created_at sort, not insertion, sets the order.
    for (const g of [...DUPLICATE_GROUPS.groups].reverse()) g.members.forEach((m) => insert(m))
    const clusters = await clustersOf(new NoopEmbeddingProvider('test'))

    expect(clusters).toHaveLength(18)
    const got = clusters.map((c) => ids(c).sort()).sort((a, b) => a[0].localeCompare(b[0]))
    const want = DUPLICATE_GROUPS.groups
      .map((g) => g.members.map((m) => m.id).sort())
      .sort((a, b) => a[0].localeCompare(b[0]))
    expect(got).toEqual(want)
    for (const c of clusters) {
      const oldest = [...c.members].sort((a, b) =>
        (a as unknown as FixtureRow).createdAt.localeCompare((b as unknown as FixtureRow).createdAt)
      )[0]
      expect(c.leaderId).toBe(oldest.id)
      expect(c.members[0].id).toBe(c.leaderId)
    }
  })
})

describe('TASK-3637 leader clustering', () => {
  const row = (id: string, minute: number, content: string): FixtureRow => ({
    id,
    createdAt: `2026-12-03T10:${String(minute).padStart(2, '0')}:00.000Z`,
    content
  })

  it('does not chain A~B~C: C is compared to the leader A only, not to B', async () => {
    insert(row('A', 1, 'alpha issue'))
    insert(row('B', 2, 'bravo issue'))
    insert(row('C', 3, 'charlie issue'))
    const clusters = await clustersOf(new MarkerProvider())
    // Single-linkage would give one cluster {A, B, C} through B.
    expect(clusters.map(ids)).toEqual([['A', 'B'], ['C']])
  })

  it('created_at order picks the leader: the same three items started from B form one cluster', async () => {
    insert(row('A', 2, 'alpha issue'))
    insert(row('B', 1, 'bravo issue'))
    insert(row('C', 3, 'charlie issue'))
    const clusters = await clustersOf(new MarkerProvider())
    expect(clusters).toEqual([expect.objectContaining({ leaderId: 'B' })])
    expect(clusters.map(ids)).toEqual([['B', 'A', 'C']])
  })

  it('never clusters across projects, and only open items by default', async () => {
    insert(row('A', 1, 'same text'))
    insert(row('B', 2, 'same text'), 'q')
    insert(row('C', 3, 'same   text'))
    insert(row('D', 4, 'same text'), 'p', 'archived')
    const all = await clustersOf(new MarkerProvider())
    expect(all.map(ids)).toEqual([['A', 'C'], ['B']])
    const p = await clustersOf(new MarkerProvider(), { projectId: 'p' })
    expect(p.map(ids)).toEqual([['A', 'C']])
  })

  it('without groupBy inbox_list returns the plain array, unchanged', async () => {
    insert(row('A', 1, 'same text'))
    insert(row('B', 2, 'same text'))
    const out = await call(listHandler(new MarkerProvider()), { projectId: 'p' })
    expect(Array.isArray(out)).toBe(true)
    expect((out as Array<{ id: string }>).map((i) => i.id).sort()).toEqual(['A', 'B'])
  })

  it('the remote registration (no dedupe options) has no groupBy and lists plainly', async () => {
    let schema: Record<string, unknown> = {}
    let handler: Handler | null = null
    const server = {
      registerTool: (name: string, def: { inputSchema: Record<string, unknown> }, h: Handler) => {
        if (name === 'inbox_list') {
          schema = def.inputSchema
          handler = h
        }
      },
      registeredToolNames: []
    } as unknown as InstrumentedServer
    inboxTools.register(server, svc)
    insert(row('A', 1, 'same text'))
    expect(Object.keys(schema).sort()).toEqual(['projectId', 'status'])
    const out = await call(handler!, { groupBy: 'cluster' })
    expect(Array.isArray(out)).toBe(true)
  })
})
