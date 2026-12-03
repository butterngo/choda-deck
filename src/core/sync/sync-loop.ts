// ADR-030 Phase 5+6 (TASK-1066 / 979d) — the laptop's bidirectional sync loop.
// One cycle = drain the pending_ops queue to the remote (979c), then pull remote
// deltas back into local SQLite (979b read path, TASK-978). Runs once on startup
// then on a fixed interval; the connectivity gate inside the drain makes an
// offline cycle a cheap no-op.
//
// Conflicts dropped by the drain are surfaced as raw inbox_items written DIRECTLY
// to the DB here — not through the wrapped service, which would try to push the
// inbox row back to the remote and recurse.

import type Database from 'better-sqlite3'
import { now } from '../domain/repositories/shared'
import { HttpWriteClient, isRemoteReachable } from './http-write-client'
import { HttpPullSource } from './http-pull-source'
import { drainPendingOps, type ConflictRecord } from './sync-drain'
import type { ApplySink } from './sync-apply'
import { pull, type PullSource } from './sync-pull'
import { appendSyncEvent, sumPullCounts } from './sync-events'
import { writeLoopHeartbeat, type LoopJwtState } from './sync-loop-status'

export interface SyncLoopOptions {
  db: Database.Database
  remoteUrl: string
  // Static bearer (MCP_HTTP_TOKEN). Mutually exclusive with getToken.
  token?: string
  // Per-request token provider (Keycloak refresh flow, TASK-1108). Wins over
  // token — lets the loop outlive the ~300s access-token TTL against an OAuth
  // remote. Both HTTP clients call it per request.
  getToken?: () => Promise<string>
  origin?: string
  intervalMs?: number
  fetchImpl?: typeof fetch
}

export interface SyncLoopHandle {
  runOnce: () => Promise<void>
  stop: () => void
}

export function startSyncLoop(opts: SyncLoopOptions): SyncLoopHandle {
  const origin = opts.origin ?? 'laptop'
  const fetchImpl = opts.fetchImpl ?? fetch
  const auth = { getToken: opts.getToken, token: opts.token }
  const client = new HttpWriteClient({ remoteUrl: opts.remoteUrl, ...auth, fetchImpl })
  const pullSource = new HttpPullSource({ remoteUrl: opts.remoteUrl, ...auth, fetchImpl })
  // jwtState surfaced to the companion adapter's /sync/health: a refresh provider
  // outlives token expiry, a static bearer dies at ~300s, none = unauthenticated.
  const jwtState: LoopJwtState = opts.getToken ? 'refresh' : opts.token ? 'static' : 'none'

  const runOnce = (): Promise<void> =>
    runSyncCycle({
      db: opts.db,
      client,
      pullSource,
      origin,
      isReachable: () => isRemoteReachable(opts.remoteUrl, fetchImpl),
      jwtState
    })

  let timer: ReturnType<typeof setInterval> | null = null
  // Kick off an immediate cycle, then schedule. Errors are swallowed — the loop
  // must survive a bad cycle.
  void runOnce().catch(() => undefined)
  timer = setInterval(() => {
    void runOnce().catch(() => undefined)
  }, opts.intervalMs ?? 30000)
  // Don't keep the process alive solely for the sync timer.
  if (typeof timer.unref === 'function') timer.unref()

  return {
    runOnce,
    stop: () => {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}

export interface SyncCycleDeps {
  db: Database.Database
  client: ApplySink
  pullSource: PullSource
  origin: string
  // Connectivity gate, forwarded to the drain.
  isReachable: () => Promise<boolean>
  jwtState: LoopJwtState
  // Wall-clock (epoch ms) for sync_events.at — injectable for deterministic tests.
  nowMs?: () => number
  // ISO wall-clock for the heartbeat — injectable for tests.
  nowIso?: () => string
}

// One sync cycle: drain the queue, pull deltas, stamp the heartbeat, and record a
// durable sync_events row for each piece of real data movement (TASK-1214):
// - one `drain` event when ops were accepted by the remote (pushed count),
// - one `conflict` event per dropped op (alongside the existing sync_conflicts row
//   + raw inbox surface — no double-loss, no silent drop),
// - one `pull` event when the pull upserted/tombstoned anything.
// A pure no-op cycle (nothing drained, nothing pulled) appends NO sync_events row:
// the loop heartbeat already records that a cycle ran, and the activity feed is
// reserved for actual data movement — keeping it appended-on-change bounds growth.
export async function runSyncCycle(deps: SyncCycleDeps): Promise<void> {
  const nowMs = deps.nowMs ?? Date.now
  const nowIso = deps.nowIso ?? now

  const drain = await drainPendingOps(deps.db, deps.client, {
    origin: deps.origin,
    isReachable: deps.isReachable,
    onConflict: (c) => {
      surfaceConflict(deps.db, c, nowIso())
      appendSyncEvent(deps.db, {
        at: nowMs(),
        kind: 'conflict',
        conflicts: 1,
        note: `${c.op} ${c.tableName} ${c.rowId} dropped by LWW (lamport ${c.lamport} ≤ canonical ${c.canonicalLamport})`
      })
    }
  })
  if (drain.drained > 0) {
    appendSyncEvent(deps.db, { at: nowMs(), kind: 'drain', pushed: drain.drained })
  }

  // Only pull when the drain confirmed the remote is reachable — avoids a
  // guaranteed-failing GET right after an offline drain cycle.
  let pulled = false
  if (drain.reachable) {
    try {
      const result = await pull(deps.db, deps.pullSource)
      pulled = true
      const upserted = sumPullCounts(result.counts, 'upserted')
      const tombstoned = sumPullCounts(result.counts, 'tombstoned')
      if (upserted > 0 || tombstoned > 0) {
        appendSyncEvent(deps.db, { at: nowMs(), kind: 'pull', upserted, tombstoned })
      }
    } catch {
      // Transient pull failure — next cycle retries from the same cursor.
    }
  }

  // TASK-1158 — stamp the cross-process heartbeat so the companion adapter can
  // report loop liveness + pull age from the shared DB.
  writeLoopHeartbeat(deps.db, { at: nowIso(), pulled, reachable: drain.reachable, jwtState: deps.jwtState })
}

/**
 * Write a raw inbox item recording a dropped op, directly (not via the wrapped service).
 * Mints an INBOX-NNN id from the shared counter, matching the inbox repo.
 *
 * Returns whether an item was actually written (inserted, or an open notice counted
 * up). The durable record in `sync_conflicts` and the activity-feed event are written
 * by the caller either way — this gate is about what is worth putting in FRONT OF A
 * HUMAN, not about what is recorded.
 *
 * TASK-1508: this path produced 931 raw rows (95% of the inbox) before a bulk archive on
 * 2026-07-30, and nobody has ever acted on one as a real task.
 *
 * TASK-3635: conflicts that differ only in the row id are one notice. The lab found 1,129
 * conflict items collapse to 19 templates once ids are masked, so a notice is keyed by
 * (op, table) and carries `count` + `last_seen_at` instead of one row per row id.
 */
function surfaceConflict(db: Database.Database, c: ConflictRecord, seenAt: string): boolean {
  // AC-1 — at lamport EQUALITY the local write was a no-op against an identical remote
  // copy: nothing was lost, so "your local change was not applied. Review and re-apply if
  // needed." is alarming and false. Every one of the 53 rows still in the inbox on
  // 2026-08-05 was this case; not one showed a strict `<` with divergent content.
  if (c.lamport === c.canonicalLamport) return false

  const content = conflictContent(c)

  // AC-2 — one item per conflict, not one per attempt. The drain retries the same op
  // across cycles, which produced byte-identical rows 0.08s apart (INBOX-1632/1633/1634
  // for TASK-1500). A byte-identical retry is the same conflict, so it does not count up
  // the aggregated notice either.
  const duplicate = db
    .prepare(`SELECT 1 FROM inbox_items WHERE status = 'raw' AND content = ? LIMIT 1`)
    .get(content)
  if (duplicate) return false

  // TASK-3635 — an open notice for the same (op, table) absorbs this conflict. Checked
  // before the cap: counting up an existing notice adds no row, so the cap does not apply.
  // `substr` rather than LIKE: table names contain `_`, a LIKE wildcard.
  const key = conflictKeyPrefix(c)
  const open = db
    .prepare(
      `SELECT id FROM inbox_items
       WHERE status = 'raw' AND substr(content, 1, length(?)) = ?
       ORDER BY created_at, rowid LIMIT 1`
    )
    .get(key, key) as { id: string } | undefined
  if (open) {
    db.prepare(
      `UPDATE inbox_items
       SET count = COALESCE(count, 1) + 1, last_seen_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(seenAt, seenAt, open.id)
    return true
  }

  // AC-4 — a storm must not be able to re-bury the inbox. Past the cap we stop writing
  // entirely; `sync_conflicts` and the activity feed keep every record, so this bounds
  // what a HUMAN is asked to read, not what the system knows. 931 rows (95% of the
  // inbox) is what the unbounded version produced.
  if (rawConflictCount(db) >= MAX_RAW_CONFLICT_ITEMS) return false

  const row = db
    .prepare(
      `INSERT INTO global_counters (entity_type, last_number) VALUES ('inbox', 1)
       ON CONFLICT(entity_type) DO UPDATE SET last_number = last_number + 1
       RETURNING last_number`
    )
    .get() as { last_number: number }
  const id = `INBOX-${String(row.last_number).padStart(3, '0')}`
  db.prepare(
    `INSERT INTO inbox_items (id, project_id, content, status, count, last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, 'raw', 1, ?, ?, ?)`
  ).run(id, projectIdFor(db, c.tableName, c.rowId), content, seenAt, seenAt, seenAt)
  return true
}

// AC-4's ceiling on raw conflict items awaiting triage.
const MAX_RAW_CONFLICT_ITEMS = 20

function rawConflictCount(db: Database.Database): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM inbox_items WHERE status = 'raw' AND content LIKE ?`)
    .get(`${CONFLICT_PREFIX}%`) as { n: number }
  return row.n
}

/**
 * Tables reached by sync that carry a `project_id` directly. Kept as an explicit list
 * rather than interpolating `c.tableName`: the value arrives from a remote verdict, and
 * concatenating it into SQL would put a remote-controlled identifier in a query.
 *
 * `conversation_messages` and `conversation_actions` are absent because they have no
 * `project_id` column — they hang off `conversation_id`. Resolving those through a join
 * is possible but unproven, and guessing wrong here would attach a conflict to the wrong
 * project, which is worse than leaving it unscoped.
 */
const PROJECT_SCOPED_TABLES = new Set(['tasks', 'inbox_items', 'conversations', 'workspaces'])

/**
 * AC-3 — carry the affected entity's project so the item is visible to project-scoped
 * inbox views. Every one of the 931 rows had `project_id IS NULL`, which is why they hid:
 * a `inbox_list({ projectId })` call cannot return them, and the 2026-08-05 re-measurement
 * initially missed all 53 survivors for exactly that reason.
 *
 * Returns null when the table is not project-scoped or the row has since vanished —
 * unscoped is the honest answer there, not a guess.
 */
function projectIdFor(db: Database.Database, tableName: string, rowId: string): string | null {
  if (!PROJECT_SCOPED_TABLES.has(tableName)) return null
  try {
    const row = db.prepare(`SELECT project_id FROM ${tableName} WHERE id = ?`).get(rowId) as
      | { project_id: string | null }
      | undefined
    return row?.project_id ?? null
  } catch {
    // A missing table on an older schema must not break the sync cycle.
    return null
  }
}

const CONFLICT_PREFIX = '[sync conflict]'

/**
 * The aggregation key as it appears at the start of the stored text: op and table, but
 * not the row id — the id is the one part that varies between conflicts of one kind.
 * The trailing space keeps `tasks` from matching a `tasks_x` table.
 */
function conflictKeyPrefix(c: ConflictRecord): string {
  return `${CONFLICT_PREFIX} ${c.op} on ${c.tableName} `
}

/** The human-facing text. Split out so the dedup check compares the exact stored string. */
function conflictContent(c: ConflictRecord): string {
  return (
    `${conflictKeyPrefix(c)}${c.rowId} dropped by last-writer-wins ` +
    `(local lamport ${c.lamport} < canonical ${c.canonicalLamport}). The remote copy won; ` +
    `your local change was not applied. Review and re-apply if needed.`
  )
}
