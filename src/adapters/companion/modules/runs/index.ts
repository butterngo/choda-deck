// TASK-3596 — the Runs screen: autopilot / backlog runs, their deploy checklists,
// live agents and processes, AC review, and the two workspace reads Runs opens
// (a report or checklist file, and the git history). Halted-run reminders are
// this module's start().

import type { CompanionModule, RouteContext } from '../../shared/types'
import { listAttention } from '../../shared/attention'
import { claimed } from '../../shared/route-match'
import { handleRunsRoute } from './runs'
import { handleDeployChecksRoute } from './deploy-checks'
import { handleAgentsRoute } from './agents'
import { createProcessesRoute } from './processes'
import { handleAcReviewRoute } from './ac-review'
import { handleWorkspaceDocsRoute } from './workspace-docs'
import { handleWorkspaceCommitsRoute } from './workspace-commits'
import { startMonitorAlerts } from './monitor-start'

const SMALL_BODY = 64 * 1024

// TASK-2856 — GET /processes; one instance so its 10 s snapshot cache is shared.
const processesRoute = createProcessesRoute()

const gated = (ctx: RouteContext): { svc: RouteContext['svc']; bridgeToken: string } => ({
  svc: ctx.svc,
  bridgeToken: ctx.deps.services.bridgeToken
})

// TASK-2605 — deploy checklist ticks, per environment.
const deployChecks = (ctx: RouteContext): Promise<void> =>
  claimed(ctx, handleDeployChecksRoute(ctx.req, ctx.res, gated(ctx)))

// TASK-1779 — a workspace's git history (list and one commit).
const commits = (ctx: RouteContext): Promise<void> =>
  claimed(ctx, handleWorkspaceCommitsRoute(ctx.req, ctx.res, gated(ctx)))

export const runsModule: CompanionModule = {
  id: 'runs',
  routes: [
    {
      // TASK-2531 — one record per /choda-autopilot or /choda-burn-backlog run.
      id: 'runs.list',
      method: 'GET',
      pattern: '/runs',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleRunsRoute(ctx.req, ctx.res, {
            ...gated(ctx),
            // TASK-2857 — marks a run whose Claude Code session waits on Butter.
            attention: () =>
              listAttention({ dataDir: ctx.deps.services.dataDir, workspaces: ctx.deps.workspaces })
          })
        )
    },
    {
      id: 'runs.deployChecks',
      method: 'GET',
      pattern: '/runs/:goal/deploy-checks',
      access: 'read',
      handler: deployChecks
    },
    {
      id: 'runs.deployCheckSet',
      method: 'POST',
      pattern: '/runs/:goal/deploy-checks',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: deployChecks
    },
    {
      // TASK-2855 — live Claude Code sessions (registry + attention + transcript tail).
      id: 'runs.agents',
      method: 'GET',
      pattern: '/agents',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleAgentsRoute(ctx.req, ctx.res, {
            dataDir: ctx.deps.services.dataDir,
            workspaces: ctx.deps.workspaces
          })
        )
    },
    {
      // TASK-2856 — a workspace's processes, ports and declared .NET ports.
      id: 'runs.processes',
      method: 'GET',
      pattern: '/processes',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          processesRoute(
            ctx.req,
            ctx.res,
            async (id) => (await ctx.deps.workspaces()).find((w) => w.id === id) ?? null
          )
        )
    },
    {
      // TASK-1860 — grade a task's acceptance criteria; reached only on request.
      id: 'runs.acReview',
      method: 'POST',
      pattern: '/tasks/ac-review',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: async (ctx) =>
        claimed(
          ctx,
          handleAcReviewRoute(ctx.req, ctx.res, {
            ...gated(ctx),
            dataDir: ctx.deps.services.dataDir,
            fetchImpl: ctx.deps.services.fetchImpl as typeof fetch | undefined
          })
        )
    },
    {
      // TASK-1749 — one file from a workspace's tree (reports, deploy checklist).
      id: 'runs.workspaceDoc',
      method: 'GET',
      pattern: '/workspace-docs/:workspaceId/:path*',
      access: 'read',
      handler: async (ctx) => claimed(ctx, handleWorkspaceDocsRoute(ctx.req, ctx.res, gated(ctx)))
    },
    {
      id: 'runs.commits',
      method: 'GET',
      pattern: '/workspaces/:workspaceId/commits',
      access: 'read',
      handler: commits
    },
    {
      id: 'runs.commit',
      method: 'GET',
      pattern: '/workspaces/:workspaceId/commits/:sha*',
      access: 'read',
      handler: commits
    }
  ],
  start: startMonitorAlerts
}
