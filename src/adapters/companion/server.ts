// TASK-1158 / TASK-3596 — the companion's local HTTP surface: a plain Node http
// server (no MCP SDK, registers no tools) bound to 127.0.0.1 ONLY, routing over
// the module registry. The router owns loopback, the bridge token on `write`
// routes and each route's body cap; modules own what a route does.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'http'
import type { CompanionServices } from './shared/service-factory'
import type { CompanionModule, ModuleDeps, RouteDef } from './shared/types'
import {
  BRIDGE_TOKEN_HEADER,
  BodyTooLargeError,
  DEFAULT_MAX_BODY,
  HttpError,
  isLoopback,
  readCappedBody,
  replayRequest,
  sendJson,
  tokenMatches
} from './shared/http'
import { matchRoute, sendRouteNotFound } from './shared/route-match'
import { listAllWorkspaces } from './shared/workspaces'
import { COMPANION_MODULES, routesOf } from './registry'

// Hard-coded loopback bind — never read from env. The adapter must not be
// exposable on a public interface.
export const COMPANION_BIND = '127.0.0.1'

export interface CompanionServerHandle {
  address: { port: number; bind: string }
  close: () => Promise<void>
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  routes: RouteDef[],
  deps: ModuleDeps
): Promise<void> {
  if (!isLoopback(req.socket.remoteAddress)) {
    return sendJson(res, 403, { error: 'loopback only' })
  }
  const rawUrl = req.url ?? '/'
  const q = rawUrl.indexOf('?')
  const path = q === -1 ? rawUrl : rawUrl.slice(0, q)
  const method = req.method ?? 'GET'
  const found = matchRoute(routes, method, path)
  if (found.kind === 'none') return sendRouteNotFound(res, path)
  if (found.kind === 'method-not-allowed') {
    return sendJson(res, 405, { error: 'method not allowed' })
  }
  const { route, params } = found
  if (
    route.access === 'write' &&
    !tokenMatches(req.headers[BRIDGE_TOKEN_HEADER], deps.services.bridgeToken)
  ) {
    return sendJson(res, 401, { error: `invalid or missing ${BRIDGE_TOKEN_HEADER}` })
  }
  let body: Buffer | null = null
  if (method !== 'GET') {
    const cap = route.maxBody ?? DEFAULT_MAX_BODY
    try {
      body = await readCappedBody(req, cap)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return sendJson(res, 413, { error: `body exceeds ${cap} bytes` })
      }
      throw err
    }
  }
  await route.handler({
    req: body === null ? req : replayRequest(req, body),
    res,
    path,
    params,
    query: new URLSearchParams(q === -1 ? '' : rawUrl.slice(q + 1)),
    body,
    // One writable service today; read routes take it for reads only.
    svc: deps.services.svc,
    deps
  })
}

function answerError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.end()
    return
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: err.code, message: err.message })
    return
  }
  sendJson(res, 500, { error: 'internal error' })
}

export function startCompanionServer(
  services: CompanionServices,
  port: number,
  modules: readonly CompanionModule[] = COMPANION_MODULES
): Promise<CompanionServerHandle> {
  const routes = routesOf(modules)
  const deps: ModuleDeps = {
    services,
    workspaces: () => listAllWorkspaces(services.svc),
    routes
  }
  const server: Server = createServer((req, res) => {
    dispatch(req, res, routes, deps).catch((err: unknown) => answerError(res, err))
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, COMPANION_BIND, () => {
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr ? addr.port : port
      // Background work (runs: halted-run reminders) starts once we are serving.
      const stops = modules.flatMap((m) => (m.start ? [m.start(deps)] : []))
      resolve({
        address: { port: boundPort, bind: COMPANION_BIND },
        close: async () => {
          for (const stop of stops) stop()
          await new Promise<void>((done) => {
            server.close(() => done())
          })
        }
      })
    })
  })
}
