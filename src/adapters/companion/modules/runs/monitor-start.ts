// TASK-2859 / TASK-3596 — runs.start(): a run waiting on Butter for 20 min files
// one [monitor:] notice. Rule-based, no model call; a failed pass is retried by
// the next tick. Started after listen, stopped on close.

import type { ModuleDeps } from '../../shared/types'
import { listAttention } from '../../shared/attention'
import { buildRuns } from './runs'
import { CHECK_INTERVAL_MS, createMonitorAlerts, type WaitingRun } from './monitor-alerts'

/** The runs whose Claude Code session waits on Butter, with that session's workspace. */
async function waitingRuns(deps: ModuleDeps): Promise<WaitingRun[]> {
  const attention = await listAttention({
    dataDir: deps.services.dataDir,
    workspaces: deps.workspaces
  })
  const { runs } = await buildRuns(deps.services.svc, attention)
  return runs.flatMap((r) =>
    r.waiting
      ? [
          {
            goalId: r.goal.id,
            projectId: r.goal.projectId,
            workspaceId:
              attention.find((a) => a.sessionId === r.waiting?.sessionId)?.workspaceId ?? null,
            sessionId: r.waiting.sessionId,
            since: r.waiting.since
          }
        ]
      : []
  )
}

export function startMonitorAlerts(deps: ModuleDeps): () => void {
  const svc = deps.services.svc
  const monitor = createMonitorAlerts({
    waitingRuns: () => waitingRuns(deps),
    rawInboxContents: async () => (await svc.findInbox({ status: 'raw' })).map((i) => i.content),
    addInbox: async (item) => {
      await svc.createInbox(item)
    }
  })
  const timer = setInterval(() => {
    monitor.check().catch(() => undefined)
  }, CHECK_INTERVAL_MS)
  timer.unref()
  return () => clearInterval(timer)
}
