import { describe, expect, it } from 'vitest'
import {
  buildPrompt,
  decide,
  formatReplayReport,
  parseVitestSummary,
  stripCitations,
  summarize,
  type ReplayResult
} from './knowledge-replay-command'

const row = (
  taskId: string,
  mode: 'on' | 'off',
  pass: boolean,
  toolUses: number
): ReplayResult => ({
  taskId,
  commit: 'abc1234',
  mode,
  pass,
  testsPassed: pass ? 3 : 1,
  testsFailed: pass ? 0 : 2,
  filesChanged: 1,
  toolUses,
  tokens: 1000 * toolUses,
  durationMs: 60_000,
  served: mode === 'on' ? ['a-gotcha'] : [],
  scoredAt: 'x'
})

describe('knowledge replay (TASK-3910)', () => {
  it('strips the notes a task cites, slug and quoted title', () => {
    expect(
      stripCitations('see writing-header-columns-is-erased ("Header writes are erased") first', [
        { slug: 'writing-header-columns-is-erased', title: 'Header writes are erased' }
      ])
    ).toBe('see (a note) ("(a note)") first')
  })

  it('the on prompt adds only the pack; off has none', () => {
    const base = { taskId: 'TASK-1', title: 'Fix X', body: 'Do the thing.' }
    const off = buildPrompt({ ...base, mode: 'off', pack: [] })
    const on = buildPrompt({
      ...base,
      mode: 'on',
      pack: [
        {
          slug: 'g',
          type: 'gotcha',
          title: 'Trap',
          score: 0.9,
          reasons: ['search'],
          excerpt: 'short',
          body: 'full body'
        }
      ]
    })
    expect(on.startsWith(off.trimEnd())).toBe(true)
    expect(on).toContain('full body')
    expect(off).not.toContain('team brain')
  })

  it('every served note is listed even when the first body spends the budget', () => {
    const item = (slug: string, body: string) => ({
      slug,
      type: 'decision' as const,
      title: `Title ${slug}`,
      score: 0.8,
      reasons: ['search' as const],
      excerpt: `excerpt ${slug}`,
      body
    })
    const on = buildPrompt({
      taskId: 'TASK-1',
      title: 'Fix X',
      body: 'Do the thing.',
      mode: 'on',
      pack: [item('long-adr', 'x'.repeat(10_000)), item('second', 'second body')]
    })
    expect(on).toContain('### Title second')
    expect(on).toContain('excerpt second')
    expect(on).not.toContain('second body')
  })

  it('parses the vitest summary line', () => {
    expect(parseVitestSummary('\u001b[2m      Tests \u001b[22m 2 failed | 5 passed (7)')).toEqual({
      passed: 5,
      failed: 2
    })
    expect(parseVitestSummary('      Tests  4 passed (4)')).toEqual({ passed: 4, failed: 0 })
  })

  it('keeps only if not worse on pass rate and better on pass rate or steps', () => {
    const s = (rows: ReplayResult[]) => [summarize(rows, 'on'), summarize(rows, 'off')] as const
    expect(decide(...s([row('T1', 'on', true, 10), row('T1', 'off', false, 10)])).keep).toBe(true)
    expect(decide(...s([row('T1', 'on', false, 5), row('T1', 'off', true, 20)])).keep).toBe(false)
    expect(decide(...s([row('T1', 'on', true, 8), row('T1', 'off', true, 12)]))).toEqual({
      keep: true,
      why: 'same pass rate, fewer steps (8 vs 12 tool uses)'
    })
    expect(decide(...s([row('T1', 'on', true, 12), row('T1', 'off', true, 12)])).keep).toBe(false)
    expect(decide(...s([row('T1', 'off', true, 12)])).keep).toBe(false)
  })

  it('the report lists each task off/on with commit, pass, steps, tokens, time', () => {
    const out = formatReplayReport([row('TASK-9', 'on', true, 8), row('TASK-9', 'off', true, 12)])
    expect(out).toContain('| TASK-9 | abc1234 | off | yes | 3/3 | 12 | 12000 | 60 s | - |')
    expect(out).toContain('| TASK-9 | abc1234 | on | yes | 3/3 | 8 | 8000 | 60 s | a-gotcha |')
    expect(out).toContain('knowledge_context pack: KEEP')
  })
})
