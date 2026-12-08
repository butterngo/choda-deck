import * as fs from 'fs'
import type Database from 'better-sqlite3'
import { parseFrontmatter } from './knowledge-frontmatter'
import type { KnowledgeSearchFilter, KnowledgeSearchResult, KnowledgeType } from './knowledge-types'
import type { RelationshipRepository } from './repositories/relationship-repository'
import { NO_MATCH_DISTANCE } from './embedding/relevance'

// TASK-3907 (goal TASK-3904, company brain phase 3) — the few notes that matter
// for the work an agent is starting, or an explicit "nothing relevant".
//
// Candidates come from four places, each with a fixed base score:
//   cited    1.0  the task text names the note's slug
//   guards   0.9  a gotcha GUARDS a code_ref covering a file in scope
//   refs     0.8  a gotcha/decision whose frontmatter refs cover a file in scope
//   feature  0.7  a gotcha ABOUT a feature the task (or its parent) REALIZES; the
//                 feature note itself scores 0.5
//   search   0.75 for the single best hybrid-search hit on the task text within
//                 the task's organisation (distance ≤ CONTEXT_DISTANCE_CUT), and
//                 only when that hit is a lesson (gotcha or learning). Any other
//                 confident hit only corroborates a note another source found
//                 (0.65 − 0.03 × rank, +0.1 for a gotcha or decision). TASK-3910:
//                 when every confident hit counted, the pack was the top ~6 hits
//                 of every task, mostly subsystem ADRs — 1 useful note in 47.
// A note found by several sources takes its best score plus 0.1 per extra
// source. Only notes scoring at least MIN_SCORE pass the gate; they are packed
// best first until the token budget is spent. Superseded notes never enter.

export const CONTEXT_MAX_TOKENS = 1500
export const MIN_SCORE = 0.6
/** Swept on the TASK-3907 set: task-length queries sit closer than one-line ones. */
/** The swept no-match cut of knowledge_search (TASK-1622), not tuned on the TASK-3907 set. */
export const CONTEXT_DISTANCE_CUT = NO_MATCH_DISTANCE
const SEARCH_DEPTH = 10
const QUERY_CHARS = 1000
const EXCERPT_CHARS = 280

export type ContextReason = 'cited' | 'guards' | 'refs' | 'feature' | 'search'

/** Note types that state a lesson; only these may enter on search alone (TASK-3910). */
export const LESSON_TYPES: ReadonlySet<KnowledgeType> = new Set<KnowledgeType>([
  'gotcha',
  'learning'
])

export interface KnowledgeContextItem {
  slug: string
  type: KnowledgeType
  title: string
  score: number
  reasons: ContextReason[]
  excerpt: string
}

export interface KnowledgeContextInput {
  taskId?: string
  /** Repo-relative paths in scope (with or without a task). */
  files?: string[]
  projectId?: string
  /** Only notes created strictly before this ISO time (historical replay). */
  asOf?: string
  /** Ignore slugs the task text names (replay without the answer key). */
  excludeCitations?: boolean
  /** Use the files the task's sessions touched (default true). */
  useTouches?: boolean
  maxTokens?: number
  /** TASK-3910 — log what was served to this session (never in a replay with asOf). */
  sessionId?: string
  /** Who asked: 'session_start' or 'knowledge_context' (default). */
  via?: 'session_start' | 'knowledge_context'
  /** TASK-3910 — return every candidate and search hit with why it was kept or dropped. */
  explain?: boolean
}

/**
 * TASK-3910 — one line of the explain trace. `outcome`: packed (served),
 * below-threshold, over-budget, search-only (a confident hit that search alone
 * may not serve: not the top hit, or not a lesson) or far (past the distance cut).
 */
export interface ContextTraceRow {
  slug: string
  type: KnowledgeType | null
  score: number | null
  reasons: ContextReason[]
  searchRank: number | null
  distance: number | null
  outcome: 'packed' | 'below-threshold' | 'over-budget' | 'search-only' | 'far'
}

/** TASK-3910 — one row of the served-knowledge log. */
export interface ServedKnowledgeRow {
  sessionId: string
  taskId: string | null
  /** null = the build served nothing; `note` says why. */
  slug: string | null
  rank: number | null
  score: number | null
  reasons: string[]
  via: string
  note: string | null
  servedAt: string
}

export interface KnowledgeContextResult {
  taskId: string | null
  items: KnowledgeContextItem[]
  tokens: number
  /** Non-empty only when items is empty: why nothing passed. */
  reason?: string
  candidates: number
  tookMs: number
  /** Of tookMs, the time spent in hybrid search (embedding the task text included). */
  searchMs: number
  /** Only with `explain`: every candidate and search hit, best first. */
  trace?: ContextTraceRow[]
}

/** TASK-3907 — the few notes that matter for a task or a set of files, or an empty result with the reason. */
export interface KnowledgeContextOperations {
  getKnowledgeContext(input: KnowledgeContextInput): Promise<KnowledgeContextResult>
  /** TASK-3910 — what knowledge_context served to a session, in serving order. */
  getServedKnowledge(sessionId: string): Promise<ServedKnowledgeRow[]>
}

export type ContextSearch = (
  query: string,
  k: number,
  filter: KnowledgeSearchFilter
) => Promise<KnowledgeSearchResult>

interface IndexRow {
  slug: string
  type: KnowledgeType
  title: string
  file_path: string
  project_id: string
  created_at: string
}

interface Candidate {
  best: number
  reasons: Set<ContextReason>
}

/** ~4 characters per token: the usual estimate for English prose and JSON. */
export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4)
}

/**
 * Created strictly before `asOf` (TASK-3910). Most notes carry a date-only
 * created_at, which means "some time that day": such a note counts only when its
 * day is before asOf's day, because a note written the same day may be the
 * lesson of the very task being replayed.
 */
export function createdBefore(createdAt: string, asOf: string): boolean {
  return createdAt.length <= 10 ? createdAt < asOf.slice(0, 10) : createdAt < asOf
}

export function combineScore(c: Candidate): number {
  return Math.round((c.best + 0.1 * (c.reasons.size - 1)) * 1000) / 1000
}

/** Best first, then pack until the budget would be exceeded. Pure. */
export function packItems(
  items: KnowledgeContextItem[],
  maxTokens: number
): { items: KnowledgeContextItem[]; tokens: number } {
  const sorted = [...items].sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug))
  const out: KnowledgeContextItem[] = []
  let tokens = estimateTokens('{"items":[]}')
  for (const it of sorted) {
    const t = estimateTokens(JSON.stringify(it)) + 1
    if (tokens + t > maxTokens) continue
    out.push(it)
    tokens += t
  }
  return { items: out, tokens }
}

export class KnowledgeContextService {
  constructor(
    private readonly db: Database.Database,
    private readonly edges: RelationshipRepository,
    private readonly search: ContextSearch
  ) {}

  async build(input: KnowledgeContextInput): Promise<KnowledgeContextResult> {
    const started = Date.now()
    const maxTokens = input.maxTokens ?? CONTEXT_MAX_TOKENS
    const task = input.taskId
      ? (this.db
          .prepare('SELECT id, project_id, parent_task_id, title, body FROM tasks WHERE id = ?')
          .get(input.taskId) as
          | {
              id: string
              project_id: string
              parent_task_id: string | null
              title: string
              body: string | null
            }
          | undefined)
      : undefined
    if (input.taskId && !task) throw new Error(`Task ${input.taskId} not found`)
    const projectId = input.projectId ?? task?.project_id
    const superseded = this.edges.supersededIds()
    const index = new Map<string, IndexRow>()
    const rowOf = (slug: string): IndexRow | null => {
      if (index.has(slug)) return index.get(slug)!
      const r = this.db
        .prepare(
          'SELECT slug, type, title, file_path, project_id, created_at FROM knowledge_index WHERE slug = ?'
        )
        .get(slug) as IndexRow | undefined
      if (r) index.set(slug, r)
      return r ?? null
    }
    const eligible = (r: IndexRow | null): r is IndexRow =>
      !!r && !superseded.has(r.slug) && (!input.asOf || createdBefore(r.created_at, input.asOf))

    const cands = new Map<string, Candidate>()
    const add = (slug: string, reason: ContextReason, score: number): void => {
      if (!eligible(rowOf(slug))) return
      const c = cands.get(slug) ?? { best: 0, reasons: new Set<ContextReason>() }
      c.best = Math.max(c.best, score)
      c.reasons.add(reason)
      cands.set(slug, c)
    }

    let text = task ? `${task.title}\n${task.body ?? ''}` : ''
    // cited — a slug written in the task text (long slugs only: short ones like
    // "sad" would match prose).
    if (text) {
      const slugs = this.db
        .prepare('SELECT slug FROM knowledge_index WHERE length(slug) >= 12')
        .all() as Array<{ slug: string }>
      for (const { slug } of slugs) {
        if (!text.includes(slug)) continue
        if (input.excludeCitations) {
          // The answer key is the slug and, when quoted, the note's title.
          text = text.split(slug).join(' ')
          const title = rowOf(slug)?.title
          if (title) text = text.split(title).join(' ')
        } else add(slug, 'cited', 1.0)
      }
    }

    // files in scope: given, plus what the task's sessions touched.
    const files = new Set(input.files ?? [])
    if (task && input.useTouches !== false) {
      const touched = this.db
        .prepare(
          'SELECT c.path FROM task_code_refs t JOIN code_refs c ON c.slug = t.code_ref_slug WHERE t.task_id = ?'
        )
        .all(task.id) as Array<{ path: string }>
      for (const t of touched) files.add(t.path)
    }
    if (files.size > 0 && projectId) {
      const guards = this.db
        .prepare(
          `SELECT r.from_id AS slug, g.path AS path FROM relationships r
           JOIN code_refs g ON g.slug = r.to_id
           WHERE r.type = 'GUARDS' AND r.valid_to IS NULL AND g.project_id = ?`
        )
        .all(projectId) as Array<{ slug: string; path: string }>
      for (const g of guards) {
        if ([...files].some((f) => f.startsWith(g.path))) add(g.slug, 'guards', 0.9)
      }
      const notes = this.db
        .prepare(
          "SELECT slug, type, title, file_path, project_id, created_at FROM knowledge_index WHERE project_id = ? AND type IN ('gotcha','decision')"
        )
        .all(projectId) as IndexRow[]
      for (const n of notes) {
        index.set(n.slug, n)
        const refs = this.refPaths(n.file_path)
        if (
          refs.some((p) => [...files].some((f) => f === p || f.startsWith(p) || p.startsWith(f)))
        ) {
          add(n.slug, 'refs', 0.8)
        }
      }
    }

    // feature — task (or parent) → REALIZES → feature ← ABOUT ← gotcha.
    if (task) {
      for (const start of [task.id, task.parent_task_id].filter((x): x is string => !!x)) {
        for (const f of this.edges.getFrom(start, 'REALIZES')) {
          add(f.toId, 'feature', 0.5)
          for (const g of this.edges.getTo(f.toId, 'ABOUT')) add(g.fromId, 'feature', 0.7)
        }
      }
    }

    let searchMs = 0
    const searchInfo = new Map<string, { rank: number; distance: number | null }>()
    // search — the task text (or the file names) through hybrid search.
    // Scope: every project of the task project's organisation, so a lesson
    // learned in one personal project reaches another, and never one of a
    // different organisation. The embedding model reads ~256 tokens, so the
    // first QUERY_CHARS characters carry the signal and keep the embed cheap.
    const query = (text || [...files].join(' ')).slice(0, QUERY_CHARS)
    if (query.trim()) {
      const scope = this.scopeProjects(projectId)
      const searchStarted = Date.now()
      // A replay (asOf) searches deeper and ranks among the notes that existed
      // then: later notes must not crowd the earlier ones out of the top
      // SEARCH_DEPTH (TASK-3910).
      const r = await this.search(query, input.asOf ? SEARCH_DEPTH * 5 : SEARCH_DEPTH, {
        projectIds: [...scope],
        excerpts: false
      })
      searchMs = Date.now() - searchStarted
      if (r.enabled) {
        let rank = 0
        for (const h of r.results) {
          if (rank >= SEARCH_DEPTH) break
          if (!eligible(rowOf(h.slug))) continue
          searchInfo.set(h.slug, { rank, distance: h.distance })
          if (h.distance !== null && h.distance <= CONTEXT_DISTANCE_CUT) {
            if (rank === 0 && LESSON_TYPES.has(h.type)) add(h.slug, 'search', 0.75)
            else if (cands.has(h.slug)) {
              const bonus = h.type === 'gotcha' || h.type === 'decision' ? 0.1 : 0
              add(h.slug, 'search', 0.65 - 0.03 * rank + bonus)
            }
          }
          rank++
        }
      }
    }

    const passing: KnowledgeContextItem[] = []
    for (const [slug, c] of cands) {
      const score = combineScore(c)
      if (score < MIN_SCORE) continue
      const row = rowOf(slug)!
      passing.push({
        slug,
        type: row.type,
        title: row.title,
        score,
        reasons: [...c.reasons].sort(),
        excerpt: this.excerpt(row.file_path)
      })
    }
    const packed = packItems(passing, maxTokens)
    const result: KnowledgeContextResult = {
      taskId: task?.id ?? null,
      items: packed.items,
      tokens: packed.tokens,
      candidates: cands.size,
      tookMs: Date.now() - started,
      searchMs
    }
    if (packed.items.length === 0) {
      result.reason =
        cands.size === 0
          ? 'nothing relevant: no note is cited, linked through a feature, guards a file in scope, or is a confident search match'
          : `nothing relevant: ${cands.size} candidate(s), none scored ${MIN_SCORE} or more`
    }
    if (input.explain) {
      const packedSlugs = new Set(packed.items.map((i) => i.slug))
      const trace: ContextTraceRow[] = []
      for (const [slug, c] of cands) {
        const score = combineScore(c)
        const info = searchInfo.get(slug)
        trace.push({
          slug,
          type: rowOf(slug)?.type ?? null,
          score,
          reasons: [...c.reasons].sort(),
          searchRank: info?.rank ?? null,
          distance: info?.distance ?? null,
          outcome: packedSlugs.has(slug)
            ? 'packed'
            : score < MIN_SCORE
              ? 'below-threshold'
              : 'over-budget'
        })
      }
      for (const [slug, info] of searchInfo) {
        if (cands.has(slug)) continue
        trace.push({
          slug,
          type: rowOf(slug)?.type ?? null,
          score: null,
          reasons: [],
          searchRank: info.rank,
          distance: info.distance,
          outcome:
            info.distance !== null && info.distance <= CONTEXT_DISTANCE_CUT ? 'search-only' : 'far'
        })
      }
      trace.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.searchRank ?? 99) - (b.searchRank ?? 99))
      result.trace = trace
    }
    if (input.sessionId && !input.asOf) this.logServed(input, result)
    return result
  }

  private logServed(input: KnowledgeContextInput, r: KnowledgeContextResult): void {
    const ins = this.db.prepare(
      `INSERT INTO knowledge_served (session_id, task_id, slug, rank, score, reasons, via, note, served_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const at = new Date().toISOString()
    const via = input.via ?? 'knowledge_context'
    this.db.transaction(() => {
      if (r.items.length === 0) {
        ins.run(input.sessionId, r.taskId, null, null, null, '[]', via, r.reason ?? null, at)
      }
      r.items.forEach((it, i) =>
        ins.run(
          input.sessionId,
          r.taskId,
          it.slug,
          i + 1,
          it.score,
          JSON.stringify(it.reasons),
          via,
          null,
          at
        )
      )
    })()
  }

  served(sessionId: string): ServedKnowledgeRow[] {
    const rows = this.db
      .prepare(
        'SELECT session_id, task_id, slug, rank, score, reasons, via, note, served_at FROM knowledge_served WHERE session_id = ? ORDER BY id'
      )
      .all(sessionId) as Array<{
      session_id: string
      task_id: string | null
      slug: string | null
      rank: number | null
      score: number | null
      reasons: string
      via: string
      note: string | null
      served_at: string
    }>
    return rows.map((r) => ({
      sessionId: r.session_id,
      taskId: r.task_id,
      slug: r.slug,
      rank: r.rank,
      score: r.score,
      reasons: JSON.parse(r.reasons) as string[],
      via: r.via,
      note: r.note,
      servedAt: r.served_at
    }))
  }

  /** The projects sharing the given project's org; just the project when it has no org. */
  private scopeProjects(projectId: string | undefined): Set<string> {
    if (!projectId) return new Set()
    const p = this.db.prepare('SELECT org FROM projects WHERE id = ?').get(projectId) as
      | { org: string | null }
      | undefined
    if (!p?.org) return new Set([projectId])
    const rows = this.db.prepare('SELECT id FROM projects WHERE org = ?').all(p.org) as Array<{
      id: string
    }>
    return new Set(rows.map((r) => r.id))
  }

  private refPaths(filePath: string): string[] {
    try {
      return parseFrontmatter(fs.readFileSync(filePath, 'utf8')).frontmatter.refs.map((r) => r.path)
    } catch {
      return []
    }
  }

  private excerpt(filePath: string): string {
    let body: string
    try {
      body = parseFrontmatter(fs.readFileSync(filePath, 'utf8')).body
    } catch {
      return ''
    }
    const prose = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))
      .join(' ')
    return prose.length <= EXCERPT_CHARS ? prose : `${prose.slice(0, EXCERPT_CHARS - 1).trimEnd()}…`
  }
}
