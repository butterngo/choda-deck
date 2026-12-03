// TASK-3636 — pairwise text similarity by sentence-embedding cosine. Reused by
// inbox_add (similar open items and tasks) and by the inbox_list cluster
// grouping (TASK-3637), so nothing here knows about inbox rows or tasks.

import type { EmbeddingProvider } from '../embedding/embedding-provider.interface'
import { EmbeddingProviderUnavailableError } from '../embedding/embedding-provider.interface'

// Swept 2026-12-03 with the gated eval in __tests__/text-similarity-eval.test.ts
// (CHODA_EMBEDDING_EVAL=1) over __tests__/fixtures/similarity-pairs.json: 33
// non-duplicate pairs written in choda-deck's own vocabulary (same subsystem,
// different change) and 8 paraphrase pairs, local-minilm-l6-v2-q8, identifiers
// split by toEmbeddingText.
//   cut 0.50  FP 7  FN 1
//   cut 0.60  FP 3  FN 1
//   cut 0.65  FP 3  FN 2
//   cut 0.70  FP 1  FN 4
//   cut 0.72  FP 0  FN 4
//   cut 0.75  FP 0  FN 4   <- chosen
//   cut 0.80  FP 0  FN 4
// FP = non-duplicate pair at or above the cut, FN = paraphrase pair below it.
// The clean band is 0.715..0.801 (highest non-duplicate 0.714, a session_end /
// session_start pair; lowest paraphrase still caught 0.801); 0.75 sits mid-band.
// The model separates poorly below it: half the paraphrases (0.46..0.69) are
// missed, and lowering the cut to catch them lets 3+ same-subsystem pairs in.
// A missed paraphrase costs a later triage read; a false hit is noise on every
// inbox_add. Re-sweep when the set or the embedding model changes.
export const SIMILARITY_THRESHOLD = 0.75

/** Trimmed, every whitespace run collapsed to one space — the exact-duplicate key. */
export function normalizeContent(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * What the model reads: identifiers split into words (`session_end` → `session end`,
 * `inboxAdd` → `inbox Add`). MiniLM's word pieces for a snake_case name share
 * little with the plain words a paraphrase uses.
 */
export function toEmbeddingText(text: string): string {
  return normalizeContent(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_]+/g, ' '))
}

/** Cosine of two vectors; 0 when either has zero length or the dims differ. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}

/**
 * Embeds texts through the provider, keeping vectors in memory by text so a
 * second inbox_add does not re-embed every open item. Answers null when the
 * provider is unavailable (noop, model not installed): callers then report no
 * similar items instead of failing the write.
 */
export class EmbeddingCache {
  private readonly vectors = new Map<string, Float32Array>()

  constructor(
    private readonly provider: () => Promise<EmbeddingProvider>,
    private readonly maxEntries = 5000
  ) {}

  async embedAll(texts: string[]): Promise<Float32Array[] | null> {
    let provider: EmbeddingProvider
    try {
      provider = await this.provider()
    } catch (err) {
      reportUnavailable(err)
      return null
    }
    const keyOf = (t: string): string => `${provider.id}\u0000${normalizeContent(t)}`
    const missing = [...new Set(texts.map(normalizeContent))].filter(
      (t) => !this.vectors.has(`${provider.id}\u0000${t}`)
    )
    if (missing.length > 0) {
      let fresh: Float32Array[]
      try {
        fresh = await provider.embedBatch(missing.map(toEmbeddingText))
      } catch (err) {
        reportUnavailable(err)
        return null
      }
      missing.forEach((t, i) => this.remember(`${provider.id}\u0000${t}`, fresh[i]))
    }
    return texts.map((t) => this.vectors.get(keyOf(t))!)
  }

  private remember(key: string, vector: Float32Array): void {
    if (this.vectors.size >= this.maxEntries) {
      const oldest = this.vectors.keys().next().value
      if (oldest !== undefined) this.vectors.delete(oldest)
    }
    this.vectors.set(key, vector)
  }
}

function reportUnavailable(err: unknown): void {
  // The noop provider is a configured state, not a fault: stay quiet for it.
  if (err instanceof EmbeddingProviderUnavailableError) return
  console.warn('[choda-deck] similarity skipped, embedding failed:', (err as Error).message)
}

export interface SimilarityCandidate<K extends string = string> {
  id: string
  kind: K
  text: string
}

export interface SimilarHit<K extends string = string> {
  id: string
  kind: K
  similarity: number
}

/**
 * Candidates whose cosine with the query is at least the threshold, most
 * similar first. Pairwise only — nothing is merged. [] when embedding is
 * unavailable.
 */
export async function findSimilar<K extends string>(
  query: string,
  candidates: SimilarityCandidate<K>[],
  cache: EmbeddingCache,
  threshold: number = SIMILARITY_THRESHOLD
): Promise<SimilarHit<K>[]> {
  if (candidates.length === 0) return []
  const vectors = await cache.embedAll([query, ...candidates.map((c) => c.text)])
  if (!vectors) return []
  const [q, ...rest] = vectors
  const hits: SimilarHit<K>[] = []
  candidates.forEach((c, i) => {
    const similarity = cosineSimilarity(q, rest[i])
    if (similarity >= threshold) {
      hits.push({ id: c.id, kind: c.kind, similarity: Math.round(similarity * 1000) / 1000 })
    }
  })
  return hits.sort((a, b) => b.similarity - a.similarity)
}

export interface LabelledSimilarity {
  similarity: number
  duplicate: boolean
}

export interface SimilaritySweepLine {
  cut: number
  falsePositives: number
  falseNegatives: number
}

/** For each cut: non-duplicate pairs at or above it (FP), duplicate pairs below it (FN). */
export function sweepSimilarity(
  pairs: LabelledSimilarity[],
  cuts: number[]
): SimilaritySweepLine[] {
  return cuts.map((cut) => ({
    cut,
    falsePositives: pairs.filter((p) => !p.duplicate && p.similarity >= cut).length,
    falseNegatives: pairs.filter((p) => p.duplicate && p.similarity < cut).length
  }))
}
