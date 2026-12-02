// TASK-3596 — match a route pattern against the RAW request path. No decoding and
// no dot-segment collapsing: handlers that guard against traversal (artifacts,
// workspace-docs) rely on seeing exactly what the client sent.

import type { ServerResponse } from 'http'
import type { RouteContext, RouteDef } from './types'
import { sendJson } from './http'

export type RouteMatch =
  | { kind: 'route'; route: RouteDef; params: Record<string, string> }
  | { kind: 'method-not-allowed' }
  | { kind: 'none' }

interface Compiled {
  re: RegExp
  names: string[]
}

const cache = new Map<string, Compiled>()

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function compilePattern(pattern: string): Compiled {
  const hit = cache.get(pattern)
  if (hit) return hit
  const names: string[] = []
  const body = pattern
    .split('/')
    .map((seg) => {
      const m = /^:([A-Za-z_]\w*)(\*)?$/.exec(seg)
      if (!m) return escapeRe(seg)
      names.push(m[1])
      return m[2] ? '(.+)' : '([^/]+)'
    })
    .join('/')
  const compiled = { re: new RegExp(`^${body}$`), names }
  cache.set(pattern, compiled)
  return compiled
}

export function matchPattern(pattern: string, rawPath: string): Record<string, string> | null {
  const { re, names } = compilePattern(pattern)
  const m = re.exec(rawPath)
  if (!m) return null
  return Object.fromEntries(names.map((n, i) => [n, m[i + 1]]))
}

/** First route whose method AND pattern match wins; a pattern-only match is a 405. */
export function matchRoute(routes: RouteDef[], method: string, rawPath: string): RouteMatch {
  let patternOnly = false
  for (const route of routes) {
    const params = matchPattern(route.pattern, rawPath)
    if (!params) continue
    if (route.method === method) return { kind: 'route', route, params }
    patternOnly = true
  }
  return patternOnly ? { kind: 'method-not-allowed' } : { kind: 'none' }
}

export function sendRouteNotFound(res: ServerResponse, path: string): void {
  sendJson(res, 404, { error: 'route-not-found', path })
}

/**
 * Run a handler that still matches the url itself and reports whether it claimed
 * the request. The router already matched, so false means the handler refined
 * the pattern further and declined — answered like any unknown path.
 */
export async function claimed(
  ctx: RouteContext,
  handled: boolean | Promise<boolean>
): Promise<void> {
  if (!(await handled)) sendRouteNotFound(ctx.res, ctx.path)
}
