import * as fs from 'node:fs'
import type { InstrumentedServer } from '../instrumented-server'
import { z } from 'zod'
import { textResponse } from './types'
import type { ProjectOperations } from '../../../core/domain/interfaces/project-repository.interface'
import type { WorkspaceOperations } from '../../../core/domain/interfaces/workspace-repository.interface'

export type WorkspaceToolsDeps = ProjectOperations & WorkspaceOperations

export const register = (server: InstrumentedServer, svc: WorkspaceToolsDeps): void => {
  server.registerTool(
    'workspace_list',
    {
      description:
        'List workspaces for a project. Defaults to active only — pass includeArchived to show all.',
      inputSchema: {
        projectId: z.string().describe('Project ID'),
        includeArchived: z
          .boolean()
          .optional()
          .describe('Include archived workspaces (default false)')
      }
    },
    async ({ projectId, includeArchived }) => {
      const project = await svc.getProject(projectId)
      if (!project) return textResponse(`Project ${projectId} not found`)
      return textResponse(await svc.findWorkspaces(projectId, includeArchived ?? false))
    }
  )

  server.registerTool(
    'workspace_add',
    {
      description:
        'Add a workspace to a project. A workspace = a terminal/cwd (e.g. BE, FE, worktree). Rejects duplicate id. Warns when cwd does not exist on disk.',
      inputSchema: {
        projectId: z.string().describe('Parent project ID'),
        id: z.string().describe('Workspace ID (e.g. work-project-a-engine)'),
        label: z.string().describe('Short label (e.g. BE, FE, Main)'),
        cwd: z.string().describe('Working directory path')
      }
    },
    async ({ projectId, id, label, cwd }) => {
      const project = await svc.getProject(projectId)
      if (!project) return textResponse(`Project ${projectId} not found`)
      const existing = await svc.getWorkspace(id)
      if (existing) {
        return textResponse(
          `Workspace ${id} already exists (project ${existing.projectId}) — use workspace_update to change its cwd/label, or pick a different id`
        )
      }
      const ws = await svc.addWorkspace(projectId, id, label, cwd)
      const cwdExists = fs.existsSync(cwd)
      return textResponse({ workspace: ws, warning: cwdExists ? null : `cwd ${cwd} not found on disk` })
    }
  )

  server.registerTool(
    'workspace_update',
    {
      description:
        'Change a workspace\'s cwd and/or label in place — e.g. after the repo folder was moved. Keeps the id, so sessions, knowledge and tasks stay linked. Warns when the new cwd does not exist on disk.',
      inputSchema: {
        projectId: z.string().describe('Parent project ID'),
        workspaceId: z.string().describe('Workspace ID to update'),
        cwd: z.string().min(1).optional().describe('New working directory path'),
        label: z.string().min(1).optional().describe('New short label')
      }
    },
    async ({ projectId, workspaceId, cwd, label }) => {
      if (cwd === undefined && label === undefined) {
        return textResponse({ ok: false, error: 'Pass cwd and/or label' })
      }
      const ws = await svc.getWorkspace(workspaceId)
      if (!ws) return textResponse({ ok: false, error: `Workspace ${workspaceId} not found` })
      if (ws.projectId !== projectId) {
        return textResponse({
          ok: false,
          error: `Workspace ${workspaceId} belongs to project ${ws.projectId}, not ${projectId}`
        })
      }
      const updated = await svc.updateWorkspace(workspaceId, { cwd, label })
      const cwdExists = cwd === undefined || fs.existsSync(cwd)
      return textResponse({
        workspace: updated,
        warning: cwdExists ? null : `cwd ${cwd} not found on disk`
      })
    }
  )

  server.registerTool(
    'workspace_archive',
    {
      description:
        'Soft-delete a workspace: hides it from default listings while preserving session/conversation history. Idempotent — re-archiving a workspace returns its existing archivedAt.',
      inputSchema: {
        projectId: z.string().describe('Parent project ID'),
        workspaceId: z.string().describe('Workspace ID to archive')
      }
    },
    async ({ projectId, workspaceId }) => {
      const result = await archiveOrError(svc, projectId, workspaceId)
      return textResponse(result)
    }
  )

}

async function archiveOrError(
  svc: WorkspaceToolsDeps,
  projectId: string,
  workspaceId: string
): Promise<{ ok: true; archivedAt: string } | { ok: false; error: string }> {
  const ws = await svc.getWorkspace(workspaceId)
  if (!ws) return { ok: false, error: `Workspace ${workspaceId} not found` }
  if (ws.projectId !== projectId) {
    return {
      ok: false,
      error: `Workspace ${workspaceId} belongs to project ${ws.projectId}, not ${projectId}`
    }
  }
  const archived = await svc.archiveWorkspace(workspaceId)
  if (!archived || !archived.archivedAt) {
    return { ok: false, error: `Failed to archive workspace ${workspaceId}` }
  }
  return { ok: true, archivedAt: archived.archivedAt }
}
