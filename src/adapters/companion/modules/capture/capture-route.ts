// TASK-1330 — capture bridge. Token-gated by the router (writes triggered from a
// web page) and read under CAPTURE_MAX_IMAGE_BYTES there; the tighter per-kind
// cap is applied here once the kind is known. Dispatch onto inbox/task/
// conversation/knowledge is TASK-1331; without a dispatcher a valid capture 501s.

import type { RouteContext } from '../../shared/types'
import { sendJson } from '../../shared/http'
import {
  capForKind,
  CaptureBadRequestError,
  CaptureNotFoundError,
  CaptureNotImplementedError,
  validateCapture
} from '../../shared/capture/capture-contract'

const DISPATCH_ERRORS: Array<[new (...args: never[]) => Error, number]> = [
  [CaptureBadRequestError, 400],
  [CaptureNotFoundError, 404],
  [CaptureNotImplementedError, 501]
]

export async function handleCapture(ctx: RouteContext): Promise<void> {
  const { req, res } = ctx
  const contentType = (req.headers['content-type'] ?? '').toLowerCase()
  if (!contentType.includes('application/json')) {
    return sendJson(res, 415, { error: 'content-type must be application/json' })
  }
  const raw = ctx.body ?? Buffer.alloc(0)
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
  // No dispatcher wired → the contract is accepted but nothing routes it.
  // Distinct from 400: the request was well-formed.
  const dispatch = ctx.deps.services.dispatch
  if (!dispatch) {
    return sendJson(res, 501, { error: 'capture dispatch not implemented' })
  }
  try {
    return sendJson(res, 200, await dispatch.dispatch(validation.value))
  } catch (err) {
    const known = DISPATCH_ERRORS.find(([type]) => err instanceof type)
    if (known) return sendJson(res, known[1], { error: (err as Error).message })
    throw err
  }
}
