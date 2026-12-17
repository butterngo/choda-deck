// Picks the node binary scripts/test.mjs runs vitest with. vitest's fork workers are
// started with the same binary (child_process.fork uses process.execPath), so this
// choice is what every test file runs on.
//
// Why: on Windows, Node 24.15.0 kills vitest fork workers with a native fail-fast
// (exit code 0xC0000409, nothing printed) after a test file has finished. vitest then
// reports "Worker exited unexpectedly" and the run exits 1 with 0 failed assertions.
// Measured 2026-12-08 on the same laptop: origin/main crashed in 3 of 6 full runs on
// 24.15.0 and the TASK-3972 branch in 9 of 15; the same branch on 24.22.1 crashed in
// 0 of 6 (TASK-2634 had measured 0 of 8 on 24.14.0 and 0 of 8 on 24.22.1). The dying
// file differs per run; in the crashes traced it was one that runs a real HTTP server
// (improve, runs, daily-report, http-transport). Retrying does not fix a broken
// runtime, so the suite is not run on it.

import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

// Runtimes the suite must not run on, per platform. Extend with evidence, not hunches.
export const BROKEN = { win32: ['v24.15.0'] }

export function isBroken(version, platform) {
  return (BROKEN[platform] ?? []).includes(version)
}

/** The version pinned in .node-version, as 'v<semver>', or null when absent/empty. */
export function readPinned(root, read = readFileSync) {
  try {
    const v = read(join(root, '.node-version'), 'utf8').trim()
    if (!v) return null
    return v.startsWith('v') ? v : `v${v}`
  } catch {
    return null
  }
}

/**
 * Returns { execPath, note } — the binary to run vitest with and an optional line to
 * print. Throws with a fix-it message when the current runtime is broken and no
 * working one can be found. `run` is injectable for tests (defaults to spawnSync).
 */
export function pickNode({
  root,
  version = process.version,
  platform = process.platform,
  execPath = process.execPath,
  read = readFileSync,
  run = spawnSync
}) {
  if (!isBroken(version, platform)) return { execPath, note: null }

  const pinned = readPinned(root, read)
  const help =
    `Node ${version} on ${platform} aborts vitest workers (exit 0xC0000409, ` +
    `"Worker exited unexpectedly"), so the suite is not run on it.\n` +
    `  Switch Node, e.g.: fnm use ${pinned ?? '24.22.1'}   (or: fnm default ${pinned ?? '24.22.1'})`

  if (!pinned || isBroken(pinned, platform)) throw new Error(help)

  // fnm is how Node is managed on the machine this was found on; any other manager
  // simply falls through to the error below.
  const r = run('fnm', ['exec', `--using=${pinned}`, 'node', '-p', 'process.execPath'], {
    encoding: 'utf8'
  })
  const found = r && r.status === 0 ? String(r.stdout).trim() : ''
  if (!found) throw new Error(`${help}\n  (fnm could not provide ${pinned}: fnm install ${pinned})`)

  return {
    execPath: found,
    note: `Node ${version} is broken for vitest on ${platform}; running the suite on ${pinned} (.node-version).`
  }
}
