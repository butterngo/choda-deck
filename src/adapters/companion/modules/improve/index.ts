// TASK-3596 — the improve loop (TASK-2357): config, scorecards, runs, screenshots
// and proposals. Every route is token-gated inside handleImproveRoute (it writes a
// repo file and starts a run that spends tokens), which dispatches the sub-path.

import type { CompanionModule, HttpMethod, RouteContext, RouteDef } from '../../shared/types'
import { claimed } from '../../shared/route-match'
import { handleImproveRoute } from './improve'

const improve = (ctx: RouteContext): Promise<void> =>
  claimed(
    ctx,
    handleImproveRoute(ctx.req, ctx.res, {
      svc: ctx.svc,
      bridgeToken: ctx.deps.services.bridgeToken,
      artifactsDir: ctx.deps.services.artifactsDir
    })
  )

function route(name: string, method: HttpMethod, pattern: string): RouteDef {
  const access = method === 'GET' ? 'read' : 'write'
  return { id: `improve.${name}`, method, pattern, access, handler: improve }
}

export const improveModule: CompanionModule = {
  id: 'improve',
  routes: [
    route('overview', 'GET', '/improve/:ws'),
    route('config', 'PUT', '/improve/:ws/config'),
    route('run', 'POST', '/improve/:ws/run'),
    route('runDetail', 'GET', '/improve/:ws/runs/:runId'),
    route('screenshot', 'GET', '/improve/:ws/screenshots/:path*'),
    route('approve', 'POST', '/improve/:ws/proposals/:inboxId/approve'),
    route('reject', 'POST', '/improve/:ws/proposals/:inboxId/reject')
  ]
}
