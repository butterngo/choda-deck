// TASK-3596 — the Today screen: the daily report and the Claude sessions waiting
// on Butter. Read-only; neither route takes the bridge token.

import type { CompanionModule } from '../../shared/types'
import { handleAttentionRoute } from '../../shared/attention'
import { claimed } from '../../shared/route-match'
import { createScanCache } from '../../../../core/domain/daily/scan-cache'
import { handleDailyReportRoute } from './daily-report'

// TASK-2704 — one git-scan cache for the adapter process, behind GET /daily-report.
const dailyScanCache = createScanCache()

export const todayModule: CompanionModule = {
  id: 'today',
  routes: [
    {
      // TASK-2673 — yesterday, every project's focus, outstanding work, scan coverage.
      id: 'today.dailyReport',
      method: 'GET',
      pattern: '/daily-report',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleDailyReportRoute(ctx.req, ctx.res, { svc: ctx.svc, scanCache: dailyScanCache })
        )
    },
    {
      // TASK-2384 — Claude sessions waiting on Butter (written by the attention hook).
      id: 'today.attention',
      method: 'GET',
      pattern: '/attention',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleAttentionRoute(ctx.req, ctx.res, {
            dataDir: ctx.deps.services.dataDir,
            workspaces: ctx.deps.workspaces
          })
        )
    }
  ]
}
