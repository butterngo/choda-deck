// TASK-1749 — read one file from a workspace's own tree. A workspace already
// carries its cwd, so picking one is the whole configuration.
//
// TASK-3594 cut this down to the single read route the Runs screen still uses
// (reports and the deploy checklist). The tree listing and the PUT editor went
// with the Workspace screen.
//
// Token-gated and matched on the RAW url, mirroring artifacts.ts — see
// hasTraversal for why `new URL()` normalization cannot be trusted here.

import * as fs from 'fs'
import * as path from 'path'
import { Buffer } from 'buffer'
import { timingSafeEqual } from 'crypto'
import type { IncomingMessage, ServerResponse } from 'http'
import type { WorkspaceOperations } from '../../core/domain/interfaces/workspace-repository.interface'
import { sha256 } from './atomic-file'

const FILE_ROUTE_PREFIX = '/workspace-docs/'

/**
 * Extensions served as bytes, not text. Decided by EXTENSION, not by sniffing
 * content: a .png is binary whatever its first bytes happen to look like, and a
 * content guess would disagree with itself across platforms and locales.
 */
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.node',
  '.db', '.sqlite', '.sqlite3', '.onnx', '.bin', '.wasm',
  '.mp4', '.mp3', '.wav', '.mov', '.webm'
])

/** True when this path should never be handed back as a string. */
export function isBinaryPath(relPath: string): boolean {
  const dot = relPath.lastIndexOf('.')
  if (dot < 0) return false
  return BINARY_EXT.has(relPath.slice(dot).toLowerCase())
}

/**
 * TASK-2142 — the one binary family served as BYTES: raster images, so an HTML
 * report's `<img src="screenshots/…">` can be shown by the Docs pane, which
 * fetches each one and inlines it (a sandboxed srcdoc frame cannot resolve a
 * relative path, nor send the bridge token).
 *
 * Raster only. SVG is deliberately absent: it is text that can carry script, and
 * it already takes the text path like any other source file.
 */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
}

/** The image content-type for this path, or null when it is not a served image. */
export function imageTypeOf(relPath: string): string | null {
  const dot = relPath.lastIndexOf('.')
  if (dot < 0) return null
  return IMAGE_TYPES[relPath.slice(dot).toLowerCase()] ?? null
}

/**
 * Screenshots in a report are tens to hundreds of KB. The cap exists so a stray
 * multi-hundred-MB bitmap cannot be read whole into the adapter's memory because
 * a document happened to reference it.
 */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// Same constant-time compare as the artifacts gate, duplicated
// rather than exported so this module stays independently testable.
function tokenMatches(header: string | undefined, expected: string): boolean {
  if (typeof header !== 'string' || header.length === 0) return false
  const provided = Buffer.from(header, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (provided.length !== expectedBuf.length) return false
  return timingSafeEqual(provided, expectedBuf)
}

/**
 * True when a decoded relative path contains any traversal or absolute segment.
 * Checked on the RAW request path: `new URL()` collapses dot segments before a
 * handler sees them, which would turn a refusal into a silent 404 elsewhere.
 */
function hasTraversal(relDecoded: string): boolean {
  if (path.isAbsolute(relDecoded) || /^[a-z]:/i.test(relDecoded)) return true
  return relDecoded
    .split(/[/\\]/)
    .some((seg) => seg === '..' || seg === '.' || seg.trim() === '')
}

/**
 * Resolve `rel` under `root`, or null if it would escape.
 *
 * Exported for improve.ts, which must not restate this judgement. A second copy
 * of a path guard is how one of them gets a fix the other does not.
 */
export function safeResolve(root: string, rel: string): string | null {
  if (rel.length === 0 || hasTraversal(rel)) return null
  const resolvedRoot = path.resolve(root)
  const target = path.resolve(resolvedRoot, rel)
  // Belt-and-braces after the segment scan: a symlink or an encoding the scan
  // missed still cannot land outside the root.
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) return null
  return target
}

/**
 * GET /workspace-docs/<workspaceId>/<rel path>   -> the file (text, html or image)
 *
 * Returns false when the request isn't ours, so the caller falls through to the
 * rest of the router (mirrors handleArtifactsRoute).
 */
export async function handleWorkspaceDocsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts: { svc: WorkspaceOperations; bridgeToken: string }
): Promise<boolean> {
  // Match on the raw URL, not url.pathname — see hasTraversal.
  const rawPath = (req.url ?? '/').split('?')[0]
  if (!rawPath.startsWith(FILE_ROUTE_PREFIX)) return false

  if ((req.method ?? 'GET') !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' })
    return true
  }
  if (!tokenMatches(req.headers['x-choda-bridge-token'] as string | undefined, opts.bridgeToken)) {
    sendJson(res, 401, { error: 'invalid or missing x-choda-bridge-token' })
    return true
  }

  // /workspace-docs/<workspaceId>/<rel...>
  const rest = rawPath.slice(FILE_ROUTE_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) {
    sendJson(res, 400, { error: 'expected /workspace-docs/<workspaceId>/<path>' })
    return true
  }
  const workspaceId = decodeURIComponent(rest.slice(0, slash))
  // Decode for the guard, but the guard also ran conceptually on the raw form:
  // the segment scan below rejects `..` however it arrived.
  const rel = decodeURIComponent(rest.slice(slash + 1))

  // TASK-1787 — any text file, but a binary one is REFUSED rather than decoded.
  // Reading a .png as utf8 produces a string; it is just not the file, and a
  // viewer showing replacement characters would look like a rendering bug rather
  // than a category error.
  //
  // TASK-2142 — except a raster image, which is served as bytes further down,
  // AFTER the workspace and traversal guards.
  const imageType = imageTypeOf(rel)
  if (isBinaryPath(rel) && imageType === null) {
    sendJson(res, 415, { error: 'binary files are listed but not served as text', path: rel })
    return true
  }

  const workspace = await opts.svc.getWorkspace(workspaceId)
  if (!workspace) {
    sendJson(res, 404, { error: `unknown workspace: ${workspaceId}` })
    return true
  }

  const target = safeResolve(workspace.cwd, rel)
  if (!target) {
    sendJson(res, 400, { error: 'invalid path' })
    return true
  }
  if (!fs.existsSync(target)) {
    sendJson(res, 404, { error: `not found: ${rel}` })
    return true
  }

  if (imageType !== null) {
    if (fs.statSync(target).size > MAX_IMAGE_BYTES) {
      sendJson(res, 413, { error: 'image too large', path: rel })
      return true
    }
    // Same posture as the HTML branch below: labelled honestly, never sniffed
    // into something else, and sandboxed for any consumer that opens the URL.
    res.writeHead(200, {
      'content-type': imageType,
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox'
    })
    res.end(fs.readFileSync(target))
    return true
  }

  // Read as BYTES, not as a utf8 string, so the etag describes what is on disk
  // — a decode/re-encode round trip loses a BOM and rewrites line endings.
  const current = fs.readFileSync(target)

  const lower = rel.toLowerCase()
  const isMd = lower.endsWith('.md')
  // TASK-1956 — .htm as well as .html. A check written as endsWith('.html')
  // passes every test about markdown and plain text while failing the one
  // extension most likely to be legacy, and nothing would report it.
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm')

  const headers: Record<string, string> = {
    'content-type': isHtml
      ? 'text/html; charset=utf-8'
      : isMd
        ? 'text/markdown; charset=utf-8'
        : 'text/plain; charset=utf-8',
    // A content hash rather than an mtime: mtimes have coarse resolution, move
    // backwards across clock changes, and are altered by tools that changed no bytes.
    etag: sha256(current),
    // No MIME guessing in either direction. Without this a browser may sniff a
    // text/plain response as HTML anyway, which would hand a workspace file the
    // execution this route is about to deny it deliberately.
    'x-content-type-options': 'nosniff'
  }

  if (isHtml) {
    // TASK-1956 — the header that makes serving HTML safe rather than reckless.
    //
    // A workspace .html is arbitrary content: it is whatever happens to be on
    // disk. Answering text/html without this would let it execute on the
    // ADAPTER'S OWN ORIGIN, next to the API — a file dropped in a repo would be
    // running code inside the trust boundary of the thing serving it.
    //
    // `sandbox` with no allow-* token gives the document an opaque origin and
    // refuses script outright. It therefore renders (which is the point — a
    // report becomes readable instead of being spelled out as source) while
    // being unable to reach the adapter or run anything.
    //
    // The cost, stated rather than discovered: an HTML file that NEEDS
    // JavaScript renders without it. That is the right default for reading
    // documents. Serving scriptable HTML is a separate decision and should stay
    // one — it would mean allow-scripts, and allow-scripts without
    // allow-same-origin is still safe, but it is not this task's call to make.
    headers['content-security-policy'] = 'sandbox'
  }

  res.writeHead(200, headers)
  res.end(current)
  return true
}
