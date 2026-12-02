import type { BackendTaskService } from '../../../core/domain/backend-task-service.interface'
import type { WorkspaceRow } from '../../../core/domain/repositories/workspace-repository'

// findWorkspaces is project-scoped; the companion needs a flat list for a
// workspace picker, so fan out over the project list and flatten. Archived
// workspaces excluded by default (findWorkspaces' own default) so they don't
// clutter the picker.
export async function listAllWorkspaces(svc: BackendTaskService): Promise<WorkspaceRow[]> {
  const projects = await svc.listProjects()
  const all: WorkspaceRow[] = []
  for (const p of projects) {
    all.push(...(await svc.findWorkspaces(p.id)))
  }
  return all
}
