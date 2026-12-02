// TASK-3596 — liveness, the sync dot and the generic list reads every screen's
// pickers use (projects, workspaces, inbox, conversations). Read-only, ungated.

import type { BackendTaskService } from '../../../../core/domain/backend-task-service.interface'
import type { CompanionModule } from '../../shared/types'
import { sendJson } from '../../shared/http'
import { computeHealth } from './sync-health'

// findConversations is project-scoped; the companion shows them across projects,
// so fan out over the project list and flatten.
async function listAllConversations(svc: BackendTaskService): Promise<unknown[]> {
  const projects = await svc.listProjects()
  const all: unknown[] = []
  for (const p of projects) {
    all.push(...(await svc.findConversations(p.id)))
  }
  return all
}

export const statusModule: CompanionModule = {
  id: 'status',
  routes: [
    {
      id: 'status.healthz',
      method: 'GET',
      pattern: '/healthz',
      access: 'read',
      // TASK-3201 — the manifest the web checks a route against before calling it,
      // plus which bundle and process answered (a stale adapter is otherwise invisible).
      handler: async ({ res, deps }) =>
        sendJson(res, 200, {
          ok: true,
          routes: deps.routes.map((r) => r.id),
          bundle: process.argv[1] ?? null,
          pid: process.pid
        })
    },
    {
      id: 'status.syncHealth',
      method: 'GET',
      pattern: '/sync/health',
      access: 'read',
      handler: async ({ res, deps }) =>
        sendJson(
          res,
          200,
          computeHealth(deps.services.db, {
            intervalMs: deps.services.intervalMs,
            nowMs: Date.now()
          })
        )
    },
    {
      id: 'status.projects',
      method: 'GET',
      pattern: '/projects',
      access: 'read',
      handler: async ({ res, svc }) => sendJson(res, 200, { projects: await svc.listProjects() })
    },
    {
      id: 'status.workspaces',
      method: 'GET',
      pattern: '/workspaces',
      access: 'read',
      handler: async ({ res, deps }) => sendJson(res, 200, { workspaces: await deps.workspaces() })
    },
    {
      id: 'status.inbox',
      method: 'GET',
      pattern: '/inbox',
      access: 'read',
      handler: async ({ res, svc }) => sendJson(res, 200, { inbox: await svc.findInbox({}) })
    },
    {
      id: 'status.conversations',
      method: 'GET',
      pattern: '/conversations',
      access: 'read',
      handler: async ({ res, svc }) =>
        sendJson(res, 200, { conversations: await listAllConversations(svc) })
    }
  ]
}
