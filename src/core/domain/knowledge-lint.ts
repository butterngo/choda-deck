import * as fs from 'fs'
import type Database from 'better-sqlite3'
import { parseFrontmatter } from './knowledge-frontmatter'
import { OntologyRepository } from './ontology'
import {
  DUP_DISTANCE,
  classifyPair,
  jaccard,
  textTokens,
  type KnowledgeJudge,
  type NoteText
} from './knowledge-dedup'

// TASK-3909 (goal TASK-3904, company brain phase 4) — knowledge_lint: what in
// the store needs a human, reported and never fixed. It only reads: SELECTs,
// note files, and the stored vectors (it embeds nothing, so it cannot trigger
// an embedding write either).
//
// Deterministic checks first:
//   stale           a ref has commits since its pin (the caller's isStale)
//   orphan          a note with no current edge in or out
//   missing-fields  the note's file is gone, or lacks a field the ontology requires
//   dangling-edge   an edge whose endpoint is in no table, or whose types the ontology refuses
//   near-duplicate  two notes of a project close on both embedding and word overlap
//   contradictory   two current decisions of a project on the same subject (embedding
//                   distance ≤ SUBJECT_DISTANCE): the rules can only say "same subject", so
//                   these pairs — and only these — go to the judge, at most maxJudged of them.

/** ≈ cosine 0.75: two decisions this close are about the same thing. */
export const SUBJECT_DISTANCE = 0.7
export const DEFAULT_MAX_JUDGED = 20

export interface KnowledgeLintInput {
  projectId?: string
  /** Skip the git-backed staleness check (it runs git per ref). */
  skipStale?: boolean
  maxJudged?: number
  /** Cap each list in the report (counts stay exact). Default 200. */
  listLimit?: number
}

export interface LintPair {
  a: string
  b: string
  distance: number
  overlap?: number
  /** contradictory only: the judge's answer; 'unjudged' without a judge or past maxJudged. */
  verdict?: 'contradicts' | 'consistent' | 'unjudged'
}

export interface KnowledgeLintReport {
  projectId: string | null
  notes: number
  counts: Record<
    'stale' | 'orphan' | 'missingFields' | 'danglingEdges' | 'nearDuplicates' | 'contradictory',
    number
  >
  stale: string[]
  orphan: string[]
  missingFields: Array<{ slug: string; problems: string[] }>
  danglingEdges: Array<{ fromId: string; edgeType: string; toId: string; problem: string }>
  nearDuplicates: LintPair[]
  /** Same-subject decision pairs; `verdict` says what the judge found. */
  contradictory: LintPair[]
  /** Pairs the rules flagged for the judge, and how many calls it took. */
  judge: { candidates: number; modelCalls: number; configured: boolean }
  tookMs: number
}

export interface KnowledgeLintOperations {
  lintKnowledge(input: KnowledgeLintInput): Promise<KnowledgeLintReport>
}

export interface KnowledgeLintDeps {
  isStale?: (slug: string) => Promise<boolean>
  judge?: Pick<KnowledgeJudge, 'contradicts'>
}

interface NoteRow {
  slug: string
  type: string
  title: string
  file_path: string
  project_id: string
}

export class KnowledgeLint {
  private readonly ontology: OntologyRepository

  constructor(
    private readonly db: Database.Database,
    private readonly deps: KnowledgeLintDeps = {}
  ) {
    this.ontology = new OntologyRepository(db)
  }

  async run(input: KnowledgeLintInput = {}): Promise<KnowledgeLintReport> {
    const started = Date.now()
    const limit = input.listLimit ?? 200
    const notes = (
      input.projectId
        ? this.db
            .prepare(
              'SELECT slug, type, title, file_path, project_id FROM knowledge_index WHERE project_id = ? ORDER BY slug'
            )
            .all(input.projectId)
        : this.db
            .prepare(
              'SELECT slug, type, title, file_path, project_id FROM knowledge_index ORDER BY slug'
            )
            .all()
    ) as NoteRow[]
    const inScope = new Set(notes.map((n) => n.slug))
    const texts = new Map<string, NoteText & { fm: ReturnType<typeof parseFrontmatter> | null }>()
    const read = (n: NoteRow): NoteText & { fm: ReturnType<typeof parseFrontmatter> | null } => {
      const hit = texts.get(n.slug)
      if (hit) return hit
      let fm: ReturnType<typeof parseFrontmatter> | null = null
      try {
        fm = parseFrontmatter(fs.readFileSync(n.file_path, 'utf8'))
      } catch {
        fm = null
      }
      const t = { slug: n.slug, title: n.title, body: fm?.body ?? '', fm }
      texts.set(n.slug, t)
      return t
    }

    // missing-fields
    const missingFields: KnowledgeLintReport['missingFields'] = []
    for (const n of notes) {
      const t = read(n)
      if (!t.fm) {
        missingFields.push({ slug: n.slug, problems: ['file missing or unreadable'] })
        continue
      }
      const problems = this.ontology.checkNote(n.type, {
        title: t.fm.frontmatter.title,
        body: t.fm.body,
        refs: t.fm.frontmatter.refs,
        structured: t.fm.frontmatter.structured as Record<string, unknown> | undefined
      })
      if (problems.length > 0) missingFields.push({ slug: n.slug, problems })
    }

    // orphan
    const linked = new Set(
      (
        this.db
          .prepare(
            'SELECT from_id AS id FROM relationships WHERE valid_to IS NULL UNION SELECT to_id FROM relationships WHERE valid_to IS NULL'
          )
          .all() as Array<{ id: string }>
      ).map((r) => r.id)
    )
    const orphan = notes.filter((n) => !linked.has(n.slug)).map((n) => n.slug)

    // dangling-edge (edges touching the scope)
    const audit = this.ontology.auditEdges()
    const touches = (a: string, b: string): boolean =>
      !input.projectId || inScope.has(a) || inScope.has(b)
    const danglingEdges: KnowledgeLintReport['danglingEdges'] = [
      ...audit.unresolved
        .filter((u) => touches(u.fromId, u.toId))
        .map((u) => ({ ...u, problem: 'endpoint in no table' })),
      ...audit.violations
        .filter((v) => touches(v.fromId, v.toId))
        .map((v) => ({ fromId: v.fromId, edgeType: v.edgeType, toId: v.toId, problem: v.message }))
    ]

    // stale
    const stale: string[] = []
    if (!input.skipStale && this.deps.isStale) {
      for (const n of notes) {
        const t = read(n)
        if (!t.fm || t.fm.frontmatter.refs.length === 0) continue
        if (await this.deps.isStale(n.slug)) stale.push(n.slug)
      }
    }

    // near-duplicate + contradictory, from the stored first-chunk vectors
    const vectors = this.firstChunkVectors(input.projectId)
    const superseded = new Set(
      (
        this.db
          .prepare("SELECT to_id FROM relationships WHERE type = 'SUPERSEDES' AND valid_to IS NULL")
          .all() as Array<{ to_id: string }>
      ).map((r) => r.to_id)
    )
    const byProject = new Map<string, NoteRow[]>()
    for (const n of notes) {
      if (!vectors.has(n.slug)) continue
      const list = byProject.get(n.project_id) ?? []
      list.push(n)
      byProject.set(n.project_id, list)
    }
    const nearDuplicates: LintPair[] = []
    const sameSubject: LintPair[] = []
    for (const list of byProject.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]
          const b = list[j]
          const d = l2(vectors.get(a.slug)!, vectors.get(b.slug)!)
          const bothCurrentDecisions =
            a.type === 'decision' &&
            b.type === 'decision' &&
            !superseded.has(a.slug) &&
            !superseded.has(b.slug)
          if (d <= DUP_DISTANCE) {
            const ta = textTokens(`${read(a).title}\n${read(a).body}`)
            const tb = textTokens(`${read(b).title}\n${read(b).body}`)
            const overlap = jaccard(ta, tb)
            if (classifyPair(d, overlap, Math.min(ta.size, tb.size)) === 'duplicate') {
              nearDuplicates.push({
                a: a.slug,
                b: b.slug,
                distance: round(d),
                overlap: round(overlap)
              })
              continue // a duplicate pair is not also a contradiction candidate
            }
          }
          if (bothCurrentDecisions && d <= SUBJECT_DISTANCE) {
            sameSubject.push({ a: a.slug, b: b.slug, distance: round(d) })
          }
        }
      }
    }

    // contradictory — the judge sees only the flagged pairs, nearest first
    sameSubject.sort((x, y) => x.distance - y.distance)
    const maxJudged = input.maxJudged ?? DEFAULT_MAX_JUDGED
    let modelCalls = 0
    const noteOf = new Map(notes.map((n) => [n.slug, n]))
    for (const p of sameSubject) {
      if (!this.deps.judge || modelCalls >= maxJudged) {
        p.verdict = 'unjudged'
        continue
      }
      modelCalls++
      const contradicts = await this.deps.judge.contradicts(
        read(noteOf.get(p.a)!),
        read(noteOf.get(p.b)!)
      )
      p.verdict = contradicts ? 'contradicts' : 'consistent'
    }
    const contradictory = sameSubject.filter((p) => p.verdict !== 'consistent')

    const report: KnowledgeLintReport = {
      projectId: input.projectId ?? null,
      notes: notes.length,
      counts: {
        stale: stale.length,
        orphan: orphan.length,
        missingFields: missingFields.length,
        danglingEdges: danglingEdges.length,
        nearDuplicates: nearDuplicates.length,
        contradictory: contradictory.length
      },
      stale: stale.slice(0, limit),
      orphan: orphan.slice(0, limit),
      missingFields: missingFields.slice(0, limit),
      danglingEdges: danglingEdges.slice(0, limit),
      nearDuplicates: nearDuplicates.slice(0, limit),
      contradictory: contradictory.slice(0, limit),
      judge: {
        candidates: sameSubject.length,
        modelCalls,
        configured: !!this.deps.judge
      },
      tookMs: Date.now() - started
    }
    return report
  }

  /** slug → its first chunk's stored vector; empty when the vector table is absent. */
  private firstChunkVectors(projectId?: string): Map<string, Float32Array> {
    const out = new Map<string, Float32Array>()
    const tables = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('knowledge_vec','knowledge_chunk_map')"
        )
        .get() as { n: number }
    ).n
    if (tables < 2) return out
    let rows: Array<{ slug: string; embedding: Buffer }>
    try {
      rows = this.db
        .prepare(
          `SELECT ki.slug AS slug, v.embedding AS embedding
           FROM knowledge_chunk_map c
           JOIN knowledge_vec v ON v.rowid = c.chunk_id
           JOIN knowledge_index ki ON ki.rowid = c.entry_rowid
           WHERE c.chunk_index = 0 ${projectId ? 'AND ki.project_id = ?' : ''}`
        )
        .all(...(projectId ? [projectId] : [])) as Array<{ slug: string; embedding: Buffer }>
    } catch {
      return out // sqlite-vec not loaded on this handle
    }
    for (const r of rows) {
      const b = r.embedding
      out.set(r.slug, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
    }
    return out
  }
}

function l2(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    s += d * d
  }
  return Math.sqrt(s)
}

const round = (x: number): number => Math.round(x * 1000) / 1000
