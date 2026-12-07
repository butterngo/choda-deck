import type { KnowledgeLintInput, KnowledgeLintReport } from '../../core/domain/knowledge-lint'
import type { KnowledgeEvalIo } from './knowledge-eval-command'

// TASK-3909 — `choda-deck knowledge lint [--project <id>] [--skip-stale] [--json]`.
// Report only. Exit 0 always (a finding is information, not a failure) unless
// the arguments are wrong.

export function formatLint(r: KnowledgeLintReport, show = 10): string {
  const c = r.counts
  const lines = [
    `knowledge lint — ${r.projectId ?? 'all projects'}, ${r.notes} notes, ${r.tookMs} ms (report only, nothing written)`,
    `stale ${c.stale} · orphan ${c.orphan} · missing fields ${c.missingFields} · dangling edges ${c.danglingEdges} · near-duplicates ${c.nearDuplicates} · contradictory ${c.contradictory}`,
    `judge: ${r.judge.configured ? 'configured' : 'not configured'}, ${r.judge.candidates} same-subject decision pair(s) flagged, model calls: ${r.judge.modelCalls}`
  ]
  const section = (name: string, items: string[]): void => {
    if (items.length === 0) return
    lines.push(`${name}:`)
    for (const i of items.slice(0, show)) lines.push(`  - ${i}`)
    if (items.length > show) lines.push(`  … ${items.length - show} more`)
  }
  section('stale', r.stale)
  section('orphan', r.orphan)
  section(
    'missing fields',
    r.missingFields.map((m) => `${m.slug}: ${m.problems.join('; ')}`)
  )
  section(
    'dangling edges',
    r.danglingEdges.map((e) => `${e.fromId} ${e.edgeType} ${e.toId} (${e.problem})`)
  )
  section(
    'near-duplicates',
    r.nearDuplicates.map((p) => `${p.a} ~ ${p.b} (distance ${p.distance}, overlap ${p.overlap})`)
  )
  section(
    'contradictory',
    r.contradictory.map((p) => `${p.a} vs ${p.b} (distance ${p.distance}, ${p.verdict})`)
  )
  return lines.join('\n') + '\n'
}

export async function knowledgeLintCommand(
  args: string[],
  io: KnowledgeEvalIo,
  lint: (input: KnowledgeLintInput) => Promise<KnowledgeLintReport>
): Promise<number> {
  const input: KnowledgeLintInput = {}
  let json = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--project' && args[i + 1]) input.projectId = args[++i]
    else if (a === '--skip-stale') input.skipStale = true
    else if (a === '--json') json = true
    else {
      io.err(`error: unknown argument "${a}"\n`)
      return 2
    }
  }
  const r = await lint(input)
  io.out(json ? JSON.stringify(r, null, 2) + '\n' : formatLint(r))
  return 0
}
