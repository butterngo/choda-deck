// TASK-3255 — sweeps the half-life h of the age decay 2^(−ageDays / h) used by
// memory recall, replaying past session starts against a COPY of a real
// choda-deck database. Never opens the source database for writing.
//
// Replay: for every past session bound to a task, rank the project-scope
// memories that existed when it started (created_at < started_at) against the
// task's title + body, exactly as session_start does. A memory is relevant to
// that session when it was written by a session on the same task, its parent,
// one of its children or a sibling under the same parent. Reported per h:
// MRR (first relevant hit) and recall@10 (share of relevant memories in the
// top 10 session_start returns), averaged over sessions with ≥ 1 relevant
// memory.
//
// Run:
//   npx esbuild scripts/memory-half-life-sweep.ts --bundle --platform=node \
//     --external:better-sqlite3 --outfile=<tmp>/sweep.cjs
//   node <tmp>/sweep.cjs <path-to-choda-deck.db> <tmp-dir>

import * as fs from 'fs'
import * as path from 'path'
import Database from 'better-sqlite3'
import { initSchema } from '../src/core/domain/repositories/schema'
import { AgentMemoryRepository } from '../src/core/domain/repositories/agent-memory-repository'

const CANDIDATES = [1, 2, 3, 5, 7, 14, 30, 60, 90, 180, 365, 1e9]
const TOP_K = 10

interface Replay {
  projectId: string
  startedAt: string
  query: string
  relevant: Set<string>
}

function main(): void {
  const [source, tmpDir] = process.argv.slice(2)
  if (!source || !tmpDir) throw new Error('usage: sweep <db> <tmp-dir>')
  const copy = path.join(tmpDir, 'memory-sweep.db')
  if (fs.existsSync(copy)) fs.unlinkSync(copy)
  // VACUUM INTO takes a consistent snapshot, WAL included, from a read-only handle.
  const src = new Database(source, { readonly: true, fileMustExist: true })
  src.prepare('VACUUM INTO ?').run(copy)
  src.close()
  const db = new Database(copy)
  initSchema(db)
  const repo = new AgentMemoryRepository(db)

  const tasks = db.prepare('SELECT id, parent_task_id, title, body FROM tasks').all() as Array<{
    id: string
    parent_task_id: string | null
    title: string
    body: string | null
  }>
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const related = (a: string, b: string): boolean => {
    if (a === b) return true
    const ta = byId.get(a)
    const tb = byId.get(b)
    if (!ta || !tb) return false
    return (
      ta.parent_task_id === b ||
      tb.parent_task_id === a ||
      (ta.parent_task_id !== null && ta.parent_task_id === tb.parent_task_id)
    )
  }

  const memories = db
    .prepare(
      `SELECT m.id, m.scope_id, m.created_at, s.task_id
       FROM agent_memories m JOIN sessions s ON s.id = m.source_session_id
       WHERE m.scope_type = 'project' AND s.task_id IS NOT NULL`
    )
    .all() as Array<{ id: string; scope_id: string; created_at: string; task_id: string }>

  const sessions = db
    .prepare(
      `SELECT project_id, task_id, started_at FROM sessions
       WHERE task_id IS NOT NULL ORDER BY started_at`
    )
    .all() as Array<{ project_id: string; task_id: string; started_at: string }>

  const replays: Replay[] = []
  for (const s of sessions) {
    const task = byId.get(s.task_id)
    if (!task) continue
    const relevant = new Set(
      memories
        .filter(
          (m) =>
            m.scope_id === s.project_id &&
            m.created_at < s.started_at &&
            related(m.task_id, s.task_id)
        )
        .map((m) => m.id)
    )
    if (relevant.size === 0) continue
    replays.push({
      projectId: s.project_id,
      startedAt: s.started_at,
      query: `${task.title}\n${task.body ?? ''}`,
      relevant
    })
  }

  console.log(`sessions replayed: ${replays.length} (of ${sessions.length} bound to a task)`)
  console.log('h(days)      MRR   recall@10')
  const evaluate = (label: string, opts: { query: boolean; h: number }): void => {
    let mrr = 0
    let rec = 0
    for (const r of replays) {
      const ranked = repo
        .rank({
          scopeType: 'project',
          scopeId: r.projectId,
          query: opts.query ? r.query : undefined,
          now: r.startedAt,
          halfLifeDays: opts.h
        })
        .filter((x) => x.memory.createdAt < r.startedAt)
        .map((x) => x.memory.id)
      const first = ranked.findIndex((id) => r.relevant.has(id))
      mrr += first === -1 ? 0 : 1 / (first + 1)
      rec += ranked.slice(0, TOP_K).filter((id) => r.relevant.has(id)).length / r.relevant.size
    }
    const n = replays.length
    console.log(`${label.padEnd(10)} ${(mrr / n).toFixed(3)}   ${(rec / n).toFixed(3)}`)
  }
  for (const h of CANDIDATES) evaluate(h >= 1e9 ? 'no decay' : String(h), { query: true, h })
  // Ablation: the same replays without the BM25 leg, to show what relevance adds.
  console.log('without query (importance × decay only):')
  for (const h of [3, 7, 1e9]) evaluate(h >= 1e9 ? 'no decay' : String(h), { query: false, h })
  db.close()
}

main()
