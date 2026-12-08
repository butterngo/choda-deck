import { describe, expect, it } from 'vitest'
import {
  formatContextEval,
  formatJudged,
  judge,
  p95,
  runContextEval,
  runJudgedEval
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
})
