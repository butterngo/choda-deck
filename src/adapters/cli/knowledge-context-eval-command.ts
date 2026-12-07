import * as fs from 'fs'
import * as path from 'path'
import type {
  KnowledgeContextInput,
  KnowledgeContextResult
} from '../../core/domain/knowledge-context'

// TASK-3907 — `choda-deck knowledge context-eval`. Replays historical tasks
// through knowledge_context as of each task's creation, without the answer key
// (the cited slug and title are removed from the task text, the files its
// sessions later touched are not used), and reports whether the pack holds the
// gotcha the task's author knew was relevant, the pack size and the latency.

export const DEFAULT_CONTEXT_FIXTURE = path.join('docs', 'knowledge-eval', 'context-tasks.json')

export interface ContextEvalFixture {
  tasks: { taskId: string; expect: string }[]
  /** Tasks with nothing relevant: the pack must be empty. */
  nothing?: { taskId: string }[]
}

export interface ContextEvalDeps {
  build: (input: KnowledgeContextInput) => Promise<KnowledgeContextResult>
  createdAt: (taskId: string) => Promise<string | null>
}

export interface ContextEvalRow {
  taskId: string
  expect: string
  hit: boolean
  rank: number | null
  items: number
  tokens: number
  ms: number[]
  searchMs: number[]
}

export function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]
}

export async function runContextEval(
  fixture: ContextEvalFixture,
  deps: ContextEvalDeps,
  runs: number
): Promise<{
  rows: ContextEvalRow[]
  nothing: { taskId: string; items: number; reason?: string }[]
}> {
  const rows: ContextEvalRow[] = []
  for (const t of fixture.tasks) {
    const asOf = (await deps.createdAt(t.taskId)) ?? undefined
    const input: KnowledgeContextInput = {
      taskId: t.taskId,
      asOf,
      excludeCitations: true,
      useTouches: false
    }
    const ms: number[] = []
    const searchMs: number[] = []
    let last: KnowledgeContextResult | null = null
    for (let i = 0; i < runs; i++) {
      const started = performance.now()
      last = await deps.build(input)
      ms.push(Math.round(performance.now() - started))
      searchMs.push(last.searchMs)
    }
    const idx = last!.items.findIndex((it) => it.slug === t.expect)
    rows.push({
      taskId: t.taskId,
      expect: t.expect,
      hit: idx >= 0,
      rank: idx >= 0 ? idx + 1 : null,
      items: last!.items.length,
      tokens: last!.tokens,
      ms,
      searchMs
    })
  }
  const nothing: { taskId: string; items: number; reason?: string }[] = []
  for (const n of fixture.nothing ?? []) {
    const r = await deps.build({ taskId: n.taskId, excludeCitations: true, useTouches: false })
    nothing.push({ taskId: n.taskId, items: r.items.length, reason: r.reason })
  }
  return { rows, nothing }
}

export function formatContextEval(r: Awaited<ReturnType<typeof runContextEval>>): string {
  const lines = ['task        hit  rank  items  tokens  p95 ms  expected']
  for (const x of r.rows) {
    lines.push(
      `${x.taskId.padEnd(10)}  ${x.hit ? 'yes' : 'no '}  ${String(x.rank ?? '-').padStart(4)}  ${String(x.items).padStart(5)}  ${String(x.tokens).padStart(6)}  ${String(p95(x.ms)).padStart(6)}  ${x.expect}`
    )
  }
  const all = r.rows.flatMap((x) => x.ms)
  lines.push(
    '',
    `pack holds the known gotcha: ${r.rows.filter((x) => x.hit).length}/${r.rows.length}`,
    `max tokens: ${Math.max(...r.rows.map((x) => x.tokens))}`,
    `latency p95 over ${all.length} builds: ${p95(all)} ms (of which hybrid search p95: ${p95(r.rows.flatMap((x) => x.searchMs))} ms)`
  )
  for (const n of r.nothing) {
    lines.push(
      `nothing-relevant ${n.taskId}: ${n.items} item(s)${n.reason ? ` — ${n.reason}` : ''}`
    )
  }
  return `${lines.join('\n')}\n`
}

export async function knowledgeContextEvalCommand(
  args: string[],
  io: { out: (s: string) => void; err: (s: string) => void },
  deps: ContextEvalDeps
): Promise<number> {
  let fixturePath = DEFAULT_CONTEXT_FIXTURE
  let runs = 5
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--fixture' && args[i + 1]) fixturePath = args[++i]
    else if (args[i] === '--runs' && args[i + 1]) runs = Math.max(1, Number(args[++i]) || 5)
    else {
      io.err(`error: unknown argument "${args[i]}"\n`)
      return 2
    }
  }
  if (!fs.existsSync(fixturePath)) {
    io.err(`file not found: ${fixturePath}\n`)
    return 2
  }
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as ContextEvalFixture
  // One warm-up build so the embedding model's first load is not counted.
  if (fixture.tasks[0]) await deps.build({ taskId: fixture.tasks[0].taskId })
  io.out(formatContextEval(await runContextEval(fixture, deps, runs)))
  return 0
}
