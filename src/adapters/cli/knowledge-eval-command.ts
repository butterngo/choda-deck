import * as fs from 'fs'
import * as path from 'path'
import {
  formatReport,
  runEval,
  validateFixture,
  type EvalFixture,
  type EvalPerturb,
  type EvalSearch,
  type EvalSourceLookup
} from '../../core/domain/knowledge-eval/retrieval-eval'
import {
  sweepCuts,
  type RelevanceSignals,
  type SweepRow
} from '../../core/domain/embedding/relevance'

// TASK-3252 — `choda-deck knowledge eval`. Scores the live knowledge_search
// against a labelled query set. The fixture names real slugs, so it is
// validated against the store before a single query runs: a fixture that has
// drifted from the store would report a regression that is not one.
//
// Exit codes: 0 report printed · 1 fixture invalid or search disabled ·
// 2 usage error or missing file.

export const DEFAULT_FIXTURE = path.join('docs', 'knowledge-eval', 'live-queries.json')

export const KNOWLEDGE_HELP = `knowledge eval [--fixture <path>] [--perturb reverse] [--sweep]
  Run the labelled query set through knowledge_search and print recall@1,
  recall@5 and MRR@10 per class, plus the distance profile of each class.
  --fixture   query set (default ${DEFAULT_FIXTURE}, relative to cwd)
  --perturb   reverse = reverse every result list; MRR must drop (proves the
              harness can fail)
  --graph-expand  follow one edge from the top hits (knowledge_search graphExpand)
  --sweep     print each query's no-match signals and the false-positive /
              false-negative count of every cut (TASK-1622)
knowledge context-eval [--fixture <path>] [--runs N]
  Replay historical tasks through knowledge_context (TASK-3907) as of each
  task's creation, without the cited answer, and print hit x/n, pack tokens
  and p95 latency (fixture default docs/knowledge-eval/context-tasks.json).
knowledge ontology [--orgs personal,jsp]
  Check every current edge against the ontology (TASK-3908): list the
  (fromType, edge, toType) triples it does not allow. Read-only. Exits 1 when
  any edge violates it.
knowledge replay prep|score|report|clean ...
  A/B replay of a historical task with the brain on and off (TASK-3910):
  prep --task T --commit C --mode on|off --dir D [--repo R] checks out C^ in D
  and writes D.prompt.md; an agent then works in D; score --dir D
  [--tool-uses N --tokens N --duration-ms N] runs the real fix's tests;
  report prints the on/off table and the keep/turn-off decision.
knowledge lint [--project <id>] [--skip-stale] [--json]
  Report stale, orphan, missing-field, dangling-edge, near-duplicate and
  possibly contradictory notes (TASK-3909). Report only: writes nothing.
knowledge backfill
  Embed every knowledge row whose vector is missing, from another provider,
  or from text that no longer matches its file. Rows whose file is gone are
  listed as orphans and left alone.
knowledge check [--json]
  Report, without writing anything, the rows whose file is gone, whose file's
  frontmatter does not parse, and whose vectors no longer match the file.
  Exits 1 when any list is non-empty (TASK-3267).
`

export interface KnowledgeEvalIo {
  out: (s: string) => void
  err: (s: string) => void
}

export interface KnowledgeEvalDeps {
  search: EvalSearch
  lookup: EvalSourceLookup
  /** Non-null = search is disabled; the reason is printed and the run fails. */
  disabledReason: () => Promise<string | null>
  /** TASK-1622 — the no-match signals of one query, for `--sweep`. */
  signals?: (query: string) => Promise<RelevanceSignals>
}

// TASK-1622 — the no-match cuts `--sweep` tries: every 0.01 over the range the
// nearest distances of this store fall in (0.92-1.29 on 2026-11-12).
const SWEEP_CUTS = Array.from({ length: 51 }, (_, i) => Math.round((0.85 + i * 0.01) * 100) / 100)

export function formatSweep(rows: SweepRow[]): string {
  const lines = ['query       should  nearest  lexical']
  for (const r of rows) {
    const d = r.signals.nearestDistance
    lines.push(
      `${r.id.padEnd(11)} ${(r.shouldMatch ? 'match' : 'miss').padEnd(6)}  ${d === null ? '    -' : d.toFixed(3)}    ${r.signals.lexicalMatches}`
    )
  }
  lines.push('', 'rule                  cut    FP  FN')
  for (const l of sweepCuts(rows, SWEEP_CUTS)) {
    lines.push(
      `${l.rule.padEnd(20)}  ${l.cut.toFixed(2)}  ${String(l.falsePositives).padStart(3)} ${String(l.falseNegatives).padStart(3)}`
    )
  }
  return lines.join('\n') + '\n'
}

export async function knowledgeEvalCommand(
  args: string[],
  io: KnowledgeEvalIo,
  deps: KnowledgeEvalDeps
): Promise<number> {
  let fixturePath = DEFAULT_FIXTURE
  let perturb: EvalPerturb = 'none'
  let sweep = false
  let graphExpand = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--sweep') sweep = true
    else if (a === '--graph-expand') graphExpand = true
    else if (a === '--fixture' && args[i + 1]) fixturePath = args[++i]
    else if (a === '--perturb' && args[i + 1] === 'reverse') {
      perturb = 'reverse'
      i++
    } else {
      io.err(`error: unknown argument "${a}"\n\n${KNOWLEDGE_HELP}`)
      return 2
    }
  }
  if (!fs.existsSync(fixturePath)) {
    io.err(`file not found: ${fixturePath}\n`)
    return 2
  }
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as EvalFixture

  const errors = await validateFixture(fixture, deps.lookup)
  if (errors.length > 0) {
    io.err(`fixture invalid (${errors.length}):\n${errors.map((e) => `  ${e}`).join('\n')}\n`)
    return 1
  }
  const disabled = await deps.disabledReason()
  if (disabled) {
    io.err(`knowledge_search is disabled: ${disabled}\n`)
    return 1
  }
  if (sweep) {
    if (!deps.signals) {
      io.err('--sweep needs a search that reports its no-match signals\n')
      return 2
    }
    const rows: SweepRow[] = []
    for (const q of fixture.queries) {
      rows.push({
        id: q.id,
        shouldMatch: q.class !== 'nonsense',
        signals: await deps.signals(q.query)
      })
    }
    io.out(formatSweep(rows))
    return 0
  }
  const search: EvalSearch = graphExpand
    ? (query, k) => deps.search(query, k, { graphExpand: true })
    : deps.search
  if (graphExpand) io.out('mode: graph-expand (TASK-3907)\n')
  io.out(formatReport(await runEval(fixture, search, perturb)))
  return 0
}

export async function dispatchKnowledge(sub: string | undefined, args: string[]): Promise<number> {
  const io: KnowledgeEvalIo = {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s)
  }
  if (sub === 'backfill') {
    const { knowledgeBackfillCommand } = await import('./knowledge-backfill-command')
    return knowledgeBackfillCommand(io)
  }
  if (sub === 'check') {
    const { knowledgeCheckCommand } = await import('./knowledge-check-command')
    return knowledgeCheckCommand(args, io)
  }
  if (sub === 'replay') {
    const { knowledgeReplayCommand } = await import('./knowledge-replay-command')
    return knowledgeReplayCommand(args, io, async () => {
      const { createCliServices } = await import('./service-factory')
      const { svc } = await createCliServices()
      return {
        task: async (id) => {
          const t = await svc.getTask(id)
          return t ? { title: t.title, body: t.body ?? '', createdAt: t.createdAt } : null
        },
        notes: async () =>
          (await svc.listKnowledge({})).map((n) => ({ slug: n.slug, title: n.title })),
        pack: async (taskId, asOf) =>
          (
            await svc.getKnowledgeContext({
              taskId,
              asOf,
              excludeCitations: true,
              useTouches: false
            })
          ).items,
        noteBody: async (slug) =>
          (await svc.readKnowledgeSource(slug).catch(() => null))?.body ?? null,
        close: () => svc.close()
      }
    })
  }
  if (sub === 'lint') {
    const { knowledgeLintCommand } = await import('./knowledge-lint-command')
    const { createCliServices } = await import('./service-factory')
    const { svc } = await createCliServices()
    try {
      return await knowledgeLintCommand(args, io, (input) => svc.lintKnowledge(input))
    } finally {
      await svc.close()
    }
  }
  if (sub === 'ontology') {
    const { knowledgeOntologyCommand } = await import('./knowledge-ontology-command')
    return knowledgeOntologyCommand(args, io)
  }
  if (sub === 'context-eval') {
    const { knowledgeContextEvalCommand } = await import('./knowledge-context-eval-command')
    const { createCliServices } = await import('./service-factory')
    const { svc } = await createCliServices()
    try {
      return await knowledgeContextEvalCommand(args, io, {
        build: (input) => svc.getKnowledgeContext(input),
        createdAt: async (id) => (await svc.getTask(id))?.createdAt ?? null
      })
    } finally {
      await svc.close()
    }
  }
  if (sub !== 'eval') {
    io.err(
      `error: unknown knowledge subcommand "${sub ?? ''}" — use "knowledge eval", "knowledge backfill" or "knowledge check"\n\n${KNOWLEDGE_HELP}`
    )
    return 2
  }
  const { createCliServices } = await import('./service-factory')
  const { svc } = await createCliServices()
  try {
    return await knowledgeEvalCommand(args, io, {
      search: async (query, k, opts) => {
        const r = await svc.searchKnowledge(query, k, { graphExpand: opts?.graphExpand })
        return r.results.map((h) => ({ slug: h.slug, distance: h.distance }))
      },
      lookup: async (slug) => {
        const src = await svc.readKnowledgeSource(slug)
        return src ? { title: src.frontmatter.title, body: src.body } : null
      },
      disabledReason: async () => {
        const r = await svc.searchKnowledge('probe', 1)
        return r.enabled ? null : (r.reason ?? 'unknown')
      },
      signals: async (query) => {
        const r = await svc.searchKnowledge(query, 10)
        return { nearestDistance: r.nearestDistance ?? null, lexicalMatches: r.lexicalMatches ?? 0 }
      }
    })
  } finally {
    await svc.close()
  }
}
