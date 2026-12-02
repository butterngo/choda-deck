// TASK-3596 — HTTP primitives every companion module shares: JSON replies, the
// bridge-token compare, the loopback check, the capped body reader and HttpError.
// Moved out of the old http-server.ts so the router and modules use one copy.

import type { IncomingMessage, ServerResponse } from 'http'
import { Buffer } from 'buffer'
import { Readable } from 'stream'
import { timingSafeEqual } from 'crypto'

/** Default request-body cap for a route that does not set `maxBody`. */
export const DEFAULT_MAX_BODY = 256 * 1024

export const BRIDGE_TOKEN_HEADER = 'x-choda-bridge-token'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** A handler-raised failure with a status; the router answers `{ error, message }`. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string
  ) {
    super(message ?? code)
    this.name = 'HttpError'
  }
}

export class BodyTooLargeError extends Error {
  constructor() {
    super('body too large')
    this.name = 'BodyTooLargeError'
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(payload)
}

export function isLoopback(remoteAddress: string | undefined): boolean {
  return LOOPBACK.has(remoteAddress ?? '')
}

// Constant-time compare of the x-choda-bridge-token header against the profile
// token. Length-guarded so timingSafeEqual never throws on a mismatched size.
export function tokenMatches(header: string | string[] | undefined, expected: string): boolean {
  if (typeof header !== 'string' || header.length === 0) return false
  const provided = Buffer.from(header, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (provided.length !== expectedBuf.length) return false
  return timingSafeEqual(provided, expectedBuf)
}

// Read the request body up to `cap` bytes, rejecting once it exceeds. Settles
// early on overflow but keeps draining so the client reads our 413 instead of a
// socket reset.
export function readCappedBody(req: IncomingMessage, cap: number): Promise<Buffer> {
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

/**
 * A request whose body the router already read under the route's cap, replayed
 * as a fresh stream so a handler that reads `req` itself still sees every byte.
 * Carries the original's headers, method, url and socket.
 */
export function replayRequest(req: IncomingMessage, body: Buffer): IncomingMessage {
  const stream = Readable.from(body.length > 0 ? [body] : [], { objectMode: false })
  return Object.assign(stream, {
    headers: req.headers,
    rawHeaders: req.rawHeaders,
    method: req.method,
    url: req.url,
    httpVersion: req.httpVersion,
    socket: req.socket
  }) as unknown as IncomingMessage
}
