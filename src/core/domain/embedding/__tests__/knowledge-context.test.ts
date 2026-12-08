import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import { initSchema } from '../../repositories/schema'
import { ProjectRepository } from '../../repositories/project-repository'
import { KnowledgeRepository } from '../../repositories/knowledge-repository'
import { RelationshipRepository } from '../../repositories/relationship-repository'
import { KnowledgeService } from '../../knowledge-service'
import {
  KnowledgeContextService,
  createdBefore,
  estimateTokens,
  packItems
} from '../../knowledge-context'
import { EmbeddingStore } from '../embedding-store'
import { KnowledgeLexicalIndex } from '../lexical-index'
import type { EmbeddingProvider } from '../embedding-provider.interface'
import type { GitOps } from '../../knowledge-git'

// TASK-3907 — graph_neighborhood and knowledge_context.

// Texts mentioning "deploy" embed to one axis, everything else to another, so
// unrelated text is far (L2 1.41 > the no-match cut) and related text is near.
class TopicProvider implements EmbeddingProvider {
  readonly id = 'topic-test'
  readonly dims = 4
  async embed(text: string): Promise<Float32Array> {
    return /deploy/i.test(text) ? Float32Array.from([1, 0, 0, 0]) : Float32Array.from([0, 1, 0, 0])
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)))
  }
}

const git: GitOps = {
  getHeadSha: () => 'sha1',
  countCommitsSince: () => 0,
  isAncestor: () => true,
  filesInCommit: () => []
}

let tmpDir: string
let db: Database.Database
let svc: KnowledgeService
let edges: RelationshipRepository
let ctx: KnowledgeContextService

const note = async (
  slug: string,
  type: 'gotcha' | 'feature' | 'decision' | 'learning',
  body: string,
  extra: { affectedFeatureId?: string; refs?: string[] } = {}
): Promise<void> => {
  await svc.createKnowledge({
    projectId: 'p1',
    type,
    scope: 'project',
    title: slug,
    body,
    refs: (extra.refs ?? []).map((p) => ({ path: p, commitSha: 'sha1' })),
    slug,
    structured: extra.affectedFeatureId ? { affectedFeatureId: extra.affectedFeatureId } : undefined
  })
}
const task = (id: string, title: string, body = '', parent: string | null = null): void => {
  db.prepare(
    "INSERT INTO tasks (id, project_id, parent_task_id, title, status, body, created_at, updated_at) VALUES (?, 'p1', ?, ?, 'TODO', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')"
  ).run(id, parent, title, body)
}
const drain = (): Promise<void> => new Promise((r) => setTimeout(r, 60))

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kctx-'))
  db = new Database(path.join(tmpDir, 'test.db'))
  sqliteVec.load(db)
  initSchema(db)
  const projects = new ProjectRepository(db)
  fs.mkdirSync(path.join(tmpDir, 'p1'))
  projects.ensure('p1', 'p1', path.join(tmpDir, 'p1'))
  const store = new EmbeddingStore(db, true)
  const provider = new TopicProvider()
  store.ensureSchema(provider)
  edges = new RelationshipRepository(db)
  svc = new KnowledgeService({
    knowledge: new KnowledgeRepository(db),
    projects,
    git,
    contentRoot: path.join(tmpDir, 'vault'),
    now: () => new Date('2026-11-01T00:00:00Z'),
    embeddingStore: store,
    embeddingProvider: async () => provider,
    edges,
    lexicalIndex: new KnowledgeLexicalIndex(db)
  })
  ctx = new KnowledgeContextService(db, edges, (q, k, f) => svc.searchKnowledge(q, k, f))
})

afterEach(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('graph_neighborhood', () => {
  it('walks 1 or 2 hops both ways over current edges, by type', () => {
    edges.add('TASK-1', 'feat', 'REALIZES')
    edges.add('gotcha-a', 'feat', 'ABOUT')
    edges.add('gotcha-b', 'feat', 'ABOUT')
    edges.add('TASK-1', 'TASK-0', 'DEPENDS_ON')
    db.prepare("UPDATE relationships SET valid_to = '2026-01-01' WHERE from_id = 'gotcha-b'").run()

    const one = edges.getNeighborhood('TASK-1', 1)
    expect(one.map((n) => n.nodeId).sort()).toEqual(['TASK-0', 'feat'])
    const two = edges.getNeighborhood('TASK-1', 2)
    expect(two.find((n) => n.nodeId === 'gotcha-a')).toMatchObject({
      depth: 2,
      via: 'feat',
      edgeType: 'ABOUT',
      direction: 'in'
    })
    expect(two.map((n) => n.nodeId)).not.toContain('gotcha-b') // ended edge
    expect(two.map((n) => n.nodeId)).not.toContain('TASK-1') // never the start
    const typed = edges.getNeighborhood('TASK-1', 2, ['REALIZES'])
    expect(typed.map((n) => n.nodeId)).toEqual(['feat'])
    expect(edges.getNeighborhood('TASK-1', 5).every((n) => n.depth <= 2)).toBe(true)
  })
})

describe('knowledge_context', () => {
  it('serves the gotcha about the feature the task realizes', async () => {
    await note('feat', 'feature', 'the feature')
    await note('trap', 'gotcha', 'a trap in the feature', { affectedFeatureId: 'feat' })
    task('TASK-1', 'Polish the feature screen')
    edges.add('TASK-1', 'feat', 'REALIZES')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-1' })
    const trap = r.items.find((i) => i.slug === 'trap')
    expect(trap?.reasons).toContain('feature')
    expect(r.items[0].slug).toBe('trap')
  })

  it('a cited slug is served; with excludeCitations it is not taken from the text', async () => {
    await note('cited-trap-long-slug', 'gotcha', 'deploy words only')
    task('TASK-2', 'Work item', 'see cited-trap-long-slug before starting')
    await drain()
    const first = (await ctx.build({ taskId: 'TASK-2' })).items[0]
    expect(first.slug).toBe('cited-trap-long-slug')
    expect(first.reasons).toContain('cited')
    const replay = await ctx.build({ taskId: 'TASK-2', excludeCitations: true })
    expect(replay.items.map((i) => i.slug)).not.toContain('cited-trap-long-slug')
  })

  it('logs each served note to the session; a replay (asOf) logs nothing (TASK-3910)', async () => {
    await note('feat', 'feature', 'the feature')
    await note('trap', 'gotcha', 'a trap in the feature', { affectedFeatureId: 'feat' })
    task('TASK-7', 'Polish the feature screen')
    edges.add('TASK-7', 'feat', 'REALIZES')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-7', sessionId: 'S-1' })
    const served = ctx.served('S-1')
    expect(served.map((s) => s.slug)).toEqual(r.items.map((i) => i.slug))
    expect(served[0]).toMatchObject({ taskId: 'TASK-7', rank: 1, via: 'knowledge_context' })
    expect(served[0].reasons).toContain('feature')
    await ctx.build({ taskId: 'TASK-7', sessionId: 'S-2', asOf: '2027-01-01' })
    expect(ctx.served('S-2')).toEqual([])
  })

  it('nothing relevant → empty items with a reason', async () => {
    await note('deploy-gotcha', 'gotcha', 'deploy pipeline trap')
    task('TASK-3', 'Rename a button label', 'copy change only')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-3' })
    expect(r.items).toEqual([])
    expect(r.reason).toMatch(/^nothing relevant/)
  })

  it('a confident search match on the task text is served', async () => {
    await note('deploy-gotcha', 'gotcha', 'deploy pipeline trap')
    task('TASK-4', 'Fix the deploy step')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-4' })
    expect(r.items.map((i) => i.slug)).toContain('deploy-gotcha')
  })

  it('search alone serves only the top hit, and only a lesson (TASK-3910)', async () => {
    await note('deploy-adr', 'decision', 'deploy pipeline decision record')
    task('TASK-8', 'Fix the deploy step')
    await drain()
    const adrOnly = await ctx.build({ taskId: 'TASK-8', explain: true })
    expect(adrOnly.items).toEqual([])
    expect(adrOnly.trace?.find((t) => t.slug === 'deploy-adr')?.outcome).toBe('search-only')

    await note('deploy-gotcha-a', 'gotcha', 'deploy pipeline trap one')
    await note('deploy-gotcha-b', 'gotcha', 'deploy pipeline trap two')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-8', explain: true })
    const searchOnly = r.items.filter((i) => i.reasons.length === 1 && i.reasons[0] === 'search')
    expect(searchOnly.length).toBeLessThanOrEqual(1)
    expect(r.items.every((i) => i.type !== 'decision')).toBe(true)
  })

  it('a learning that is the top hit is served like a gotcha (TASK-3910)', async () => {
    await note('deploy-learning', 'learning', 'deploy pipeline lesson')
    task('TASK-9', 'Fix the deploy step')
    await drain()
    const r = await ctx.build({ taskId: 'TASK-9' })
    expect(r.items.map((i) => i.slug)).toEqual(['deploy-learning'])
  })

  it('files in scope reach a gotcha through its refs', async () => {
    await note('ref-trap', 'gotcha', 'a trap', { refs: ['src/a/b.ts'] })
    await drain()
    const r = await ctx.build({ projectId: 'p1', files: ['src/a/b.ts'] })
    expect(r.items.find((i) => i.slug === 'ref-trap')?.reasons).toContain('refs')
  })

  it('asOf: a date-only note dated the replayed day is not before it (TASK-3910)', () => {
    expect(createdBefore('2026-09-07', '2026-09-07T09:41:46.827Z')).toBe(false)
    expect(createdBefore('2026-09-06', '2026-09-07T09:41:46.827Z')).toBe(true)
    expect(createdBefore('2026-09-07T08:00:00.000Z', '2026-09-07T09:41:46.827Z')).toBe(true)
    expect(createdBefore('2026-09-07T10:00:00.000Z', '2026-09-07T09:41:46.827Z')).toBe(false)
  })

  it('asOf hides notes written after it; superseded notes never enter', async () => {
    await note('feat', 'feature', 'the feature')
    await note('old-trap', 'gotcha', 'old', { affectedFeatureId: 'feat' })
    await note('new-trap', 'gotcha', 'new', { affectedFeatureId: 'feat' })
    task('TASK-5', 'Feature work')
    edges.add('TASK-5', 'feat', 'REALIZES')
    await svc.supersedeKnowledge({ newSlug: 'new-trap', oldSlug: 'old-trap', source: 'user' })
    await drain()
    const now = await ctx.build({ taskId: 'TASK-5' })
    expect(now.items.map((i) => i.slug)).toContain('new-trap')
    expect(now.items.map((i) => i.slug)).not.toContain('old-trap')
    const past = await ctx.build({ taskId: 'TASK-5', asOf: '2026-10-01' })
    expect(past.items).toEqual([])
  })

  it('the pack never exceeds the token budget', async () => {
    const slugs: string[] = []
    for (let i = 0; i < 30; i++) {
      const slug = `long-cited-note-${String(i).padStart(2, '0')}`
      slugs.push(slug)
      await note(slug, 'gotcha', 'word '.repeat(400))
    }
    task('TASK-6', 'Big task', slugs.join(' '))
    await drain()
    const r = await ctx.build({ taskId: 'TASK-6' })
    expect(r.items.length).toBeGreaterThan(0)
    expect(r.items.length).toBeLessThan(30)
    expect(r.tokens).toBeLessThanOrEqual(1500)
    expect(estimateTokens(JSON.stringify({ items: r.items }))).toBeLessThanOrEqual(1500)
  })

  it('packItems keeps the best items that fit', () => {
    const it = (slug: string, score: number): Parameters<typeof packItems>[0][number] => ({
      slug,
      type: 'gotcha',
      title: slug,
      score,
      reasons: ['search'],
      excerpt: 'x'.repeat(400)
    })
    const r = packItems([it('low', 0.6), it('high', 0.9), it('mid', 0.7)], 260)
    expect(r.items.map((i) => i.slug)).toEqual(['high', 'mid'])
    expect(r.tokens).toBeLessThanOrEqual(260)
  })
})

describe('knowledge_search graphExpand', () => {
  it('serves the note linked to a top hit right after it', async () => {
    await note('deploy-feature', 'feature', 'deploy pipeline feature')
    await note('quiet-trap', 'gotcha', 'unrelated wording', { affectedFeatureId: 'deploy-feature' })
    for (let i = 0; i < 6; i++) await note(`deploy-other-${i}`, 'learning', `deploy note ${i}`)
    await drain()
    const plain = await svc.searchKnowledge('deploy pipeline feature', 3)
    expect(plain.results.map((r) => r.slug)).not.toContain('quiet-trap')
    const expanded = await svc.searchKnowledge('deploy pipeline feature', 3, { graphExpand: true })
    const order = expanded.results.map((r) => r.slug)
    expect(order[0]).toBe('deploy-feature')
    expect(order[1]).toBe('quiet-trap')
  })
})
