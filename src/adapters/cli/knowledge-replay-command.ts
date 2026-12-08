import * as fs from 'fs'
import * as path from 'path'
import { execFileSync, spawnSync } from 'child_process'
import type { KnowledgeContextItem } from '../../core/domain/knowledge-context'
import type { KnowledgeEvalIo } from './knowledge-eval-command'

// TASK-3910 (goal TASK-3904, company brain phase 5) — A/B replay harness.
//
// A historical task is replayed from the commit before its real fix, once with
// the brain on (the knowledge_context pack as of the task's creation, with the
// task's own citations removed) and once with it off. The SAME prompt is used
// both times apart from that pack. The run is graded like SWE-bench: the test
// files the real fix added or changed ("hidden tests") are copied in and run.
//
//   knowledge replay prep  --task T --commit C --mode on|off --dir D [--repo R] [--as-of ISO]
//       worktree at C^ in D (detached), node_modules linked, prompt in D.prompt.md,
//       manifest in D.replay.json. Nothing in D is touched beyond the checkout.
//   (an agent works in D from the prompt — run by the caller, never headless here)
//   knowledge replay score --dir D [--tokens N] [--tool-uses N] [--duration-ms N]
//       copies the hidden tests in, runs them, appends a row to the results file.
//   knowledge replay report [--results F]
//       the per-task on/off table and the keep/turn-off decision.
//   knowledge replay clean --dir D
//       removes the worktree.

export const DEFAULT_RESULTS = path.join('docs', 'knowledge-eval', 'replay-results.json')
const PACK_BODY_CHARS = 6000 // ~1.5k tokens: the context budget

export type ReplayMode = 'on' | 'off'

export interface ReplayManifest {
  taskId: string
  commit: string
  base: string
  mode: ReplayMode
  repo: string
  dir: string
  hiddenTests: string[]
  served: string[]
  /** When the brain was frozen for this replay (TASK-3910). */
  asOf?: string
  preparedAt: string
}

export interface ReplayResult {
  taskId: string
  commit: string
  mode: ReplayMode
  pass: boolean
  testsPassed: number
  testsFailed: number
  filesChanged: number
  toolUses: number | null
  tokens: number | null
  durationMs: number | null
  served: string[]
  scoredAt: string
}

// ── pure parts ────────────────────────────────────────────────────────────

/** The task text without the notes it cites (slug, and title when quoted). */
export function stripCitations(
  text: string,
  notes: Array<{ slug: string; title: string }>
): string {
  let out = text
  for (const n of notes) {
    if (n.slug.length < 12 || !out.includes(n.slug)) continue
    out = out.split(n.slug).join('(a note)')
    if (n.title && out.includes(n.title)) out = out.split(n.title).join('(a note)')
  }
  return out
}

export function buildPrompt(input: {
  taskId: string
  title: string
  body: string
  mode: ReplayMode
  pack: Array<KnowledgeContextItem & { body?: string }>
}): string {
  const lines = [
    `# Replay of ${input.taskId}`,
    '',
    'Rules for this run:',
    '- Work only inside the current directory (a git checkout of the repo before this task was done).',
    '- Do not read git history past HEAD (no `git log --all`, `git show <other commit>`), and do not use choda-tasks tools.',
    '- Do not commit. Leave your change in the working tree.',
    '- When done, run the tests closest to your change, then stop and say DONE.',
    '',
    `## Task: ${input.title}`,
    '',
    input.body.trim(),
    ''
  ]
  if (input.mode === 'on') {
    lines.push('## Knowledge from the team brain (served by knowledge_context)', '')
    if (input.pack.length === 0) lines.push('Nothing relevant was found.', '')
    // Every served note is listed, as knowledge_context serves it (title, type,
    // score, excerpt). Bodies stand in for the agent reading the note, best
    // first, until the budget is spent: one long ADR must not hide the rest of
    // the pack (TASK-3910 replay finding).
    let budget = PACK_BODY_CHARS
    for (const it of input.pack) {
      lines.push(`### ${it.title} (${it.type}, score ${it.score})`, '')
      const text = (it.body ?? '').trim()
      if (budget > 0 && text) {
        const cut = text.length > budget ? `${text.slice(0, budget)}…` : text
        budget -= cut.length
        lines.push(cut, '')
      } else {
        lines.push(it.excerpt.trim(), '')
      }
    }
  }
  return lines.join('\n')
}

/** Vitest's summary line → counts. */
export function parseVitestSummary(out: string): { passed: number; failed: number } {
  const clean = out.replace(/\x1b\[[0-9;]*m/g, '')
  const line = clean.split(/\r?\n/).find((l) => /^\s*Tests\s/.test(l)) ?? ''
  const failed = Number(/(\d+) failed/.exec(line)?.[1] ?? 0)
  const passed = Number(/(\d+) passed/.exec(line)?.[1] ?? 0)
  return { passed, failed }
}

export interface ModeSummary {
  runs: number
  passRate: number
  meanToolUses: number | null
  meanTokens: number | null
  meanDurationMs: number | null
}

const mean = (xs: Array<number | null>): number | null => {
  const v = xs.filter((x): x is number => typeof x === 'number')
  return v.length === 0 ? null : Math.round(v.reduce((a, b) => a + b, 0) / v.length)
}

export function summarize(rows: ReplayResult[], mode: ReplayMode): ModeSummary {
  const r = rows.filter((x) => x.mode === mode)
  return {
    runs: r.length,
    passRate: r.length === 0 ? 0 : r.filter((x) => x.pass).length / r.length,
    meanToolUses: mean(r.map((x) => x.toolUses)),
    meanTokens: mean(r.map((x) => x.tokens)),
    meanDurationMs: mean(r.map((x) => x.durationMs))
  }
}

/**
 * The TASK-3910 rule: keep the feature only if it is not worse on pass rate AND
 * better on pass rate or on steps (tool uses).
 */
export function decide(on: ModeSummary, off: ModeSummary): { keep: boolean; why: string } {
  if (on.runs === 0 || off.runs === 0) return { keep: false, why: 'no paired runs yet' }
  if (on.passRate < off.passRate) {
    return { keep: false, why: `worse on pass rate (${pct(on.passRate)} vs ${pct(off.passRate)})` }
  }
  if (on.passRate > off.passRate) {
    return { keep: true, why: `better on pass rate (${pct(on.passRate)} vs ${pct(off.passRate)})` }
  }
  if (on.meanToolUses !== null && off.meanToolUses !== null && on.meanToolUses < off.meanToolUses) {
    return {
      keep: true,
      why: `same pass rate, fewer steps (${on.meanToolUses} vs ${off.meanToolUses} tool uses)`
    }
  }
  return { keep: false, why: 'same pass rate and not fewer steps' }
}

const pct = (x: number): string => `${Math.round(x * 100)}%`

export function formatReplayReport(rows: ReplayResult[]): string {
  const tasks = [...new Set(rows.map((r) => r.taskId))]
  const lines = [
    '| task | commit | mode | pass | tests | tool uses | tokens | time | served |',
    '|---|---|---|---|---|---|---|---|---|'
  ]
  for (const t of tasks) {
    for (const mode of ['off', 'on'] as const) {
      const r = rows.filter((x) => x.taskId === t && x.mode === mode).at(-1)
      if (!r) continue
      lines.push(
        `| ${t} | ${r.commit} | ${mode} | ${r.pass ? 'yes' : 'no'} | ${r.testsPassed}/${r.testsPassed + r.testsFailed} | ${r.toolUses ?? '-'} | ${r.tokens ?? '-'} | ${r.durationMs === null ? '-' : `${Math.round(r.durationMs / 1000)} s`} | ${r.served.join(', ') || '-'} |`
      )
    }
  }
  const on = summarize(rows, 'on')
  const off = summarize(rows, 'off')
  const d = decide(on, off)
  lines.push(
    '',
    `brain on: ${on.runs} runs, pass ${pct(on.passRate)}, mean tool uses ${on.meanToolUses ?? '-'}, mean tokens ${on.meanTokens ?? '-'}`,
    `brain off: ${off.runs} runs, pass ${pct(off.passRate)}, mean tool uses ${off.meanToolUses ?? '-'}, mean tokens ${off.meanTokens ?? '-'}`,
    `knowledge_context pack: ${d.keep ? 'KEEP' : 'TURN OFF / CHANGE'} — ${d.why}`
  )
  return lines.join('\n') + '\n'
}

// ── command ───────────────────────────────────────────────────────────────

export interface ReplayDeps {
  task: (id: string) => Promise<{ title: string; body: string; createdAt: string } | null>
  notes: () => Promise<Array<{ slug: string; title: string }>>
  pack: (taskId: string, asOf: string) => Promise<KnowledgeContextItem[]>
  noteBody: (slug: string) => Promise<string | null>
}

function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
}

function flags(args: string[]): Map<string, string> {
  const m = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--') && args[i + 1] !== undefined) m.set(args[i].slice(2), args[++i])
  }
  return m
}

export async function knowledgeReplayCommand(
  args: string[],
  io: KnowledgeEvalIo,
  deps: () => Promise<ReplayDeps & { close: () => Promise<void> }>
): Promise<number> {
  const [sub, ...rest] = args
  const f = flags(rest)
  const resultsPath = f.get('results') ?? DEFAULT_RESULTS
  const readResults = (): ReplayResult[] =>
    fs.existsSync(resultsPath)
      ? (JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as ReplayResult[])
      : []

  if (sub === 'report') {
    io.out(formatReplayReport(readResults()))
    return 0
  }
  const dir = f.get('dir')
  if (!dir) {
    io.err('error: --dir is required\n')
    return 2
  }
  const manifestPath = `${dir}.replay.json`

  if (sub === 'prep') {
    const taskId = f.get('task')
    const commit = f.get('commit')
    const mode = f.get('mode') as ReplayMode | undefined
    const repo = path.resolve(f.get('repo') ?? '.')
    if (!taskId || !commit || (mode !== 'on' && mode !== 'off')) {
      io.err('error: prep needs --task, --commit and --mode on|off\n')
      return 2
    }
    const d = await deps()
    try {
      const task = await d.task(taskId)
      if (!task) {
        io.err(`task not found: ${taskId}\n`)
        return 1
      }
      const base = git(repo, ['rev-parse', `${commit}^`])
      const hiddenTests = git(repo, ['diff', '--name-only', base, commit])
        .split(/\r?\n/)
        .filter((p) => /\.test\.(ts|tsx|js|mjs)$/.test(p))
      git(repo, ['worktree', 'add', '--detach', path.resolve(dir), base])
      const nm = path.join(repo, 'node_modules')
      if (fs.existsSync(nm)) fs.symlinkSync(nm, path.join(dir, 'node_modules'), 'junction')
      const notes = await d.notes()
      const body = stripCitations(task.body, notes)
      const title = stripCitations(task.title, notes)
      // asOf: when the brain is frozen. Default the task's creation; a note dated
      // that same day is left out (createdBefore), it may be this task's lesson.
      const asOf = f.get('as-of') ?? task.createdAt
      // A note's body as it was at the base commit, when the repo holds it then:
      // a note written before the task may have been edited after the fix.
      const bodyAtBase = (slug: string): string | null => {
        try {
          const raw = execFileSync(
            'git',
            ['-C', repo, 'show', `${base}:docs/knowledge/${slug}.md`],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
          )
          return raw.replace(/^---[\s\S]*?\n---\r?\n/, '').trim()
        } catch {
          return null
        }
      }
      const pack =
        mode === 'on'
          ? await Promise.all(
              (await d.pack(taskId, asOf)).map(async (it) => ({
                ...it,
                body: bodyAtBase(it.slug) ?? (await d.noteBody(it.slug)) ?? undefined
              }))
            )
          : []
      fs.writeFileSync(`${dir}.prompt.md`, buildPrompt({ taskId, title, body, mode, pack }))
      const manifest: ReplayManifest = {
        taskId,
        commit,
        base,
        mode,
        repo,
        dir: path.resolve(dir),
        hiddenTests,
        served: pack.map((p) => p.slug),
        asOf,
        preparedAt: new Date().toISOString()
      }
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
      io.out(
        `prepared ${taskId} (${mode}) at ${base.slice(0, 7)} in ${dir}\nprompt: ${dir}.prompt.md\nhidden tests: ${hiddenTests.join(', ') || '(none)'}\nserved: ${manifest.served.join(', ') || '(nothing)'}\n`
      )
      return 0
    } finally {
      await d.close()
    }
  }

  if (!fs.existsSync(manifestPath)) {
    io.err(`no manifest at ${manifestPath} — run "replay prep" first\n`)
    return 1
  }
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ReplayManifest

  if (sub === 'score') {
    const changed = git(m.dir, ['status', '--porcelain'])
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.endsWith('node_modules'))
    for (const t of m.hiddenTests) {
      const content = execFileSync('git', ['-C', m.repo, 'show', `${m.commit}:${t}`])
      fs.mkdirSync(path.dirname(path.join(m.dir, t)), { recursive: true })
      fs.writeFileSync(path.join(m.dir, t), content)
    }
    // One command string: Windows needs a shell to find npx, and passing args
    // alongside shell: true is deprecated (DEP0190). The paths come from git.
    const cmd = ['npx', 'vitest', 'run', ...m.hiddenTests.map((t) => `"${t}"`)].join(' ')
    const run = spawnSync(cmd, {
      cwd: m.dir,
      encoding: 'utf8',
      shell: true,
      timeout: 600_000
    })
    const counts = parseVitestSummary(`${run.stdout}\n${run.stderr}`)
    const num = (k: string): number | null => (f.has(k) ? Number(f.get(k)) : null)
    const row: ReplayResult = {
      taskId: m.taskId,
      commit: m.commit,
      mode: m.mode,
      pass: run.status === 0 && counts.failed === 0 && counts.passed > 0,
      testsPassed: counts.passed,
      testsFailed: counts.failed,
      filesChanged: changed.length,
      toolUses: num('tool-uses'),
      tokens: num('tokens'),
      durationMs: num('duration-ms'),
      served: m.served,
      scoredAt: new Date().toISOString()
    }
    const all = readResults()
    all.push(row)
    fs.mkdirSync(path.dirname(resultsPath), { recursive: true })
    fs.writeFileSync(resultsPath, JSON.stringify(all, null, 2) + '\n')
    io.out(
      `${m.taskId} (${m.mode}): ${row.pass ? 'PASS' : 'FAIL'} — hidden tests ${counts.passed} passed, ${counts.failed} failed; ${changed.length} file(s) changed\n`
    )
    return 0
  }

  if (sub === 'clean') {
    // Unlink the node_modules junction first, so removing the worktree can
    // never reach through it into the real node_modules.
    const link = path.join(m.dir, 'node_modules')
    if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link)
    git(m.repo, ['worktree', 'remove', '--force', m.dir])
    fs.rmSync(manifestPath, { force: true })
    fs.rmSync(`${dir}.prompt.md`, { force: true })
    io.out(`removed ${m.dir}\n`)
    return 0
  }

  io.err(`error: unknown replay step "${sub ?? ''}" — prep, score, report or clean\n`)
  return 2
}
