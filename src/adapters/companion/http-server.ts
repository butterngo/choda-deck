// TASK-1158 — the companion's local HTTP surface. A plain Node http server (no
// MCP SDK, no transport, registers no tools) bound to 127.0.0.1 ONLY (AC-4). The
// web app is its single client; the laptop's sync engine owns laptop↔remote, so
// this process never talks to the remote and never holds an OAuth credential.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'http'
import { Buffer } from 'buffer'
import { timingSafeEqual } from 'crypto'
import type { CompanionServices } from './service-factory'
import type { WorkspaceRow } from '../../core/domain/repositories/workspace-repository'
import { computeHealth } from './sync-health'
import { handleTaskDetailRoute } from './task-detail'
import { handleArtifactsRoute } from './artifacts'
import { handleMeetingsRoute } from './meetings'
import { handleImproveRoute } from './improve'
import { handleInboxDecideRoute } from './inbox-decide'
import { handleAttentionRoute, listAttention } from './attention'
import { handleAgentsRoute } from './agents'
import { createProcessesRoute } from './processes'
import { buildRuns, handleRunsRoute } from './runs'
import { CHECK_INTERVAL_MS, createMonitorAlerts, type WaitingRun } from './monitor-alerts'
import { handleDeployChecksRoute } from './deploy-checks'
import { handleSecretsCopyRoute } from './secrets-copy'
import { handleTaskTranslateRoute } from './task-translate'
import { handleConversationDecideRoute } from './conversation-decide'
import { handleConversationSignoffRoute } from './conversation-signoff'
import { handleClaudeConfigRoute } from './claude-config'
import { handleAcReviewRoute } from './ac-review'
import { handleWorkspaceDocsRoute } from './workspace-docs'
import { handleWorkspaceCommitsRoute } from './workspace-commits'
import { handleDailyReportRoute } from './daily-report'
import { createScanCache } from '../../core/domain/daily/scan-cache'
import { handleConversationDetailRoute } from './conversation-detail'
import {
  CAPTURE_MAX_IMAGE_BYTES,
  capForKind,
  CaptureBadRequestError,
  CaptureNotFoundError,
  CaptureNotImplementedError,
  validateCapture
} from './capture-contract'

// Hard-coded loopback bind — never read from env. AC-4: the adapter must not be
// exposable on a public interface.
export const COMPANION_BIND = '127.0.0.1'

export interface CompanionServerHandle {
  address: { port: number; bind: string }
  close: () => Promise<void>
}

// TASK-2704 — one git-scan cache for the adapter process, behind GET /daily-report.
const dailyScanCache = createScanCache()

// TASK-2856 — GET /processes; one instance so its 10 s snapshot cache is shared.
const processesRoute = createProcessesRoute()

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(payload)
}

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  services: CompanionServices
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname
  const method = req.method ?? 'GET'

  // TASK-1330 — capture bridge. Token-gated (writes triggered from a web page),
  // contract-validated. Dispatch onto inbox/task/conversation/knowledge is
  // TASK-1331; without a dispatcher a valid capture 501s.
  if (method === 'POST' && path === '/capture') {
    return handleCapture(req, res, services)
  }

  // Task-detail read for the detail panel. GET /tasks/:id.
  if (await handleTaskDetailRoute(req, res, services.svc, services.bridgeToken)) {
    return
  }

  // TASK-2541 — close a thread from the companion. Before the detail route so
  // /conversations/:id/decide never reaches the shared 405 for non-GET.
  if (
    await handleConversationDecideRoute(req, res, { bridgeToken: services.bridgeToken, svc: services.svc })
  ) {
    return
  }
  // TASK-2549 — sign off as one named participant, so a thread can close.
  if (
    await handleConversationSignoffRoute(req, res, { bridgeToken: services.bridgeToken, svc: services.svc })
  ) {
    return
  }

  // TASK-1568 — conversation detail. Only matches /conversations/:id, so bare
  // /conversations still falls through to the exact-match switch below.
  if (await handleConversationDetailRoute(req, res, services.svc)) {
    return
  }

  // TASK-1566 — capture artifacts (bytes, not JSON). Matched on the RAW url
  // before the exact-match switch below, because `new URL()` would collapse a
  // traversal attempt into a path that never reaches this route. Token-gated:
  // these files carry cookies, auth headers and screenshots.
  if (
    handleArtifactsRoute(req, res, {
      artifactsDir: services.artifactsDir,
      bridgeToken: services.bridgeToken
    })
  ) {
    return
  }

  // TASK-2357 — the improve loop: config, scorecards, runs, proposals. Owns its
  // own PUT/POST methods and gates on the bridge token (it writes a repo file and
  // starts a run that spends tokens), so it sits before the GET-only guard.
  if (
    await handleImproveRoute(req, res, {
      svc: services.svc,
      bridgeToken: services.bridgeToken,
      artifactsDir: services.artifactsDir
    })
  ) {
    return
  }

  // TASK-2380 — pending automated inbox items + convert/archive, for the decide
  // screen. Before the generic GET /inbox below only because it owns POSTs.
  if (
    await handleInboxDecideRoute(req, res, {
      svc: services.svc,
      bridgeToken: services.bridgeToken
    })
  ) {
    return
  }

  // TASK-2531 — one record per /choda-autopilot or /choda-burn-backlog run.
  // TASK-2607 — a deploy checklist secret, for the clipboard only. No log sink:
  // nothing about the request is written anywhere.
  if (await handleSecretsCopyRoute(req, res, { svc: services.svc, bridgeToken: services.bridgeToken })) {
    return
  }
  // TASK-2605 — deploy checklist ticks; before /runs, which matches only the bare path.
  if (await handleDeployChecksRoute(req, res, { svc: services.svc, bridgeToken: services.bridgeToken })) {
    return
  }
  if (
    await handleRunsRoute(req, res, {
      svc: services.svc,
      bridgeToken: services.bridgeToken,
      // TASK-2857 — marks a run whose Claude Code session waits on Butter.
      attention: () =>
        listAttention({ dataDir: services.dataDir, workspaces: () => listAllWorkspaces(services) })
    })
  ) {
    return
  }

  // TASK-2673 — the Today screen: yesterday, every project's focus, outstanding
  // work and scan coverage. Read-only, so no bridge token. The git half is
  // served from dailyScanCache (TASK-2704); the rest is computed live.
  if (await handleDailyReportRoute(req, res, { svc: services.svc, scanCache: dailyScanCache })) {
    return
  }

  // TASK-2384 — Claude sessions waiting on Butter (written by the attention hook).
  if (
    await handleAttentionRoute(req, res, {
      dataDir: services.dataDir,
      workspaces: () => listAllWorkspaces(services)
    })
  ) {
    return
  }

  // TASK-2855 — live Claude Code sessions (registry + attention + transcript tail).
  if (
    await handleAgentsRoute(req, res, {
      dataDir: services.dataDir,
      workspaces: () => listAllWorkspaces(services)
    })
  ) {
    return
  }

  // TASK-2856 — a workspace's processes, ports and declared .NET ports.
  if (
    await processesRoute(
      req,
      res,
      async (id) => (await listAllWorkspaces(services)).find((w) => w.id === id) ?? null
    )
  ) {
    return
  }

  // TASK-1965 — meeting audio: chunked upload + finalize + list. Owns its own
  // POST methods, so it is registered before the GET-only guard below. Reading
  // the audio back is NOT here — that is GET /artifacts/meetings/<id>/<track>.webm
  // through the route above, which already refuses traversal on the raw url.
  if (
    await handleMeetingsRoute(req, res, {
      artifactsDir: services.artifactsDir,
      bridgeToken: services.bridgeToken,
      speechCredentialsFile: services.speechCredentialsFile,
      dataDir: services.dataDir,
      fetchImpl: services.fetchImpl as typeof fetch | undefined,
      vaultDir: services.vaultDir,
      findWorkspace: async (id) =>
        (await listAllWorkspaces(services)).find((w) => w.id === id) ?? null
    })
  ) {
    return
  }

  // TASK-1779 — a workspace's git history. Registered before the GET-only guard
  // below so it owns its own 405, and before /workspace-docs only for reading
  // order; the two prefixes cannot collide.
  if (
    await handleWorkspaceCommitsRoute(req, res, {
      svc: services.svc,
      bridgeToken: services.bridgeToken
    })
  ) {
    return
  }

  // TASK-1749 — read one file from a workspace's tree (Runs reads reports and the
  // deploy checklist through it). Matched on the RAW url for the same reason as
  // artifacts above; token-gated, read-only.
  if (
    await handleWorkspaceDocsRoute(req, res, {
      svc: services.svc,
      bridgeToken: services.bridgeToken
    })
  ) {
    return
  }

  // TASK-1856 — the model picker behind AC review; the only /claude-config route
  // left after TASK-3594.
  if (
    await handleClaudeConfigRoute(req, res, {
      bridgeToken: services.bridgeToken,
      dataDir: services.dataDir,
      fetchImpl: services.fetchImpl
    })
  ) {
    return
  }

  // TASK-1860 — grade a task's acceptance criteria. Its own route, reached only
  // on an explicit request, so /tasks stays free: the cost boundary TASK-1843
  // made structural is not weakened by adding a second thing a model can do.
  if (
    await handleAcReviewRoute(req, res, {
      bridgeToken: services.bridgeToken,
      svc: services.svc,
      dataDir: services.dataDir,
      fetchImpl: services.fetchImpl as typeof fetch | undefined
    })
  ) {
    return
  }

  // TASK-2536 — the companion task page's translate button; the same cost
  // boundary as ac-review: its own route, one task, one explicit click.
  if (
    await handleTaskTranslateRoute(req, res, {
      bridgeToken: services.bridgeToken,
      svc: services.svc,
      dataDir: services.dataDir,
      fetchImpl: services.fetchImpl as typeof fetch | undefined
    })
  ) {
    return
  }

  if (method !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' })
    return
  }

  switch (path) {
    case '/healthz':
      return sendJson(res, 200, { ok: true })
    case '/projects':
      return sendJson(res, 200, { projects: await services.svc.listProjects() })
    case '/workspaces':
      return sendJson(res, 200, { workspaces: await listAllWorkspaces(services) })
    case '/inbox':
      return sendJson(res, 200, { inbox: await services.svc.findInbox({}) })
    case '/conversations':
      return sendJson(res, 200, { conversations: await listAllConversations(services) })
    case '/sync/health':
      return sendJson(
        res,
        200,
        computeHealth(services.db, { intervalMs: services.intervalMs, nowMs: Date.now() })
      )
    default:
      return sendJson(res, 404, { error: 'not found' })
  }
}

// findWorkspaces is project-scoped; the companion needs a flat list for a
// workspace picker, so fan out over the project list and flatten. Archived
// workspaces excluded by default (findWorkspaces' own default) so they don't
// clutter the picker.
async function listAllWorkspaces(services: CompanionServices): Promise<WorkspaceRow[]> {
  const projects = await services.svc.listProjects()
  const all: WorkspaceRow[] = []
  for (const p of projects) {
    all.push(...(await services.svc.findWorkspaces(p.id)))
  }
  return all
}

// findConversations is project-scoped; the companion shows them across projects,
// so fan out over the project list and flatten.
async function listAllConversations(services: CompanionServices): Promise<unknown[]> {
  const projects = await services.svc.listProjects()
  const all: unknown[] = []
  for (const p of projects) {
    all.push(...(await services.svc.findConversations(p.id)))
  }
  return all
}

class BodyTooLargeError extends Error {
  constructor() {
    super('body too large')
    this.name = 'BodyTooLargeError'
  }
}

// Constant-time compare of the x-choda-bridge-token header against the profile
// token. Length-guarded so timingSafeEqual never throws on a mismatched size.
function tokenMatches(header: string | undefined, expected: string): boolean {
  if (typeof header !== 'string' || header.length === 0) return false
  const provided = Buffer.from(header, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (provided.length !== expectedBuf.length) return false
  return timingSafeEqual(provided, expectedBuf)
}

// Read the request body up to `cap` bytes, rejecting once it exceeds. Mirrors the
// MCP http-transport reader: settle early on overflow but keep draining so the
// client reads our 413 instead of a socket reset. The route reads at the image
// ceiling, then applies the tighter per-kind cap once the kind is known.
function readCappedBody(req: IncomingMessage, cap: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const cl = Number.parseInt(req.headers['content-length'] ?? '', 10)
    if (Number.isFinite(cl) && cl > cap) {
      reject(new BodyTooLargeError())
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > cap) settle(() => reject(new BodyTooLargeError()))
      else chunks.push(chunk)
    })
    req.on('end', () => settle(() => resolve(Buffer.concat(chunks))))
    req.on('error', (err) => settle(() => reject(err)))
  })
}

async function handleCapture(
  req: IncomingMessage,
  res: ServerResponse,
  services: CompanionServices
): Promise<void> {
  if (
    !tokenMatches(req.headers['x-choda-bridge-token'] as string | undefined, services.bridgeToken)
  ) {
    return sendJson(res, 401, { error: 'invalid or missing x-choda-bridge-token' })
  }
  const contentType = (req.headers['content-type'] ?? '').toLowerCase()
  if (!contentType.includes('application/json')) {
    return sendJson(res, 415, { error: 'content-type must be application/json' })
  }
  let raw: Buffer
  try {
    // Read to the absolute (image) ceiling; the tighter per-kind cap is applied
    // below once the kind is known.
    raw = await readCappedBody(req, CAPTURE_MAX_IMAGE_BYTES)
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return sendJson(res, 413, { error: `body exceeds ${CAPTURE_MAX_IMAGE_BYTES} bytes` })
    }
    throw err
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return sendJson(res, 400, { error: 'body is not valid JSON' })
  }
  const validation = validateCapture(parsed)
  if (!validation.ok) {
    return sendJson(res, 400, { error: validation.error })
  }
  // Per-kind body cap: text/network 64 KB, image larger. Checked against the raw
  // bytes so an oversize payload of any kind returns 413 (not a downstream error).
  const cap = capForKind(validation.value.kind)
  if (raw.length > cap) {
    return sendJson(res, 413, { error: `${validation.value.kind} body exceeds ${cap} bytes` })
  }
  // No dispatcher wired yet (TASK-1331) → the contract is accepted but nothing
  // routes it. Distinct from 400: the request was well-formed.
  if (!services.dispatch) {
    return sendJson(res, 501, { error: 'capture dispatch not implemented' })
  }
  try {
    const result = await services.dispatch.dispatch(validation.value)
    return sendJson(res, 200, result)
  } catch (err) {
    if (err instanceof CaptureBadRequestError) {
      return sendJson(res, 400, { error: err.message })
    }
    if (err instanceof CaptureNotFoundError) {
      return sendJson(res, 404, { error: err.message })
    }
    if (err instanceof CaptureNotImplementedError) {
      return sendJson(res, 501, { error: err.message })
    }
    throw err
  }
}

/** TASK-2859 — the runs whose Claude Code session waits on Butter, with that session's workspace. */
async function waitingRuns(services: CompanionServices): Promise<WaitingRun[]> {
  const attention = await listAttention({
    dataDir: services.dataDir,
    workspaces: () => listAllWorkspaces(services)
  })
  const { runs } = await buildRuns(services.svc, attention)
  return runs.flatMap((r) =>
    r.waiting
      ? [
          {
            goalId: r.goal.id,
            projectId: r.goal.projectId,
            workspaceId: attention.find((a) => a.sessionId === r.waiting?.sessionId)?.workspaceId ?? null,
            sessionId: r.waiting.sessionId,
            since: r.waiting.since
          }
        ]
      : []
  )
}

export function startCompanionServer(
  services: CompanionServices,
  port: number
): Promise<CompanionServerHandle> {
  const server: Server = createServer((req, res) => {
    route(req, res, services).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' })
      else res.end()
    })
  })
  // TASK-2859 — a run waiting on Butter for 20 min files one [monitor:] notice.
  // Rule-based, no model call; a failed pass is retried by the next tick.
  const monitor = createMonitorAlerts({
    waitingRuns: () => waitingRuns(services),
    rawInboxContents: async () =>
      (await services.svc.findInbox({ status: 'raw' })).map((i) => i.content),
    addInbox: async (item) => {
      await services.svc.createInbox(item)
    }
  })
  const monitorTimer = setInterval(() => {
    monitor.check().catch(() => undefined)
  }, CHECK_INTERVAL_MS)
  monitorTimer.unref()

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, COMPANION_BIND, () => {
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        address: { port: boundPort, bind: COMPANION_BIND },
        close: async () => {
          clearInterval(monitorTimer)
          await new Promise<void>((res) => {
            server.close(() => res())
          })
        }
      })
    })
  })
}
