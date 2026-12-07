import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import { initSchema, migrateRelationshipValidity } from '../../repositories/schema'
import { ProjectRepository } from '../../repositories/project-repository'
import { KnowledgeRepository } from '../../repositories/knowledge-repository'
import { RelationshipRepository } from '../../repositories/relationship-repository'
import { KnowledgeService, KnowledgeValidationError, demoteHistory } from '../../knowledge-service'
import { EmbeddingStore } from '../embedding-store'
import { KnowledgeLexicalIndex } from '../lexical-index'
import { parseFrontmatter } from '../../knowledge-frontmatter'
import type { EmbeddingProvider } from '../embedding-provider.interface'
import type { GitOps } from '../../knowledge-git'

// TASK-3906 — SUPERSEDES edges with validity time and provenance.

// Every text gets the same vector, so ranking comes from the lexical leg alone
// and the test controls which note ranks first.
class FlatProvider implements EmbeddingProvider {
  readonly id = 'flat-test'
  readonly dims = 4
  async embed(): Promise<Float32Array> {
    return Float32Array.from([1, 0, 0, 0])
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map(() => this.embed()))
  }
}

const git: GitOps = {
  getHeadSha: () => 'sha',
  countCommitsSince: () => 0,
  isAncestor: () => true,
  filesInCommit: () => []
}

let tmpDir: string
let db: Database.Database
let svc: KnowledgeService
let edges: RelationshipRepository
const NOW = '2026-12-07T10:00:00.000Z'

const seed = async (
  slug: string,
  body: string,
  type: 'decision' | 'feature' = 'decision'
): Promise<void> => {
  await svc.createKnowledge({
    projectId: 'p1',
    type,
    scope: 'project',
    title: slug,
    body,
    refs: [],
    slug
  })
}
const drain = (): Promise<void> => new Promise((r) => setTimeout(r, 60))

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersede-'))
  db = new Database(path.join(tmpDir, 'test.db'))
  sqliteVec.load(db)
  initSchema(db)
  const projects = new ProjectRepository(db)
  fs.mkdirSync(path.join(tmpDir, 'p1'))
  projects.ensure('p1', 'p1', path.join(tmpDir, 'p1'))
  const store = new EmbeddingStore(db, true)
  const provider = new FlatProvider()
  store.ensureSchema(provider)
  edges = new RelationshipRepository(db)
  svc = new KnowledgeService({
    knowledge: new KnowledgeRepository(db),
    projects,
    git,
    contentRoot: path.join(tmpDir, 'vault'),
    now: () => new Date(NOW),
    embeddingStore: store,
    embeddingProvider: async () => provider,
    edges,
    lexicalIndex: new KnowledgeLexicalIndex(db)
  })
})

afterEach(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('relationships validity migration (TASK-3906 AC-1)', () => {
  it('adds the columns without touching existing rows and stamps them legacy', () => {
    const legacy = new Database(':memory:')
    // The pre-TASK-3906 shape: (from, to, type) only.
    legacy.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, created_at TEXT);
      CREATE TABLE knowledge_index (slug TEXT PRIMARY KEY, created_at TEXT);
      CREATE TABLE relationships (from_id TEXT NOT NULL, to_id TEXT NOT NULL, type TEXT NOT NULL,
        PRIMARY KEY (from_id, to_id, type));
      INSERT INTO tasks VALUES ('TASK-1', '2026-01-01T00:00:00.000Z');
      INSERT INTO knowledge_index VALUES ('note-a', '2026-02-02');
      INSERT INTO relationships VALUES ('TASK-1', 'TASK-0', 'DEPENDS_ON');
      INSERT INTO relationships VALUES ('note-a', 'feature-x', 'ABOUT');
      INSERT INTO relationships VALUES ('ghost', 'other-ghost', 'IN');
    `)
    migrateRelationshipValidity(legacy)
    migrateRelationshipValidity(legacy) // idempotent
    const rows = legacy
      .prepare(
        'SELECT from_id, to_id, type, valid_from, valid_to, source FROM relationships ORDER BY from_id'
      )
      .all() as Array<Record<string, string | null>>
    expect(rows.map((r) => [r.from_id, r.to_id, r.type])).toEqual([
      ['TASK-1', 'TASK-0', 'DEPENDS_ON'],
      ['ghost', 'other-ghost', 'IN'],
      ['note-a', 'feature-x', 'ABOUT']
    ])
    expect(rows.every((r) => r.source === 'legacy' && r.valid_to === null)).toBe(true)
    expect(rows[0].valid_from).toBe('2026-01-01T00:00:00.000Z')
    expect(rows[2].valid_from).toBe('2026-02-02')
    expect(rows[1].valid_from).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    legacy.close()
  })
})

describe('every new edge is stamped (TASK-3906 AC-5)', () => {
  it('repository writes, task dependencies and raw inserts all get valid_from + source', () => {
    edges.add('a', 'b', 'IN')
    edges.add('c', 'd', 'USES_TECH', { source: 'user', confidence: 0.8 })
    db.prepare(
      "INSERT INTO relationships (from_id, to_id, type) VALUES ('raw', 'x', 'ABOUT')"
    ).run()
    const rows = db
      .prepare(
        "SELECT from_id, valid_from, source, confidence FROM relationships WHERE from_id IN ('a','c','raw') ORDER BY from_id"
      )
      .all() as Array<{
      from_id: string
      valid_from: string | null
      source: string | null
      confidence: number | null
    }>
    expect(rows.every((r) => r.valid_from !== null && r.source !== null)).toBe(true)
    expect(rows.map((r) => r.source)).toEqual(['system', 'user', 'system'])
    expect(rows[1].confidence).toBe(0.8)
  })

  it('a gotcha created with a feature gets a user-sourced ABOUT edge', async () => {
    await seed('feat', 'a feature', 'feature')
    await svc.createKnowledge({
      projectId: 'p1',
      type: 'gotcha',
      scope: 'project',
      title: 'g',
      body: 'a trap',
      refs: [],
      slug: 'g',
      structured: { affectedFeatureId: 'feat' }
    })
    const e = edges.getEdge('g', 'feat', 'ABOUT')
    expect(e?.source).toBe('user')
    expect(e?.validFrom).toMatch(/^\d{4}-/)
  })
})

describe('demoteHistory', () => {
  it('keeps history out of the first 5 places, then lets it follow', () => {
    const ranked = ['old', 'a', 'b', 'c', 'd', 'e', 'f'].map((slug) => ({ slug }))
    expect(demoteHistory(ranked, (s) => s === 'old').map((r) => r.slug)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'old',
      'f'
    ])
  })
})

describe('knowledge_supersede (TASK-3906 AC-2, AC-4)', () => {
  it('hides the superseded decision from the top 5 unless includeHistory', async () => {
    await seed('old-decision', 'deploy pipeline uses kustomize overlays kustomize kustomize')
    await seed('new-decision', 'deploy pipeline uses helm charts now')
    for (let i = 0; i < 4; i++) await seed(`filler-${i}`, `unrelated filler ${i}`)
    await drain()
    const before = await svc.searchKnowledge('kustomize deploy pipeline', 5)
    expect(before.results.map((r) => r.slug)).toContain('old-decision')

    await svc.supersedeKnowledge({
      newSlug: 'new-decision',
      oldSlug: 'old-decision',
      source: 'session'
    })
    const after = await svc.searchKnowledge('kustomize deploy pipeline', 5)
    expect(after.results.map((r) => r.slug)).not.toContain('old-decision')
    expect(after.results.map((r) => r.slug)).toContain('new-decision')
    // Past the first 5 places it is still reachable, flagged as history.
    const deep = await svc.searchKnowledge('kustomize deploy pipeline', 10)
    expect(deep.results.findIndex((r) => r.slug === 'old-decision')).toBe(5)
    expect(deep.results.find((r) => r.slug === 'old-decision')?.superseded).toBe(true)
    const history = await svc.searchKnowledge('kustomize deploy pipeline', 5, {
      includeHistory: true
    })
    expect(history.results.map((r) => r.slug)).toContain('old-decision')
  })

  it("records who and when: source + valid_from on SUPERSEDES, valid_to on the old note's edges", async () => {
    await seed('feat', 'a feature', 'feature')
    await seed('old', 'old way')
    await seed('new', 'new way')
    edges.add('old', 'feat', 'DECIDED_BY', { source: 'user' })
    const r = await svc.supersedeKnowledge({ newSlug: 'new', oldSlug: 'old', source: 'task' })
    expect(r).toMatchObject({ validFrom: NOW, source: 'task', closedEdges: 1 })
    const sup = edges.getEdge('new', 'old', 'SUPERSEDES')
    expect(sup).toMatchObject({ validFrom: NOW, validTo: null, source: 'task' })
    expect(edges.getEdge('old', 'feat', 'DECIDED_BY')?.validTo).toBe(NOW)
    // The old note keeps its text and says what replaced it.
    const file = path.join(tmpDir, 'p1', 'docs', 'knowledge', 'old.md')
    const parsed = parseFrontmatter(fs.readFileSync(file, 'utf8'))
    expect(parsed.body).toContain('old way')
    expect(parsed.frontmatter.structured).toMatchObject({
      status: 'superseded',
      supersededBy: 'new'
    })
  })

  it('refuses self-supersede, unknown slugs and a two-note cycle', async () => {
    await seed('a', 'one')
    await seed('b', 'two')
    await expect(
      svc.supersedeKnowledge({ newSlug: 'a', oldSlug: 'a', source: 'user' })
    ).rejects.toThrow(KnowledgeValidationError)
    await expect(
      svc.supersedeKnowledge({ newSlug: 'a', oldSlug: 'zz', source: 'user' })
    ).rejects.toThrow(/not found/)
    await svc.supersedeKnowledge({ newSlug: 'b', oldSlug: 'a', source: 'user' })
    await expect(
      svc.supersedeKnowledge({ newSlug: 'a', oldSlug: 'b', source: 'user' })
    ).rejects.toThrow(/cycle/)
  })

  it('rejectedOptions round-trips through decision frontmatter', async () => {
    await svc.createKnowledge({
      projectId: 'p1',
      type: 'decision',
      scope: 'project',
      title: 'madr',
      body: 'chose helm',
      refs: [],
      slug: 'madr',
      structured: { rejectedOptions: ['kustomize: too many overlays', 'raw yaml'] }
    })
    const src = await svc.readKnowledgeSource('madr')
    expect(src?.frontmatter.structured?.rejectedOptions).toEqual([
      'kustomize: too many overlays',
      'raw yaml'
    ])
  })
})
