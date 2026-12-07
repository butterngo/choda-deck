// TASK-3909 (goal TASK-3904, company brain phase 4) — near-duplicate detection,
// shared by capture (knowledge_create refuses a duplicate and names the note to
// update or supersede instead) and knowledge_lint (lists existing pairs).
//
// Two signals must agree: the embedding distance between the notes' first
// chunks, and the word overlap of their texts (Jaccard over lowercase words of
// 3+ letters and numbers). A pair close on both is a duplicate; a pair close on
// one, or loosely close on both, is ambiguous — only then may a model judge.
// Short texts (< DUP_MIN_TOKENS distinct words) are never judged duplicates by
// rule: too little text to tell a duplicate from a sibling.

/** L2 between unit vectors: 0.45 ≈ cosine 0.90. */
export const DUP_DISTANCE = 0.45
export const DUP_JACCARD = 0.6
/** 0.65 ≈ cosine 0.79. */
export const AMBIGUOUS_DISTANCE = 0.65
export const AMBIGUOUS_JACCARD = 0.35
export const DUP_MIN_TOKENS = 8

export type DuplicateVerdict = 'duplicate' | 'ambiguous' | 'distinct'

export function textTokens(s: string): Set<string> {
  const out = new Set<string>()
  for (const w of s.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 3 || /^\d+$/.test(w)) out.add(w)
  }
  return out
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0
  let inter = 0
  for (const w of a) if (b.has(w)) inter++
  return inter / (a.size + b.size - inter)
}

export function classifyPair(
  distance: number | null,
  overlap: number,
  tokens: number
): DuplicateVerdict {
  const d = distance ?? Number.POSITIVE_INFINITY
  if (tokens < DUP_MIN_TOKENS) return 'distinct'
  if (d <= DUP_DISTANCE && overlap >= DUP_JACCARD) return 'duplicate'
  if (
    (d <= AMBIGUOUS_DISTANCE && overlap >= AMBIGUOUS_JACCARD) ||
    (d <= DUP_DISTANCE && overlap >= AMBIGUOUS_JACCARD / 2) ||
    overlap >= DUP_JACCARD
  ) {
    return 'ambiguous'
  }
  return 'distinct'
}

export interface NoteText {
  slug?: string
  title: string
  body: string
}

/** A model asked one bounded question; only ever called on pairs the rules flagged. */
export interface KnowledgeJudge {
  /** Is `candidate` the same note as `existing` (an update of it, not a new fact)? */
  sameNote(candidate: NoteText, existing: NoteText): Promise<boolean>
  /** Do two current decisions on the same subject contradict each other? */
  contradicts(a: NoteText, b: NoteText): Promise<boolean>
}

export interface DuplicateMatch {
  slug: string
  title: string
  distance: number | null
  overlap: number
  verdict: DuplicateVerdict
  /** True when a judge confirmed an ambiguous pair. */
  judged?: boolean
}
