import { describe, expect, it } from 'vitest'
import {
  cosineSimilarity,
  EmbeddingCache,
  findSimilar,
  normalizeContent,
  sweepSimilarity,
  toEmbeddingText
} from '../text-similarity'

const v = (...xs: number[]): Float32Array => Float32Array.from(xs)

describe('text-similarity primitives', () => {
  it('normalizeContent trims and collapses every whitespace run', () => {
    expect(normalizeContent('  a\t b\n\n c  ')).toBe('a b c')
  })

  it('toEmbeddingText splits snake_case and camelCase identifiers', () => {
    expect(toEmbeddingText('session_end calls inboxAdd')).toBe('session end calls inbox Add')
  })

  it('cosineSimilarity: 1 for the same direction, 0 orthogonal, 0 on a dims mismatch', () => {
    expect(cosineSimilarity(v(1, 2), v(2, 4))).toBeCloseTo(1)
    expect(cosineSimilarity(v(1, 0), v(0, 1))).toBe(0)
    expect(cosineSimilarity(v(1, 0), v(1, 0, 0))).toBe(0)
    expect(cosineSimilarity(v(0, 0), v(1, 0))).toBe(0)
  })

  it('sweepSimilarity counts FP at or above the cut and FN below it', () => {
    const pairs = [
      { similarity: 0.9, duplicate: true },
      { similarity: 0.6, duplicate: true },
      { similarity: 0.7, duplicate: false }
    ]
    expect(sweepSimilarity(pairs, [0.5, 0.75])).toEqual([
      { cut: 0.5, falsePositives: 1, falseNegatives: 0 },
      { cut: 0.75, falsePositives: 0, falseNegatives: 1 }
    ])
  })

  it('findSimilar keeps candidates at or above the threshold, most similar first', async () => {
    const vectors: Record<string, Float32Array> = {
      q: v(1, 0),
      a: v(1, 0),
      b: v(0.8, 0.6),
      c: v(0, 1)
    }
    const cache = new EmbeddingCache(async () => ({
      id: 't',
      dims: 2,
      embed: async (t: string) => vectors[t],
      embedBatch: async (ts: string[]) => ts.map((t) => vectors[t])
    }))
    const hits = await findSimilar(
      'q',
      [
        { id: 'B', kind: 'inbox', text: 'b' },
        { id: 'A', kind: 'task', text: 'a' },
        { id: 'C', kind: 'inbox', text: 'c' }
      ],
      cache,
      0.75
    )
    expect(hits).toEqual([
      { id: 'A', kind: 'task', similarity: 1 },
      { id: 'B', kind: 'inbox', similarity: 0.8 }
    ])
  })

  it('findSimilar answers [] when the provider cannot load', async () => {
    const cache = new EmbeddingCache(() => Promise.reject(new Error('boom')))
    expect(await findSimilar('q', [{ id: 'A', kind: 'inbox', text: 'a' }], cache)).toEqual([])
  })
})
