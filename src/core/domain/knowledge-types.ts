export type KnowledgeType =
  | 'spike'
  | 'decision'
  | 'postmortem'
  | 'learning'
  | 'evaluation'
  | 'feature'
  | 'code_ref'
  | 'gotcha'
  // TASK-3908 — entity nodes. The note types a DB accepts are ontology data
  // (ontology_types); this union names the ones code knows by name.
  | 'tech'
  | 'service'
  | 'concept'
export type KnowledgeScope = 'project' | 'cross'

export const KNOWLEDGE_TYPES: readonly KnowledgeType[] = [
  'spike',
  'decision',
  'postmortem',
  'learning',
  'evaluation',
  'feature',
  'code_ref',
  'gotcha',
  'tech',
  'service',
  'concept'
]

/** TASK-3908 — the shape a note type must have; whether it is known is the ontology's call. */
export const NOTE_TYPE_PATTERN = /^[a-z][a-z_]{1,30}$/

export const KNOWLEDGE_SCOPES: readonly KnowledgeScope[] = ['project', 'cross']

export interface KnowledgeRef {
  path: string
  commitSha: string
}

export type EffortBand = 'S' | 'M' | 'L' | 'XL'

export const EFFORT_BANDS: readonly EffortBand[] = ['S', 'M', 'L', 'XL']

export type FeatureStatus = 'planned' | 'in-progress' | 'shipped' | 'blocked'

export const FEATURE_STATUSES: readonly FeatureStatus[] = [
  'planned',
  'in-progress',
  'shipped',
  'blocked'
]

// Lifecycle status for NON-feature entries. A `decision` (ADR) or `spike` has its
// own lifecycle that has nothing to do with a feature's delivery state — an ADR is
// proposed/accepted/superseded, a spike is complete. Enforcing FEATURE_STATUSES on
// these types threw a hard FrontmatterParseError that made the whole entry
// unreadable via knowledge_get (7 entries were bricked this way; ADR-019, ADR-021,
// ADR-023-auto-safe, ADR-024 all carry `status: superseded`).
export type EntryStatus =
  | 'proposed'
  | 'accepted'
  | 'implemented'
  | 'superseded'
  | 'deprecated'
  | 'rejected'
  | 'complete'

export const ENTRY_STATUSES: readonly EntryStatus[] = [
  'proposed',
  'accepted',
  'implemented',
  'superseded',
  'deprecated',
  'rejected',
  'complete'
]

// `feature` nodes are validated against FEATURE_STATUSES; every other type against
// ENTRY_STATUSES. See validate() in knowledge-frontmatter.ts.
export type KnowledgeStatus = FeatureStatus | EntryStatus

// TASK-988: optional structured frontmatter for the first-class graph types.
// All fields are optional so the 5 original types (spike/decision/…) keep their
// existing two-line frontmatter unchanged. feature uses anchorTaskId /
// realizesTasks / inWorkspaces / effortBand / status; gotcha uses
// affectedFeatureId. The serializer only emits keys that are set.
export interface KnowledgeStructured {
  anchorTaskId?: string
  realizesTasks?: string[]
  inWorkspaces?: string[]
  effortBand?: EffortBand
  status?: KnowledgeStatus
  affectedFeatureId?: string
  /** TASK-2341 — gotcha: code_ref slugs it guards (→ GUARDS edges). */
  guardsCodeRefs?: string[]
  /** TASK-3906 — the slug of the note that replaced this one (set by knowledge_supersede). */
  supersededBy?: string
  /** TASK-3906 — decision (MADR): the options considered and rejected, one line each. */
  rejectedOptions?: string[]
}

export interface KnowledgeFrontmatter {
  type: KnowledgeType
  title: string
  projectId: string
  workspaceId?: string
  scope: KnowledgeScope
  refs: KnowledgeRef[]
  createdAt: string
  lastVerifiedAt: string
  structured?: KnowledgeStructured
}

export interface KnowledgeIndexRow {
  slug: string
  projectId: string
  workspaceId: string | null
  scope: KnowledgeScope
  type: KnowledgeType
  title: string
  filePath: string
  createdAt: string
  lastVerifiedAt: string
}

export interface KnowledgeRefStaleness {
  path: string
  commitSha: string
  commitsSince: number
}

/**
 * TASK-1785 — an entry's text with NO staleness attached.
 *
 * Deliberately not `Omit<KnowledgeEntry, 'staleness' | 'isStale'>` written
 * inline at each call site: the absence is the point, and it deserves a name a
 * reader can look up. Computing staleness costs a git subprocess per ref, so
 * callers that only need the text should say so in the type they ask for.
 */
export interface KnowledgeSource {
  slug: string
  frontmatter: KnowledgeFrontmatter
  body: string
  filePath: string
}

export interface KnowledgeEntry extends KnowledgeSource {
  staleness: KnowledgeRefStaleness[]
  /** Some ref has commits since its pin. */
  isStale: boolean
  /**
   * TASK-2369 — some ref's drift could not be counted (`commitsSince: -1`): an
   * unpinned ref, a SHA git does not know, or git failing to run. `isStale:
   * false` then means "no drift found", not "fresh".
   */
  stalenessUnknown: boolean
}

export interface KnowledgeListItem {
  slug: string
  projectId: string
  workspaceId: string | null
  scope: KnowledgeScope
  type: KnowledgeType
  title: string
  filePath: string
  createdAt: string
  lastVerifiedAt: string
}

export interface CreateKnowledgeRefInput {
  path: string
  commitSha?: string
}

export interface CreateKnowledgeInput {
  projectId: string
  workspaceId?: string
  type: KnowledgeType
  scope: KnowledgeScope
  title: string
  body: string
  refs: CreateKnowledgeRefInput[]
  slug?: string
  structured?: KnowledgeStructured
  /** TASK-3909 — write even when a near-duplicate exists (after reading the proposal). */
  allowDuplicate?: boolean
}

export interface RegisterExistingKnowledgeInput {
  filePath: string
  projectId: string
  workspaceId?: string
}

export interface UpdateKnowledgeInput {
  slug: string
  body?: string
  refs?: CreateKnowledgeRefInput[]
}

export interface KnowledgeListFilter {
  projectId?: string
  workspaceId?: string | null
  scope?: KnowledgeScope
  type?: KnowledgeType
}

export interface KnowledgeVerifyResult {
  slug: string
  refs: KnowledgeRefStaleness[]
  isStale: boolean
  stalenessUnknown: boolean
  lastVerifiedAt: string
}

export interface KnowledgeSearchHit extends KnowledgeListItem {
  /**
   * Nearest-chunk vector distance to the query, also for a hit the lexical leg
   * found (TASK-3253), so TASK-1622 can read it. `null` when the entry has no
   * vector yet — such a hit is still returned, marked `weak`. Results are
   * ordered by `score`, not by this.
   */
  distance: number | null
  /** TASK-3253 — Reciprocal Rank Fusion of the vector and lexical ranks. */
  score: number
  /** TASK-1622 — `distance` is past the swept no-match cut, or absent. Shown, never hidden. */
  weak: boolean
  /** TASK-3906 — replaced by a newer note (SUPERSEDES). Never in the first 5 places unless includeHistory. */
  superseded: boolean
  /**
   * TASK-1599 — leading prose of the entry body, so a result carries context
   * without a second fetch. Always a string; `''` when the body is empty or
   * the file could not be read.
   *
   * NOT a matched-term snippet. Search here is semantic (sqlite-vec +
   * embeddings), so a hit may share no literal term with the query — there is
   * no matched span to highlight, and callers must not imply one.
   */
  excerpt: string
}

/**
 * TASK-3259 — narrows a search to entries matching every field given. Applied
 * before the k-cut, so a filtered search still returns k hits when k matching
 * entries exist.
 */
export interface KnowledgeSearchFilter {
  projectId?: string
  /** TASK-3907 — entries of any of these projects (knowledge_context's organisation scope). */
  projectIds?: string[]
  /** TASK-3907 — false skips reading each hit's file for its excerpt (excerpt ''). */
  excerpts?: boolean
  type?: KnowledgeType
  scope?: KnowledgeScope
  /** TASK-3906 — rank superseded notes in their plain place (default: never in the first 5). */
  includeHistory?: boolean
  /**
   * TASK-3907 — after the top few hits, also serve the knowledge notes linked to
   * them by one current edge (a feature's gotchas, a gotcha's feature), each
   * right after the hit that led to it. For questions whose answer spans two
   * linked notes.
   */
  graphExpand?: boolean
}

/** TASK-3906 — input of knowledge_supersede: `newSlug` replaces `oldSlug`. */
export interface SupersedeKnowledgeInput {
  newSlug: string
  oldSlug: string
  source: 'session' | 'task' | 'user'
}

export interface SupersedeKnowledgeResult {
  newSlug: string
  oldSlug: string
  validFrom: string
  source: string
  /** Outgoing edges of the old note that were ended (valid_to set). */
  closedEdges: number
}

export interface KnowledgeSearchResult {
  enabled: boolean
  reason?: string
  providerId?: string
  results: KnowledgeSearchHit[]
  /**
   * TASK-1622 — true when nothing in `results` is a confident match: the
   * nearest vector is past the swept cut (`NO_MATCH_DISTANCE`). The results are
   * still the nearest entries; a client should call them "nearest", not
   * "results".
   */
  noConfidentMatch?: boolean
  /** TASK-1622 — the signals `noConfidentMatch` was decided from. */
  nearestDistance?: number | null
  lexicalMatches?: number
}
