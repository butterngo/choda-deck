// TASK-3596 — the module contract (system-design §4.2). A module declares its
// routes; the registry lists the modules; the router in server.ts enforces
// loopback, the bridge token on `write` routes and each route's body cap.

import type { IncomingMessage, ServerResponse } from 'http'
import type { BackendTaskService } from '../../../core/domain/backend-task-service.interface'
import type { WorkspaceRow } from '../../../core/domain/repositories/workspace-repository'
import type { CompanionServices } from './service-factory'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type RouteAccess = 'read' | 'write'

export interface ModuleDeps {
  services: CompanionServices
  /** Every non-archived workspace across projects (findWorkspaces is project-scoped). */
  workspaces: () => Promise<WorkspaceRow[]>
  /** The routes this server is serving, as the registry built them (`/healthz` lists their ids). */
  routes: readonly RouteDef[]
}

export interface RouteContext {
  /** For a non-GET route, a replay of the body the router already read under `maxBody`. */
  req: IncomingMessage
  res: ServerResponse
  /** The raw path (no query, no normalisation) the route matched. */
  path: string
  /** `:params` captured from the raw path, still percent-encoded. */
  params: Record<string, string>
  query: URLSearchParams
  /** The request body for a non-GET route; null for GET. */
  body: Buffer | null
  /** The service for this route's access level (a single writable instance today). */
  svc: BackendTaskService
  deps: ModuleDeps
}

export interface RouteDef {
  /** Stable id, `<module>.<name>`, e.g. 'runs.list'. */
  id: string
  method: HttpMethod
  /** Path pattern with `:param` (one segment) or `:param*` (the rest, 1+ segments). */
  pattern: string
  /** 'write' routes require the bridge token before the handler runs. */
  access: RouteAccess
  /** Max request body in bytes for a non-GET route; default DEFAULT_MAX_BODY. */
  maxBody?: number
  handler: (ctx: RouteContext) => Promise<void>
}

export interface CompanionModule {
  id: string
  routes: RouteDef[]
  /** Background work started after listen; the returned function stops it on close. */
  start?: (deps: ModuleDeps) => () => void
}
