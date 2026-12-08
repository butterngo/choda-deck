import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from 'vitest'
import {
  formatContextEval,
  formatJudged,
  judge,
  p95,
  runContextEval,
  runJudgedEval,
  summarizeJudged,
  validateJudgedSet,
  type ContextEvalFixture,
  type JudgedRow
} from './knowledge-context-eval-command'
import type { KnowledgeContextInput } from '../../core/domain/knowledge-context'

describe('knowledge context-eval (TASK-3907)', () => {
  it('replays each task without its answer key and scores hit, rank, tokens and latency', async () => {
    const seen: KnowledgeContextInput[] = []
    const r = await runContextEval(
      {
        tasks: [
          { taskId: 'TASK-1', expect: 'g1' },
          { taskId: 'TASK-2', expect: 'g2' }
        ]
      },
      {
        createdAt: async (id) => (id === 'TASK-1' ? '2026-01-01T00:00:00Z' : null),
        build: async (input) => {
          seen.push(input)
          const items =
            input.taskId === 'TASK-1'
              ? [
                  {
                    slug: 'x',
                    type: 'gotcha' as const,
                    title: 'x',
                    score: 0.9,
                    reasons: [],
                    excerpt: ''
                  },
                  {
                    slug: 'g1',
                    type: 'gotcha' as const,
                    title: 'g1',
                    score: 0.8,
                    reasons: [],
                    excerpt: ''
                  }
                ]
              : []
          return {
            taskId: input.taskId ?? null,
            items,
            tokens: 100,
            candidates: 2,
            tookMs: 1,
            searchMs: 1
          }
        }
      },
      2
    )
    expect(seen[0]).toMatchObject({
      taskId: 'TASK-1',
      asOf: '2026-01-01T00:00:00Z',
      excludeCitations: true,
      useTouches: false
    })
    expect(r.rows.map((x) => [x.taskId, x.hit, x.rank, x.ms.length])).toEqual([
      ['TASK-1', true, 2, 2],
      ['TASK-2', false, null, 2]
    ])
    expect(formatContextEval(r)).toContain('pack holds the known gotcha: 1/2')
  })

  it('judges a replay pack: help, buried, miss, noise, abstain (TASK-3910)', async () => {
    expect(judge({ taskId: 'T', helpful: ['g'] }, ['g', 'x'])).toBe('help')
    expect(judge({ taskId: 'T', helpful: ['g'] }, ['x', 'g'])).toBe('help-buried')
    expect(judge({ taskId: 'T', helpful: ['g'] }, ['x'])).toBe('miss')
    expect(judge({ taskId: 'T', helpful: [] }, ['x'])).toBe('noise')
    expect(judge({ taskId: 'T', helpful: [] }, [])).toBe('abstain-ok')
    const item = (slug: string) => ({
      slug,
      type: 'gotcha' as const,
      title: slug,
      score: 0.8,
      reasons: [],
      excerpt: ''
    })
    const seen: KnowledgeContextInput[] = []
    const rows = await runJudgedEval(
      [
        { taskId: 'TASK-1', helpful: [], misleading: ['bad'] },
        { taskId: 'TASK-2', helpful: ['g'] }
      ],
      {
        createdAt: async () => '2026-01-01T00:00:00Z',
        build: async (input) => {
          seen.push(input)
          return {
            taskId: input.taskId ?? null,
            items: input.taskId === 'TASK-1' ? [item('bad')] : [item('g')],
            tokens: 50,
            candidates: 1,
            tookMs: 1,
            searchMs: 1
          }
        }
      }
    )
    expect(seen[0]).toMatchObject({ asOf: '2026-01-01T00:00:00Z', excludeCitations: true, explain: true })
    expect(rows.map((r) => [r.verdict, r.misleadingServed.length])).toEqual([
      ['noise', 1],
      ['help', 0]
    ])
    const out = formatJudged(rows, false)
    expect(out).toContain('pack is pure noise (nothing useful existed, something served): 1/1')
    expect(out).toContain('precision (helpful / served notes): 1/2')
  })

  it('p95 picks the value at the 95th percentile', () => {
    expect(p95(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19)
    expect(p95([5])).toBe(5)
  })

  it('reports help, noise, abstain and precision separately for dev and held-out (TASK-3911)', () => {
    const row = (taskId: string, split: 'dev' | 'heldout', verdict: JudgedRow['verdict'], served: string[], helpful: string[]): JudgedRow => ({
      taskId,
      split,
      verdict,
      served,
      helpfulServed: served.filter((s) => helpful.includes(s)),
      misleadingServed: [],
      noise: served.filter((s) => !helpful.includes(s)).length,
      tokens: 10,
      trace: undefined
    })
    const rows = [
      row('D1', 'dev', 'help', ['g'], ['g']),
      row('D2', 'dev', 'abstain-ok', [], []),
      row('H1', 'heldout', 'miss', ['x'], ['g']),
      row('H2', 'heldout', 'noise', ['y', 'z'], []),
      row('H3', 'heldout', 'abstain-ok', [], [])
    ]
    expect(summarizeJudged(rows.filter((r) => r.split === 'heldout'))).toMatchObject({
      tasks: 3,
      withHelp: 1,
      help: 0,
      miss: 1,
      nothing: 2,
      noise: 1,
      abstain: 1,
      served: 3,
      helpfulServed: 0
    })
    const out = formatJudged(rows, false)
    const line = (split: string): string => out.split('\n').find((l) => l.startsWith(split)) ?? ''
    expect(line('dev ').split(/\s+/)).toEqual(['dev', '2', '1/1', '0', '0', '0/1', '1/1', '1/1', '0'])
    expect(line('heldout').split(/\s+/)).toEqual(['heldout', '3', '0/1', '0', '1', '1/2', '1/2', '0/3', '0'])
    // Totals are unchanged by the split.
    expect(out).toContain('precision (helpful / served notes): 1/4')
    // A fixture with no split prints no split table.
    expect(formatJudged(rows.map((r) => ({ ...r, split: undefined })), false)).not.toContain('heldout')
  })

  it('validateJudgedSet names every task without a split, fix commit or reason', () => {
    expect(
      validateJudgedSet([
        { taskId: 'T1', split: 'dev', fixCommit: 'abc1234', helpful: [], why: 'w' },
        { taskId: 'T1', split: 'dev', fixCommit: 'abc1234', helpful: [], why: 'w' },
        { taskId: 'T2', helpful: ['g'] }
      ])
    ).toEqual([
      'T1: listed twice',
      'T2: split must be dev or heldout',
      'T2: fixCommit missing',
      'T2: why missing'
    ])
  })
})

// TASK-3911 AC-1/AC-2 — the checked-in judged set itself.
describe('docs/knowledge-eval/judged-set.json (TASK-3911)', () => {
  const dir = path.resolve(__dirname, '../../../docs/knowledge-eval')
  const read = (f: string): ContextEvalFixture => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
  const judged = read('judged-set.json').judged ?? []

  it('has at least 20 tasks, 8 helpful and 8 nothing, each with its fix commit, reason and split', () => {
    expect(validateJudgedSet(judged)).toEqual([])
    expect(judged.length).toBeGreaterThanOrEqual(20)
    expect(judged.filter((t) => t.helpful.length > 0).length).toBeGreaterThanOrEqual(8)
    expect(judged.filter((t) => t.helpful.length === 0).length).toBeGreaterThanOrEqual(8)
  })

  it('holds out about half, and no held-out task was in a set F1 was designed on', () => {
    const held = judged.filter((t) => t.split === 'heldout')
    expect(held.length * 2).toBeGreaterThanOrEqual(judged.length - 1)
    expect(held.filter((t) => t.helpful.length > 0).length).toBeGreaterThanOrEqual(4)
    expect(held.filter((t) => t.helpful.length === 0).length).toBeGreaterThanOrEqual(4)
    const seen = new Set([
      ...(read('replay-judged.json').judged ?? []).map((t) => t.taskId),
      ...read('context-tasks.json').tasks.map((t) => t.taskId)
    ])
    expect(held.filter((t) => seen.has(t.taskId)).map((t) => t.taskId)).toEqual([])
  })
})
