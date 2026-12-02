// TASK-1828 — the ~/.claude inventory, viewer, editor and validator lived here.
// TASK-3594 removed them with the screens that used them; what is left is the
// one route a kept screen still calls: the model picker behind AC review.
//
// Raw-URL matched, token-gated with x-choda-bridge-token, returns false when the
// request is not ours.

import { Buffer } from 'buffer'
import { timingSafeEqual } from 'crypto'
import type { IncomingMessage, ServerResponse } from 'http'

import { AiError, type FetchLike } from '../../shared/ai-review'
import { listAzureModels, resolveAzureConfig } from '../../shared/azure-review'

const MODELS_ROUTE = '/claude-config/models'

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function tokenMatches(header: string | undefined, expected: string): boolean {
  if (typeof header !== 'string' || header.length === 0) return false
  const provided = Buffer.from(header, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (provided.length !== expectedBuf.length) return false
  return timingSafeEqual(provided, expectedBuf)
}

/**
 * GET /claude-config/models -> { models, selected }
 *
 * TASK-1856 — what the picker offers. A GET, because it spends nothing: it
 * reads the resource's own deployment list, never a completion.
 */
export async function handleClaudeConfigRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts: {
    bridgeToken: string
    /** Where the AI key lives, beside the bridge token. Absent → 501. */
    dataDir?: string
    /** Injectable so every provider failure path is testable without a network. */
    fetchImpl?: FetchLike
  }
): Promise<boolean> {
  const rawPath = (req.url ?? '/').split('?')[0]
  if (rawPath !== MODELS_ROUTE) return false

  if ((req.method ?? 'GET') !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' })
    return true
  }
  if (!tokenMatches(req.headers['x-choda-bridge-token'] as string | undefined, opts.bridgeToken)) {
    sendJson(res, 401, { error: 'invalid or missing x-choda-bridge-token' })
    return true
  }

  const cfg = opts.dataDir ? resolveAzureConfig(opts.dataDir) : null
  if (cfg === null) {
    sendJson(res, 501, { error: 'no model configured' })
    return true
  }
  try {
    const models = await listAzureModels(cfg, (opts.fetchImpl as typeof fetch | undefined) ?? fetch)
    sendJson(res, 200, { models, selected: cfg.deployment })
  } catch (err) {
    if (!(err instanceof AiError)) throw err
    // A listing outage must not read as "review is broken" — the picker is a
    // convenience, and the configured default still works without it.
    sendJson(res, 502, { error: 'model listing unavailable', kind: err.kind })
  }
  return true
}
