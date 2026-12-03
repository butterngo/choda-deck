import type Database from 'better-sqlite3'
import type {
  AgentMemory,
  MemoryScopeType,
  MemoryType,
  CreateAgentMemoryInput,
  MemoryRecallQuery
} from '../task-types'
import { now, generateId } from './shared'
import { ftsQuery } from '../embedding/lexical-index'

// TASK-3255 — half-life h of the age decay 2^(−ageDays / h) in memory recall.
// Chosen by the half-life sweep of 2026-12-03 (scripts/memory-half-life-sweep.ts):
// 141 past session starts replayed against the live choda-deck DB, a memory
// counted relevant when written on the same task, its parent, a child or a
// sibling. Candidates h = 1, 2, 3, 5, 7, 14, 30, 60, 90, 180, 365 days and no
// decay; MRR / recall@10: 1d .708/.800, 3d .743/.793 (best MRR), 7d .724/.777,
// 30d .732/.689, 365d .660/.649, no decay .639/.642. Caveat: sibling tasks run
// close together in time, so this label favours recency; re-sweep when there
// are real "memory was used" labels.
export const MEMORY_HALF_LIFE_DAYS = 3

export interface RankedMemory {
  memory: AgentMemory
  /** True when the memory shares at least one term with the query. */
  matched: boolean
  score: number
}

function parseTags(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw as string)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

function parseEventIds(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw as string)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

function rowToAgentMemory(row: Record<string, unknown>): AgentMemory {
  return {
    id: row.id as string,
    scopeType: row.scope_type as MemoryScopeType,
    scopeId: row.scope_id as string,
    memoryType: row.memory_type as MemoryType,
    content: row.content as string,
    tags: parseTags(row.tags),
    importance: row.importance as number,
    sourceSessionId: (row.source_session_id as string) || null,
    sourceEventIds: parseEventIds(row.source_event_ids),
    createdAt: row.created_at as string,
    lastRecalledAt: (row.last_recalled_at as string) || null,
    recallCount: row.recall_count as number
  }
}

export class AgentMemoryRepository {
  constructor(private readonly db: Database.Database) {}

  create(input: CreateAgentMemoryInput): AgentMemory {
    const id = input.id || generateId('MEM')
    const ts = now()
    this.db
      .prepare(
        `INSERT INTO agent_memories
         (id, scope_type, scope_id, memory_type, content, tags, importance, source_session_id, source_event_ids, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.scopeType,
        input.scopeId,
        input.memoryType,
        input.content,
        input.tags ? JSON.stringify(input.tags) : null,
        input.importance ?? 50,
        input.sourceSessionId || null,
        input.sourceEventIds ? JSON.stringify(input.sourceEventIds) : null,
        ts
      )
    return this.get(id)!
  }

  get(id: string): AgentMemory | null {
    const row = this.db.prepare('SELECT * FROM agent_memories WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined
    return row ? rowToAgentMemory(row) : null
  }

  /** Memories of one scope, best first (see rank). */
  recall(query: MemoryRecallQuery): AgentMemory[] {
    return this.rank(query).map((r) => r.memory)
  }

  /**
   * One scope's memories ranked best first, with the score that ranked them so
   * a caller merging several scopes can keep the order (TASK-3255).
   *
   * score = relevance × importance / 100 × 2^(−ageDays / halfLife)
   *
   * relevance is −bm25() over agent_memories_fts when `query` has a word, else 1.
   * With a query, every row sharing a term with it ranks above every row that
   * shares none (`matched`), and rows that share none keep the no-query order.
   * The tag filter is part of the WHERE clause, so LIMIT counts tagged rows only.
   * recall_count is neither read nor written here: it tracked age, not use.
   */
  rank(query: MemoryRecallQuery): RankedMemory[] {
    const conditions: string[] = ['m.scope_type = ?', 'm.scope_id = ?']
    const whereParams: (string | number)[] = [query.scopeType, query.scopeId]

    if (query.memoryType) {
      conditions.push('m.memory_type = ?')
      whereParams.push(query.memoryType)
    }
    if (query.tags && query.tags.length > 0) {
      // CASE keeps json_each away from a corrupted tags value, which it would throw on.
      conditions.push(
        `CASE WHEN json_valid(m.tags) THEN EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value IN (${query.tags.map(() => '?').join(', ')})) ELSE 0 END`
      )
      whereParams.push(...query.tags)
    }

    const match = query.query ? ftsQuery(query.query) : null
    const rel = match === null ? 'NULL' : 'f.rel'
    const join =
      match === null
        ? ''
        : `LEFT JOIN (SELECT id, -bm25(agent_memories_fts) AS rel
                      FROM agent_memories_fts WHERE agent_memories_fts MATCH ?) f ON f.id = m.id`
    const joinParams = match === null ? [] : [match]

    let sql = `SELECT m.*, ${rel} IS NOT NULL AS matched,
         COALESCE(${rel}, 1.0) * COALESCE(m.importance, 50) / 100.0
           * pow(2, -max(julianday(?) - julianday(m.created_at), 0) / ?) AS score
       FROM agent_memories m
       ${join}
       WHERE ${conditions.join(' AND ')}
       ORDER BY matched DESC, score DESC, m.created_at DESC, m.id`
    const params: (string | number)[] = [
      query.now ?? now(),
      query.halfLifeDays ?? MEMORY_HALF_LIFE_DAYS,
      ...joinParams,
      ...whereParams
    ]
    if (query.limit !== undefined) {
      sql += ' LIMIT ?'
      params.push(query.limit)
    }

    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      memory: rowToAgentMemory(row),
      matched: row.matched === 1,
      score: row.score as number
    }))
  }

  promoteMarkPromoted(id: string, adrSlug: string): void {
    const row = this.db
      .prepare('SELECT tags FROM agent_memories WHERE id = ?')
      .get(id) as { tags: string | null } | undefined
    if (!row) return
    const tags = parseTags(row.tags)
    const marker = `promoted:${adrSlug}`
    if (!tags.includes(marker)) {
      tags.push(marker)
      this.db
        .prepare('UPDATE agent_memories SET tags = ? WHERE id = ?')
        .run(JSON.stringify(tags), id)
    }
  }
}
