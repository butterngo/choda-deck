// Path guard shared by workspace-docs (runs) and improve's screenshot route. One
// copy on purpose: a second copy of a path guard is how one of them gets a fix
// the other does not.

import * as path from 'path'

/**
 * True when a decoded relative path contains any traversal or absolute segment.
 * Checked on the RAW request path: `new URL()` collapses dot segments before a
 * handler sees them, which would turn a refusal into a silent 404 elsewhere.
 */
function hasTraversal(relDecoded: string): boolean {
  if (path.isAbsolute(relDecoded) || /^[a-z]:/i.test(relDecoded)) return true
  return relDecoded.split(/[/\\]/).some((seg) => seg === '..' || seg === '.' || seg.trim() === '')
}

/** Resolve `rel` under `root`, or null if it would escape. */
export function safeResolve(root: string, rel: string): string | null {
  if (rel.length === 0 || hasTraversal(rel)) return null
  const resolvedRoot = path.resolve(root)
  const target = path.resolve(resolvedRoot, rel)
  // Belt-and-braces after the segment scan: a symlink or an encoding the scan
  // missed still cannot land outside the root.
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) return null
  return target
}
