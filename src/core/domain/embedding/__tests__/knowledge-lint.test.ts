import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as crypto from 'crypto'
import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import { initSchema } from '../../repositories/schema'
import { ProjectRepository } from '../../repositories/project-repository'
import { KnowledgeRepository } from '../../repositories/knowledge-repository'
import { RelationshipRepository } from '../../repositories/relationship-repository'
import { KnowledgeDuplicateError, KnowledgeService } from '../../knowledge-service'
import { OntologyRepository } from '../../ontology'
import { KnowledgeLint } from '../../knowledge-lint'
import { classifyPair, jaccard, textTokens, type NoteText } from '../../knowledge-dedup'
import { EmbeddingStore } from '../embedding-store'
import { KnowledgeLexicalIndex } from '../lexical-index'
import type { EmbeddingProvider } from '../embedding-provider.interface'
import type { GitOps } from '../../knowledge-git'

// TASK-3909 — capture with dedup, and a report-only knowledge_lint.

// One axis per topic word, so the test decides which notes are "about the same thing".
class TopicProvider implements EmbeddingProvider {
  readonly id = 'topic-test'
  readonly dims = 4
  async embed(text: string): Promise<Float32Array> {
    const t = text.toLowerCase()
    if (t.includes('deploy')) return Float32Array.from([1, 0, 0, 0])
    if (t.includes('billing')) return Float32Array.from([0, 1, 0, 0])
    if (t.includes('cache')) return Float32Array.from([0, 0, 1, 0])
    return Float32Array.from([0, 0, 0, 1])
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

const DEPLOY =
  'The deploy pipeline must run database migrations before the new pods start serving traffic, otherwise requests hit missing columns'

let tmpDir: string
let dbPath: string
let db: Database.Database
let svc: KnowledgeService
let sameNoteCalls: Array<[NoteText, NoteText]>
let sameNoteAnswer: boolean

const create = (
  slug: string,
  type: 'gotcha' | 'decision' | 'learning',
  body: string,
  extra: { allowDuplicate?: boolean; refs?: string[] } = {}
): Promise<unknown> =>
  svc.createKnowledge({
    projectId: 'p1',
    type,
    scope: 'project',
    title: slug,
    body,
    refs: (extra.refs ?? []).map((p) => ({ path: p, commitSha: 'sha1' })),
    slug,
    allowDuplicate: extra.allowDuplicate
  })
const drain = (): Promise<void> => new Promise((r) => setTimeout(r, 60))
const noteFile = (slug: string): string =>
  path.join(tmpDir, 'p1', 'docs', 'knowledge', `${slug}.md`)

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'klint-'))
  dbPath = path.join(tmpDir, 'test.db')
  db = new Database(dbPath)
  sqliteVec.load(db)
  initSchema(db)
  const projects = new ProjectRepository(db)
  fs.mkdirSync(path.join(tmpDir, 'p1'))
  projects.ensure('p1', 'p1', path.join(tmpDir, 'p1'))
  const store = new EmbeddingStore(db, true)
  const provider = new TopicProvider()
  store.ensureSchema(provider)
  sameNoteCalls = []
  sameNoteAnswer = false
  svc = new KnowledgeService({
    knowledge: new KnowledgeRepository(db),
    projects,
    git,
    contentRoot: path.join(tmpDir, 'vault'),
    embeddingStore: store,
    embeddingProvider: async () => provider,
    edges: new RelationshipRepository(db),
    lexicalIndex: new KnowledgeLexicalIndex(db),
    ontology: new OntologyRepository(db),
    judge: {
      sameNote: async (a, b) => {
        sameNoteCalls.push([a, b])
        return sameNoteAnswer
      }
    }
  })
})

afterEach(() => {
  if (db.open) db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('classifyPair', () => {
  it('needs both signals for a duplicate, and enough words', () => {
    expect(classifyPair(0.1, 0.9, 20)).toBe('duplicate')
    expect(classifyPair(0.1, 0.4, 20)).toBe('ambiguous')
    expect(classifyPair(0.9, 0.9, 20)).toBe('ambiguous')
    expect(classifyPair(0.9, 0.1, 20)).toBe('distinct')
    expect(classifyPair(0.0, 1.0, 3)).toBe('distinct') // too short to tell
    expect(jaccard(textTokens('a deploy step'), textTokens('deploy step'))).toBe(1)
  })
})

describe('AC-1 — capture proposes the existing note instead of a duplicate', () => {
  it('refuses a near-identical note and names the existing slug; allowDuplicate overrides', async () => {
    await create('migrate-before-serving', 'gotcha', DEPLOY)
    await drain()
    const err = await create('run-migrations-first', 'gotcha', `${DEPLOY}.`).catch((e) => e)
    expect(err).toBeInstanceOf(KnowledgeDuplicateError)
    expect((err as KnowledgeDuplicateError).existingSlug).toBe('migrate-before-serving')
    expect((err as Error).message).toMatch(/knowledge_update|knowledge_supersede/)
    expect(fs.existsSync(noteFile('run-migrations-first'))).toBe(false)
    expect(sameNoteCalls).toHaveLength(0) // a clear duplicate needs no model

    await create('run-migrations-first', 'gotcha', `${DEPLOY}.`, { allowDuplicate: true })
    expect(fs.existsSync(noteFile('run-migrations-first'))).toBe(true)
  })

  it('asks the judge only about an ambiguous pair', async () => {
    await create('migrate-before-serving', 'gotcha', DEPLOY)
    await create(
      'cache-ttl',
      'learning',
      'cache entries expire after ten minutes so a stale price can show briefly to buyers'
    )
    await drain()
    // Same subject (deploy axis), different wording: ambiguous.
    const ambiguous =
      'During a deploy the pipeline applies migrations; new pods must wait for them before serving'
    sameNoteAnswer = true
    await expect(create('wait-for-migrations', 'gotcha', ambiguous)).rejects.toThrow(
      /confirmed by the judge/
    )
    expect(sameNoteCalls).toHaveLength(1)
    expect(sameNoteCalls[0][1].slug).toBe('migrate-before-serving')
    sameNoteAnswer = false
    await create('wait-for-migrations', 'gotcha', ambiguous)
    expect(sameNoteCalls).toHaveLength(2)
    // Unrelated text: no candidate is close enough to ask about.
    await create(
      'billing-rounding',
      'learning',
      'billing rounds every invoice line to two decimals before summing the total due'
    )
    expect(sameNoteCalls).toHaveLength(2)
  })
})

const seedLintFixture = async (): Promise<void> => {
  // stale: a note with refs (the fake isStale says it moved)
  await create(
    'stale-note',
    'learning',
    'a learning about the cache warmup order that points at code',
    {
      refs: ['src/cache.ts']
    }
  )
  // orphan: no edges at all (stale-note is one too)
  await create('lonely-learning', 'learning', 'a learning nothing links to')
  // missing fields: file gone, and a body emptied after the fact
  await create('gone-note', 'learning', 'this file will be deleted')
  await create('emptied-note', 'learning', 'this body will be removed')
  // near-duplicate pair, written on purpose
  await create('dup-a', 'gotcha', DEPLOY)
  await drain()
  await create('dup-b', 'gotcha', `${DEPLOY}!`, { allowDuplicate: true })
  // two current decisions on the same subject (billing axis), worded differently
  await create(
    'billing-in-cents',
    'decision',
    'billing stores every amount as integer cents in the ledger'
  )
  await create(
    'billing-as-decimal',
    'decision',
    'billing keeps decimal strings for amounts so currencies with three digits fit'
  )
  // a third decision on another subject: never a candidate
  await create('cache-is-redis', 'decision', 'the cache layer is redis with a ten minute ttl')
  await drain()
  fs.unlinkSync(noteFile('gone-note'))
  const emptied = fs.readFileSync(noteFile('emptied-note'), 'utf8')
  fs.writeFileSync(noteFile('emptied-note'), emptied.replace('this body will be removed', ''))
  db.prepare(
    "INSERT INTO relationships (from_id, to_id, type) VALUES ('dup-a', 'no-such-feature', 'ABOUT')"
  ).run()
}

describe('AC-2 — knowledge_lint lists each problem kind with slugs', () => {
  it('on a seeded fixture', async () => {
    await seedLintFixture()
    const lint = new KnowledgeLint(db, {
      isStale: async (slug) => slug === 'stale-note',
      judge: { contradicts: async () => true }
    })
    const r = await lint.run({ projectId: 'p1' })
    expect(r.stale).toEqual(['stale-note'])
    expect(r.orphan).toEqual(expect.arrayContaining(['lonely-learning', 'stale-note']))
    expect(r.orphan).not.toContain('dup-a') // it has an edge
    expect(r.missingFields).toEqual(
      expect.arrayContaining([
        { slug: 'gone-note', problems: ['file missing or unreadable'] },
        { slug: 'emptied-note', problems: ['a learning needs body'] }
      ])
    )
    expect(r.danglingEdges).toEqual([
      {
        fromId: 'dup-a',
        edgeType: 'ABOUT',
        toId: 'no-such-feature',
        problem: 'endpoint in no table'
      }
    ])
    expect(r.nearDuplicates.map((p) => [p.a, p.b])).toEqual([['dup-a', 'dup-b']])
    expect(r.contradictory.map((p) => [p.a, p.b, p.verdict])).toEqual([
      ['billing-as-decimal', 'billing-in-cents', 'contradicts']
    ])
    expect(r.counts).toMatchObject({
      stale: 1,
      nearDuplicates: 1,
      contradictory: 1,
      danglingEdges: 1
    })
  })
})

describe('AC-3 — knowledge_lint writes nothing', () => {
  it('leaves the DB file byte-identical', async () => {
    await seedLintFixture()
    db.close()
    const hash = (): string =>
      crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex')
    const before = hash()
    const ro = new Database(dbPath)
    sqliteVec.load(ro)
    const r = await new KnowledgeLint(ro, {
      isStale: async () => true,
      judge: { contradicts: async () => false }
    }).run({})
    ro.close()
    expect(r.notes).toBeGreaterThan(0)
    expect(hash()).toBe(before)
  })
})

describe('AC-4 — the model sees only flagged pairs, and the report counts its calls', () => {
  it('calls the judge once per same-subject decision pair, capped by maxJudged', async () => {
    await seedLintFixture()
    const asked: string[] = []
    const judge = {
      contradicts: async (a: NoteText, b: NoteText): Promise<boolean> => {
        asked.push(`${a.slug}|${b.slug}`)
        return false
      }
    }
    const r = await new KnowledgeLint(db, { judge }).run({ projectId: 'p1', skipStale: true })
    expect(asked).toEqual(['billing-as-decimal|billing-in-cents'])
    expect(r.judge).toEqual({ candidates: 1, modelCalls: 1, configured: true })
    expect(r.contradictory).toEqual([]) // judged consistent

    const capped = await new KnowledgeLint(db, { judge }).run({ projectId: 'p1', maxJudged: 0 })
    expect(capped.judge.modelCalls).toBe(0)
    expect(capped.contradictory.map((p) => p.verdict)).toEqual(['unjudged'])

    const none = await new KnowledgeLint(db).run({ projectId: 'p1' })
    expect(none.judge).toEqual({ candidates: 1, modelCalls: 0, configured: false })
  })
})
