import * as fs from 'fs'
import * as path from 'path'
import type { ProjectRow } from './repositories/project-repository'
import type { WorkspaceRow } from './repositories/workspace-repository'
import type { GitOps } from './knowledge-git'
import { GitOpsImpl } from './knowledge-git'
import { parseFrontmatter, serializeFrontmatter } from './knowledge-frontmatter'
import { KNOWLEDGE_TYPES, KNOWLEDGE_SCOPES } from './knowledge-types'
import type { NoteFields } from './ontology'
import {
  DUP_MIN_TOKENS,
  classifyPair,
  jaccard,
  textTokens,
  type DuplicateMatch,
  type KnowledgeJudge
} from './knowledge-dedup'
import { isLikelyWorktreePath } from '../worktree-path'
import { embeddingChunks, embeddingTextHash } from './embedding/embedding-backfill'
import { rrfFuse } from './embedding/lexical-index'
import { NO_MATCH_DISTANCE, hasConfidentMatch } from './embedding/relevance'
import type {
  CreateKnowledgeInput,
  KnowledgeEntry,
  KnowledgeSource,
  KnowledgeFrontmatter,
  KnowledgeIndexRow,
  KnowledgeListFilter,
  KnowledgeListItem,
  KnowledgeRef,
  KnowledgeRefStaleness,
  KnowledgeSearchFilter,
  KnowledgeSearchResult,
  KnowledgeVerifyResult,
  RegisterExistingKnowledgeInput,
  SupersedeKnowledgeInput,
  SupersedeKnowledgeResult,
  UpdateKnowledgeInput
} from './knowledge-types'
import type { KnowledgeOperations } from './interfaces/knowledge-operations.interface'
import type { EmbeddingProvider } from './embedding/embedding-provider.interface'
import type { EdgeMeta, RelationType } from './task-types'

// TASK-1599 — cap for search-result excerpts. Long enough for two rendered
// lines in the companion, short enough that a 50-hit response stays small.
const EXCERPT_MAX_CHARS = 240

type Awaitable<T> = T | Promise<T>

/**
 * Narrow ports the knowledge service depends on. SQLite repos satisfy them
 * via their synchronous returns (a `T` is assignable to `T | Promise<T>`);
 * the Postgres repos satisfy them with native `Promise<T>` returns. Same
 * pattern as `QueueLifecycleService` ports (slice 19) — keeps the ports
 * service-local so a different consumer can define a narrower slice.
 */
export interface KnowledgeIndexPort {
  upsert(row: KnowledgeIndexRow): Awaitable<void>
  get(slug: string): Awaitable<KnowledgeIndexRow | null>
  list(filter?: KnowledgeListFilter): Awaitable<KnowledgeIndexRow[]>
  updateLastVerified(slug: string, lastVerifiedAt: string): Awaitable<void>
  delete(slug: string): Awaitable<void>
}

export interface KnowledgeProjectPort {
  get(id: string): Awaitable<ProjectRow | null>
}

export interface KnowledgeWorkspacePort {
  get(id: string): Awaitable<WorkspaceRow | null>
}

/**
 * TASK-992 — write-path edge sync. When a feature/gotcha entry is created with
 * structured frontmatter, derive its ADR-NNN graph edges (REALIZES / IN / ABOUT)
 * so the relationships table tracks new entries without a migration re-run. The
 * SQLite `RelationshipRepository.add` (INSERT OR IGNORE) satisfies this; the port
 * is optional so the stdio-only graph stays absent from the PG knowledge path.
 */
export interface KnowledgeEdgePort {
  add(fromId: string, toId: string, type: RelationType, meta?: EdgeMeta): Awaitable<void>
  /** TASK-3906 — optional: backends without edge validity cannot supersede or hide history. */
  closeOutgoing?(fromId: string, validTo: string): Awaitable<number>
  supersededIds?(): Awaitable<Set<string>>
  getNeighborhood?(
    nodeId: string,
    depth: number,
    types?: RelationType[]
  ): Awaitable<{ nodeId: string }[]>
  getFrom?(fromId: string, type?: RelationType): Awaitable<{ toId: string }[]>
}

/**
 * Slug-keyed embedding store contract (slice 20b). Drops `rowid` from search
 * hits — pgvector has no implicit rowid, and `KnowledgeService` only ever
 * read `slug` / `distance` / `providerId` off the hits. The sqlite-vec
 * `EmbeddingStore` satisfies this via its `upsertBySlug` / `deleteBySlug`
 * wrappers; `PgVectorEmbeddingStore` satisfies it natively.
 */
export interface EmbeddingSearchHitNarrow {
  slug: string
  distance: number
  providerId: string
}

export interface EmbeddingStorePort {
  isEnabled(): boolean
  upsertBySlug(
    slug: string,
    providerId: string,
    dims: number,
    vectors: Float32Array[],
    textHash?: string | null
  ): Awaitable<void>
  deleteBySlug(slug: string): Awaitable<void>
  search(
    query: Float32Array,
    k: number,
    filter?: KnowledgeSearchFilter
  ): Awaitable<EmbeddingSearchHitNarrow[]>
  distancesFor(query: Float32Array, slugs: string[]): Awaitable<Map<string, number>>
}

/** TASK-3253 — the lexical leg. `KnowledgeLexicalIndex` satisfies it. */
export interface KnowledgeLexicalPort {
  upsert(slug: string, title: string, body: string): Awaitable<void>
  delete(slug: string): Awaitable<void>
  search(query: string, k: number, filter?: KnowledgeSearchFilter): Awaitable<string[]>
}

// How deep each leg is read before fusion. Both legs are exact scans of a
// store of ~1k entries, so depth costs little; it only has to exceed any k a
// caller asks for (knowledge_search caps topK at 50).
const FUSION_DEPTH = 50

// The lexical leg is precise at its top (an exact identifier) and noisy below
// it (an OR over every prose word matches half the store), so it contributes
// only its top LEXICAL_DEPTH hits, at LEXICAL_WEIGHT of the vector leg's RRF
// weight. Swept 2026-11-12 on the TASK-3252 eval set, goal snapshot with
// chunked q8 vectors (identifier / paraphrase recall@5):
//   weight 1,  depth 50  1.000 / 0.833   <- the unweighted fusion
//   weight 1,  depth 3   1.000 / 0.833
//   weight 0.5, depth 5  0.833 / 0.833
//   weight 0.4-0.7, depth 2-3  0.833 / 0.917   <- plateau; vector-only is 0.750 / 0.917
//   any weight, depth 4+       paraphrase falls to 0.833 or lower
// Chosen from the middle of the plateau. A stopword filter on the FTS query
// changed nothing and was dropped. 24 labelled queries is a small set:
// re-sweep when it grows.
const LEXICAL_WEIGHT = 0.5
const LEXICAL_DEPTH = 3

/** TASK-3907 — how many top hits graphExpand follows, and over which edges. */
const EXPAND_SEEDS = 3
const EXPAND_PER_SEED = 1
const EXPAND_EDGE_TYPES: RelationType[] = ['ABOUT', 'DECIDED_BY', 'USES_TECH', 'INTEGRATES_WITH']

/** TASK-3906 — places a superseded note can never take in a default search. */
export const HISTORY_FLOOR = 5

/** Current entries keep their order and fill the first HISTORY_FLOOR places; history follows them. */
export function demoteHistory<T extends { slug: string }>(
  ranked: T[],
  isHistory: (slug: string) => boolean
): T[] {
  const current = ranked.filter((r) => !isHistory(r.slug))
  const history = ranked.filter((r) => isHistory(r.slug))
  return [...current.slice(0, HISTORY_FLOOR), ...history, ...current.slice(HISTORY_FLOOR)]
}

export class KnowledgeNotFoundError extends Error {
  constructor(slug: string) {
    super(`Knowledge entry not found: ${slug}`)
    this.name = 'KnowledgeNotFoundError'
  }
}

export class KnowledgeConflictError extends Error {
  constructor(slug: string, reason: string) {
    super(`Knowledge conflict for ${slug}: ${reason}`)
    this.name = 'KnowledgeConflictError'
  }
}

export class KnowledgeValidationError extends Error {
  constructor(message: string) {
    super(`Knowledge validation: ${message}`)
    this.name = 'KnowledgeValidationError'
  }
}

/**
 * TASK-3909 — knowledge_create found a note this one would duplicate. Carries
 * the proposal: update or supersede the existing note instead.
 */
export class KnowledgeDuplicateError extends Error {
  constructor(
    readonly existingSlug: string,
    readonly match: DuplicateMatch
  ) {
    super(
      `Knowledge duplicate: "${existingSlug}" already says this (distance ${match.distance === null ? '-' : match.distance.toFixed(3)}, word overlap ${match.overlap.toFixed(2)}${match.judged ? ', confirmed by the judge' : ''}). Update it with knowledge_update, or write the new note and retire the old one with knowledge_supersede; pass allowDuplicate: true to write it anyway.`
    )
    this.name = 'KnowledgeDuplicateError'
  }
}

export interface KnowledgeServiceDeps {
  knowledge: KnowledgeIndexPort
  projects: KnowledgeProjectPort
  workspaces?: KnowledgeWorkspacePort
  git?: GitOps
  contentRoot?: string
  now?: () => Date
  embeddingStore?: EmbeddingStorePort
  embeddingProvider?: () => Promise<EmbeddingProvider>
  edges?: KnowledgeEdgePort
  lexicalIndex?: KnowledgeLexicalPort
  /** TASK-3908 — note types and required fields as data. Without it, the built-in type list applies. */
  ontology?: KnowledgeOntologyPort
  /** TASK-3909 — asked only about ambiguous near-duplicates at capture. */
  judge?: Pick<KnowledgeJudge, 'sameNote'>
}

export interface KnowledgeOntologyPort {
  checkNote(type: string, fields: NoteFields): string[]
}

export class KnowledgeService implements KnowledgeOperations {
  private readonly knowledge: KnowledgeIndexPort
  private readonly projects: KnowledgeProjectPort
  private readonly workspaces: KnowledgeWorkspacePort | null
  private readonly git: GitOps
  private readonly contentRoot: string
  private readonly now: () => Date
  private readonly embeddingStore: EmbeddingStorePort | null
  private readonly embeddingProvider: (() => Promise<EmbeddingProvider>) | null
  private readonly edges: KnowledgeEdgePort | null
  private readonly lexicalIndex: KnowledgeLexicalPort | null
  private readonly ontology: KnowledgeOntologyPort | null
  private readonly judge: Pick<KnowledgeJudge, 'sameNote'> | null

  constructor(deps: KnowledgeServiceDeps) {
    this.knowledge = deps.knowledge
    this.projects = deps.projects
    this.workspaces = deps.workspaces ?? null
    this.git = deps.git ?? new GitOpsImpl()
    this.contentRoot = deps.contentRoot ?? process.env.CHODA_CONTENT_ROOT ?? ''
    this.now = deps.now ?? ((): Date => new Date())
    this.embeddingStore = deps.embeddingStore ?? null
    this.embeddingProvider = deps.embeddingProvider ?? null
    this.edges = deps.edges ?? null
    this.lexicalIndex = deps.lexicalIndex ?? null
    this.ontology = deps.ontology ?? null
    this.judge = deps.judge ?? null
  }

  async createKnowledge(input: CreateKnowledgeInput): Promise<KnowledgeEntry> {
    this.validateInput(input)
    const project = await this.projects.get(input.projectId)
    if (!project) throw new KnowledgeValidationError(`unknown projectId: ${input.projectId}`)

    await this.validateStructured(input)

    const workspaceCwd = await this.resolveWorkspaceCwd(input.projectId, input.workspaceId)

    const slug = input.slug ?? slugify(input.title)
    if (!slug) throw new KnowledgeValidationError('cannot derive slug from title')
    if (await this.knowledge.get(slug)) {
      throw new KnowledgeConflictError(
        slug,
        'slug already exists; pass an explicit slug to disambiguate'
      )
    }

    if (!input.allowDuplicate) {
      const dup = (await this.findDuplicates(input)).find(
        (m) => m.verdict === 'duplicate' || m.judged
      )
      if (dup) throw new KnowledgeDuplicateError(dup.slug, dup)
    }

    const stalenessCwd = workspaceCwd ?? project.cwd
    const filePath = this.resolveFilePath(input.scope, project.cwd, slug, workspaceCwd)
    if (isLikelyWorktreePath(filePath)) {
      throw new KnowledgeValidationError(
        `target path is inside a git worktree (${filePath}) — knowledge there would be orphaned when the worktree is removed. Create knowledge from the main checkout instead.`
      )
    }
    if (fs.existsSync(filePath)) {
      throw new KnowledgeConflictError(slug, `file already exists at ${filePath}`)
    }

    const isoDate = toIsoDate(this.now())
    const refs = this.materializeRefs(input.refs, stalenessCwd, input.scope)
    const frontmatter: KnowledgeFrontmatter = {
      type: input.type,
      title: input.title,
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      scope: input.scope,
      refs,
      createdAt: isoDate,
      lastVerifiedAt: isoDate,
      structured: input.structured
    }
    const content = serializeFrontmatter(frontmatter, input.body)

    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content, 'utf8')

    const indexRow: KnowledgeIndexRow = {
      slug,
      projectId: input.projectId,
      workspaceId: input.workspaceId ?? null,
      scope: input.scope,
      type: input.type,
      title: input.title,
      filePath,
      createdAt: isoDate,
      lastVerifiedAt: isoDate
    }
    await this.knowledge.upsert(indexRow)

    if (input.scope === 'project') {
      if (input.workspaceId && workspaceCwd) {
        await this.regenerateWorkspaceIndexMd(input.projectId, input.workspaceId, workspaceCwd)
      } else {
        await this.regenerateIndexMd(input.projectId, project.cwd)
      }
    }

    await this.syncEdgesOnCreate(slug, input.type, input.structured)

    await this.indexText(slug, input.title, input.body)

    const staleness = this.computeStaleness(refs, stalenessCwd, input.scope)
    return {
      slug,
      frontmatter,
      body: input.body,
      filePath,
      staleness,
      ...stalenessVerdict(staleness)
    }
  }

  // TASK-992: derive ADR-NNN Pillar 3 edges from a new entry's structured
  // frontmatter so the relationships table stays current without re-running the
  // migration. feature → REALIZES (task→feature) + IN (feature→workspace);
  // gotcha → ABOUT (gotcha→feature). Edges are idempotent (INSERT OR IGNORE).
  // Only createKnowledge calls this — updateKnowledge cannot change structured
  // fields (it spreads the existing frontmatter), so there is nothing to re-sync.
  private async syncEdgesOnCreate(
    slug: string,
    type: CreateKnowledgeInput['type'],
    structured: CreateKnowledgeInput['structured']
  ): Promise<void> {
    if (!this.edges || !structured) return
    if (type === 'feature') {
      for (const taskId of structured.realizesTasks ?? []) {
        await this.edges.add(taskId, slug, 'REALIZES', { source: 'user' })
      }
      for (const ws of structured.inWorkspaces ?? []) {
        await this.edges.add(slug, ws, 'IN', { source: 'user' })
      }
    } else if (type === 'gotcha') {
      if (structured.affectedFeatureId) {
        await this.edges.add(slug, structured.affectedFeatureId, 'ABOUT', { source: 'user' })
      }
      for (const codeRef of structured.guardsCodeRefs ?? []) {
        await this.edges.add(slug, codeRef, 'GUARDS', { source: 'user' })
      }
    }
  }

  async registerExistingKnowledge(input: RegisterExistingKnowledgeInput): Promise<KnowledgeEntry> {
    if (!fs.existsSync(input.filePath)) {
      throw new KnowledgeValidationError(`file not found: ${input.filePath}`)
    }
    const project = await this.projects.get(input.projectId)
    if (!project) throw new KnowledgeValidationError(`unknown projectId: ${input.projectId}`)
    const workspaceCwd = await this.resolveWorkspaceCwd(input.projectId, input.workspaceId)

    const raw = fs.readFileSync(input.filePath, 'utf8')
    const { frontmatter, body } = parseFrontmatter(raw)
    if (frontmatter.projectId !== input.projectId) {
      throw new KnowledgeValidationError(
        `frontmatter projectId (${frontmatter.projectId}) does not match input (${input.projectId})`
      )
    }
    if ((frontmatter.workspaceId ?? null) !== (input.workspaceId ?? null)) {
      throw new KnowledgeValidationError(
        `frontmatter workspaceId (${frontmatter.workspaceId ?? 'null'}) does not match input (${input.workspaceId ?? 'null'})`
      )
    }

    const slug = path.basename(input.filePath, '.md')
    if (!slug) throw new KnowledgeValidationError(`cannot derive slug from path: ${input.filePath}`)

    const indexRow: KnowledgeIndexRow = {
      slug,
      projectId: input.projectId,
      workspaceId: input.workspaceId ?? null,
      scope: frontmatter.scope,
      type: frontmatter.type,
      title: frontmatter.title,
      filePath: input.filePath,
      createdAt: frontmatter.createdAt,
      lastVerifiedAt: frontmatter.lastVerifiedAt
    }
    await this.knowledge.upsert(indexRow)

    if (frontmatter.scope === 'project') {
      if (input.workspaceId && workspaceCwd) {
        await this.regenerateWorkspaceIndexMd(input.projectId, input.workspaceId, workspaceCwd)
      } else {
        await this.regenerateIndexMd(input.projectId, project.cwd)
      }
    }

    await this.indexText(slug, frontmatter.title, body)

    const stalenessCwd = workspaceCwd ?? project.cwd
    const staleness = this.computeStaleness(frontmatter.refs, stalenessCwd, frontmatter.scope)
    return {
      slug,
      frontmatter,
      body,
      filePath: input.filePath,
      staleness,
      ...stalenessVerdict(staleness)
    }
  }

  private async resolveWorkspaceCwd(
    projectId: string,
    workspaceId?: string
  ): Promise<string | null> {
    if (!workspaceId) return null
    if (!this.workspaces) {
      throw new KnowledgeValidationError(
        'workspace repository not configured — cannot resolve workspaceId'
      )
    }
    const ws = await this.workspaces.get(workspaceId)
    if (!ws) throw new KnowledgeValidationError(`unknown workspaceId: ${workspaceId}`)
    if (ws.projectId !== projectId) {
      throw new KnowledgeValidationError(
        `workspace ${workspaceId} belongs to project ${ws.projectId}, not ${projectId}`
      )
    }
    if (!ws.cwd) throw new KnowledgeValidationError(`workspace ${workspaceId} has no cwd`)
    return ws.cwd
  }

  async getKnowledge(slug: string): Promise<KnowledgeEntry | null> {
    const source = await this.readKnowledgeSource(slug)
    if (!source) return null

    const row = await this.knowledge.get(slug)
    if (!row) return null

    // The expensive half, kept behind the method whose name promises it:
    // resolveStalenessCwd is a workspace lookup and computeStaleness spawns a
    // `git log` per ref. See readKnowledgeSource for who must not pay this.
    const cwd = await this.resolveStalenessCwd(row.projectId, row.workspaceId)
    const staleness = this.computeStaleness(source.frontmatter.refs, cwd, row.scope)

    return {
      ...source,
      staleness,
      ...stalenessVerdict(staleness)
    }
  }

  /**
   * TASK-1785 — the text, and nothing that costs a subprocess to learn.
   *
   * Measured 2026-08-25 before this existed: GET /tasks/:id took 14,994 ms,
   * because task provenance read all 44 decision entries through getKnowledge
   * and each one ran a `git log` per ref to compute staleness that provenance
   * never looks at. The adapter is single-threaded, so that also blocked every
   * other caller for the duration.
   */
  async readKnowledgeSource(slug: string): Promise<KnowledgeSource | null> {
    const row = await this.knowledge.get(slug)
    if (!row) return null
    if (!fs.existsSync(row.filePath)) return null

    const raw = fs.readFileSync(row.filePath, 'utf8')
    const { frontmatter, body } = parseFrontmatter(raw)

    return { slug, frontmatter, body, filePath: row.filePath }
  }

  async listKnowledge(filter: KnowledgeListFilter = {}): Promise<KnowledgeListItem[]> {
    const rows = await this.knowledge.list(filter)
    return rows.map((r) => ({
      slug: r.slug,
      projectId: r.projectId,
      workspaceId: r.workspaceId,
      scope: r.scope,
      type: r.type,
      title: r.title,
      filePath: r.filePath,
      createdAt: r.createdAt,
      lastVerifiedAt: r.lastVerifiedAt
    }))
  }

  private async resolveStalenessCwd(
    projectId: string,
    workspaceId: string | null
  ): Promise<string> {
    if (workspaceId && this.workspaces) {
      const ws = await this.workspaces.get(workspaceId)
      if (ws?.cwd) return ws.cwd
    }
    const project = await this.projects.get(projectId)
    return project?.cwd ?? ''
  }

  async deleteKnowledge(slug: string): Promise<{ slug: string; deletedFile: boolean }> {
    const row = await this.knowledge.get(slug)
    if (!row) throw new KnowledgeNotFoundError(slug)

    let deletedFile = false
    if (fs.existsSync(row.filePath)) {
      fs.unlinkSync(row.filePath)
      deletedFile = true
    }

    /* Embedding delete BEFORE knowledge.delete: pgvector enforces FK
     * (knowledge_embeddings.slug → knowledge_index.slug), so dropping the
     * index row first would fail. SQLite has no such FK but the order
     * works there too. */
    await this.embeddingStore?.deleteBySlug(slug)
    await this.lexicalIndex?.delete(slug)
    await this.knowledge.delete(slug)

    if (row.scope === 'project') {
      await this.regenerateIndexForRow(row)
    }

    return { slug, deletedFile }
  }

  private async regenerateIndexForRow(row: KnowledgeIndexRow): Promise<void> {
    if (row.workspaceId && this.workspaces) {
      const ws = await this.workspaces.get(row.workspaceId)
      if (ws?.cwd) {
        await this.regenerateWorkspaceIndexMd(row.projectId, row.workspaceId, ws.cwd)
        return
      }
    }
    const project = await this.projects.get(row.projectId)
    if (project) await this.regenerateIndexMd(row.projectId, project.cwd)
  }

  // TASK-1432: this has no path to change `title` — retitling is still only
  // possible by hand-editing the .md. Deferred deliberately: writeIndexMd now
  // reads title/date from frontmatter (disk wins), which already fixes the
  // user-visible symptom (regen no longer reverts a hand-edited title). Adding
  // a `title` input here would let the DB stay in sync too, but nothing reads
  // knowledge_index.title for a decision once disk wins on render — revisit
  // only if a consumer needs DB-side title search/filtering to reflect renames.
  async updateKnowledge(input: UpdateKnowledgeInput): Promise<KnowledgeEntry> {
    if (input.body === undefined && input.refs === undefined) {
      throw new KnowledgeValidationError('updateKnowledge requires body or refs')
    }

    const existing = await this.getKnowledge(input.slug)
    if (!existing) throw new KnowledgeNotFoundError(input.slug)

    const row = await this.knowledge.get(input.slug)
    if (!row) throw new KnowledgeNotFoundError(input.slug)

    const stalenessCwd = await this.resolveStalenessCwd(row.projectId, row.workspaceId)
    const scope = existing.frontmatter.scope

    // TASK-3139: an edit is not a verification. Only passing refs (or
    // knowledge_verify) may move a pin or lastVerifiedAt — a body-only update
    // keeps both, so the staleness signal survives the edit.
    const newBody = input.body ?? existing.body
    const inputRefs = input.refs
    const refsChanged = inputRefs !== undefined
    const newRefs: KnowledgeRef[] = refsChanged
      ? this.materializeRefs(inputRefs, stalenessCwd, scope)
      : existing.frontmatter.refs

    const lastVerifiedAt = refsChanged ? toIsoDate(this.now()) : existing.frontmatter.lastVerifiedAt
    const updatedFm: KnowledgeFrontmatter = {
      ...existing.frontmatter,
      refs: newRefs,
      lastVerifiedAt
    }

    fs.writeFileSync(existing.filePath, serializeFrontmatter(updatedFm, newBody), 'utf8')
    if (refsChanged) await this.knowledge.updateLastVerified(input.slug, lastVerifiedAt)

    if (scope === 'project') {
      await this.regenerateIndexForRow(row)
    }

    if (input.body !== undefined && input.body !== existing.body) {
      await this.indexText(input.slug, updatedFm.title, newBody)
    }

    const staleness = this.computeStaleness(newRefs, stalenessCwd, scope)
    return {
      slug: input.slug,
      frontmatter: updatedFm,
      body: newBody,
      filePath: existing.filePath,
      staleness,
      ...stalenessVerdict(staleness)
    }
  }

  async verifyKnowledge(slug: string): Promise<KnowledgeVerifyResult> {
    const entry = await this.getKnowledge(slug)
    if (!entry) throw new KnowledgeNotFoundError(slug)
    const row = await this.knowledge.get(slug)
    if (!row) throw new KnowledgeNotFoundError(slug)

    // TASK-2369: resolve HEAD before writing anything — a git failure must leave
    // the file, the DB row and INDEX.md exactly as they were.
    const stalenessCwd = await this.resolveStalenessCwd(row.projectId, row.workspaceId)
    const refreshedRefs = this.repinRefs(entry.frontmatter.refs, stalenessCwd)

    const isoDate = toIsoDate(this.now())
    await this.knowledge.updateLastVerified(slug, isoDate)
    const updatedFm: KnowledgeFrontmatter = {
      ...entry.frontmatter,
      refs: refreshedRefs,
      lastVerifiedAt: isoDate
    }
    fs.writeFileSync(entry.filePath, serializeFrontmatter(updatedFm, entry.body), 'utf8')

    if (entry.frontmatter.scope === 'project') {
      await this.regenerateIndexForRow(row)
    }

    const staleness = refreshedRefs.map((r) => ({
      path: r.path,
      commitSha: r.commitSha,
      commitsSince: 0
    }))
    return {
      slug,
      refs: staleness,
      isStale: false,
      stalenessUnknown: false,
      lastVerifiedAt: isoDate
    }
  }

  // TASK-988: structured-field validation for the first-class types. A gotcha's
  // affectedFeatureId must resolve to an existing `feature` entry — otherwise the
  // ABOUT edge dangles. Other structured fields (effortBand/status enums) are
  // validated in the frontmatter layer.
  private async validateStructured(input: CreateKnowledgeInput): Promise<void> {
    const featureId = input.structured?.affectedFeatureId
    if (!featureId) return
    const target = await this.knowledge.get(featureId)
    if (!target) {
      throw new KnowledgeValidationError(
        `affectedFeatureId "${featureId}" does not resolve to a known knowledge entry`
      )
    }
    if (target.type !== 'feature') {
      throw new KnowledgeValidationError(
        `affectedFeatureId "${featureId}" is a ${target.type}, expected a feature`
      )
    }
  }

  private validateInput(input: CreateKnowledgeInput): void {
    if (this.ontology) {
      const problems = this.ontology.checkNote(input.type, {
        title: input.title,
        body: input.body,
        refs: input.refs,
        structured: input.structured as Record<string, unknown> | undefined
      })
      if (problems.length > 0) throw new KnowledgeValidationError(problems.join('; '))
    } else if (!KNOWLEDGE_TYPES.includes(input.type)) {
      throw new KnowledgeValidationError(`invalid type: ${input.type}`)
    }
    if (!KNOWLEDGE_SCOPES.includes(input.scope)) {
      throw new KnowledgeValidationError(`invalid scope: ${input.scope}`)
    }
    if (!input.title.trim()) throw new KnowledgeValidationError('title required')
    if (input.scope === 'cross' && !this.contentRoot) {
      throw new KnowledgeValidationError('CHODA_CONTENT_ROOT not set — required for scope=cross')
    }
  }

  private resolveFilePath(
    scope: 'project' | 'cross',
    projectCwd: string,
    slug: string,
    workspaceCwd: string | null
  ): string {
    if (scope === 'project') {
      const cwd = workspaceCwd ?? projectCwd
      return path.join(cwd, 'docs', 'knowledge', `${slug}.md`)
    }
    return path.join(this.contentRoot, '30-Knowledge', `${slug}.md`)
  }

  private materializeRefs(
    inputRefs: CreateKnowledgeInput['refs'],
    projectCwd: string,
    scope: 'project' | 'cross'
  ): KnowledgeRef[] {
    if (inputRefs.length === 0) return []
    if (scope === 'cross') {
      return inputRefs
        .filter((r) => r.commitSha)
        .map((r) => ({ path: r.path, commitSha: r.commitSha as string }))
    }
    // Only ask git when a ref actually needs HEAD: refs that carry their own
    // SHA must stay writable on a machine where git cannot be spawned.
    let headSha: string | null = null
    return inputRefs.map((r) => {
      if (r.commitSha) return { path: r.path, commitSha: r.commitSha }
      headSha ??= pinnedHeadSha(this.git, projectCwd)
      return { path: r.path, commitSha: headSha }
    })
  }

  private repinRefs(refs: KnowledgeRef[], cwd: string): KnowledgeRef[] {
    if (!cwd || refs.length === 0) return refs.map((r) => ({ ...r }))
    const headSha = pinnedHeadSha(this.git, cwd)
    return refs.map((r) => ({ path: r.path, commitSha: headSha }))
  }

  private computeStaleness(
    refs: KnowledgeRef[],
    projectCwd: string,
    scope: 'project' | 'cross'
  ): KnowledgeRefStaleness[] {
    if (scope !== 'project' || !projectCwd) {
      return refs.map((r) => ({ path: r.path, commitSha: r.commitSha, commitsSince: 0 }))
    }
    return refs.map((r) => {
      if (!r.commitSha) return { path: r.path, commitSha: r.commitSha, commitsSince: -1 }
      let commitsSince = 0
      try {
        commitsSince = this.git.countCommitsSince(projectCwd, r.commitSha, r.path)
      } catch {
        commitsSince = -1
      }
      return { path: r.path, commitSha: r.commitSha, commitsSince }
    })
  }

  private async regenerateIndexMd(projectId: string, projectCwd: string): Promise<void> {
    const rows = await this.rowsFiledIn(projectId, projectCwd)
    this.writeIndexMd(projectCwd, `Knowledge — ${projectId}`, rows)
  }

  // TASK-2369: an INDEX.md describes the folder it sits in, so its rows are the
  // entries whose FILE lives in that folder — not the ones whose workspaceId
  // matches. Filtering by workspaceId dropped a project-level entry stored in a
  // workspace's docs/knowledge (work-project-b-be's SAD note) on every workspace regen,
  // and when project.cwd and a workspace cwd are the same folder the two
  // regenerations wrote different tables into one file.
  private async rowsFiledIn(projectId: string, cwd: string): Promise<KnowledgeIndexRow[]> {
    const folder = normalizeDir(path.join(cwd, 'docs', 'knowledge'))
    const rows = await this.knowledge.list({ projectId, scope: 'project' })
    return rows.filter((r) => normalizeDir(path.dirname(r.filePath)) === folder)
  }

  private async regenerateWorkspaceIndexMd(
    projectId: string,
    workspaceId: string,
    workspaceCwd: string
  ): Promise<void> {
    // Guard against resurrecting a deleted worktree: writeIndexMd() does
    // mkdirSync(recursive) which would silently rebuild docs/knowledge/ inside
    // a workspace whose cwd has been removed (e.g. orphan worktrees handled by
    // cleanup_worktree_orphans). Skip the regen — the workspace is gone.
    if (!fs.existsSync(workspaceCwd)) return
    const rows = await this.rowsFiledIn(projectId, workspaceCwd)
    this.writeIndexMd(workspaceCwd, `Knowledge — ${projectId}/${workspaceId}`, rows)
  }

  // TASK-1432: the .md frontmatter is what's version-controlled and hand-edited —
  // it must win over the DB row, since updateKnowledge has no path to change
  // `title` (see its comment) and every regen previously replayed the DB's
  // create-time title/date over a hand-edited file.
  private writeIndexMd(cwd: string, heading: string, rows: KnowledgeIndexRow[]): void {
    const indexPath = path.join(cwd, 'docs', 'knowledge', 'INDEX.md')
    const lines: string[] = ['# ' + heading, '']
    if (rows.length === 0) {
      lines.push('_No entries yet._')
    } else {
      lines.push('| Slug | Type | Title | Last verified | Stale |')
      lines.push('|------|------|-------|---------------|-------|')
      let anyUnknown = false
      for (const r of rows) {
        const fm = this.readFrontmatterSafe(r.filePath)
        const title = fm?.title ?? r.title
        const lastVerified = (fm?.lastVerifiedAt ?? r.lastVerifiedAt).slice(0, 10)
        const flag = this.entryStaleFlag(r, fm)
        if (flag === '?') anyUnknown = true
        lines.push(
          `| [${r.slug}](./${r.slug}.md) | ${r.type} | ${escapeMd(title)} | ${lastVerified} | ${flag} |`
        )
      }
      if (anyUnknown) {
        lines.push('')
        lines.push(
          '✱ refs changed since pinned · ? staleness unknown (ref unpinned, or git could not be run)'
        )
      }
    }
    lines.push('')
    fs.mkdirSync(path.dirname(indexPath), { recursive: true })
    fs.writeFileSync(indexPath, lines.join('\n') + '\n', 'utf8')
  }

  private readFrontmatterSafe(filePath: string): KnowledgeFrontmatter | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      return parseFrontmatter(raw).frontmatter
    } catch {
      return null
    }
  }

  // TASK-1432: staleness must be computed against the repo the entry's OWN
  // filePath lives in, not the caller's `cwd` — a row registered from a live
  // git worktree (row.filePath under some `<repo>.worktrees/<branch>/...`)
  // previously had its staleness computed against the MAIN repo's cwd, a
  // mismatched pairing that flips the ✱ flag incorrectly. Every project-scope
  // entry's file lives at `<cwd>/docs/knowledge/<slug>.md` (resolveFilePath),
  // so the entry's own cwd is always derivable from its filePath directly.
  private entryStaleFlag(
    row: KnowledgeIndexRow,
    frontmatter: KnowledgeFrontmatter | null
  ): '✱' | '?' | '' {
    if (!frontmatter) return ''
    const ownCwd = path.dirname(path.dirname(path.dirname(row.filePath)))
    const verdict = stalenessVerdict(this.computeStaleness(frontmatter.refs, ownCwd, row.scope))
    if (verdict.isStale) return '✱'
    return verdict.stalenessUnknown ? '?' : ''
  }

  // TASK-1599 — leading prose of a knowledge body, for search result context.
  //
  // Deliberately NOT a matched-term snippet: search is semantic, so a hit may
  // share no literal term with the query and there is no span to highlight.
  // Frontmatter is already gone (parseFrontmatter); this additionally drops
  // leading `#` headings so the excerpt starts on real prose rather than
  // repeating the title the caller already renders.
  private excerptOf(filePath: string): string {
    let body: string
    try {
      body = parseFrontmatter(fs.readFileSync(filePath, 'utf8')).body
    } catch {
      // A row whose file has been moved or deleted still deserves a hit — an
      // absent excerpt is not an absent result.
      return ''
    }
    const prose = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))
      .join(' ')
    return prose.length <= EXCERPT_MAX_CHARS
      ? prose
      : `${prose.slice(0, EXCERPT_MAX_CHARS - 1).trimEnd()}…`
  }

  async searchKnowledge(
    query: string,
    k = 5,
    filter: KnowledgeSearchFilter = {}
  ): Promise<KnowledgeSearchResult> {
    if (!this.embeddingStore || !this.embeddingProvider) {
      return { enabled: false, reason: 'embedding store not configured', results: [] }
    }
    let provider: EmbeddingProvider
    try {
      provider = await this.embeddingProvider()
    } catch (err) {
      return { enabled: false, reason: (err as Error).message, results: [] }
    }
    if (!this.embeddingStore.isEnabled() || provider.id === 'noop') {
      return {
        enabled: false,
        reason: 'embedding store or embedding deps unavailable',
        providerId: provider.id,
        results: []
      }
    }
    let vec: Float32Array
    try {
      vec = await provider.embed(query)
    } catch (err) {
      return {
        enabled: false,
        reason: `embed failed: ${(err as Error).message}`,
        providerId: provider.id,
        results: []
      }
    }
    const depth = Math.max(FUSION_DEPTH, k)
    const vectorHits = await this.embeddingStore.search(vec, depth, filter)
    const lexical = this.lexicalIndex
      ? await this.lexicalIndex.search(query, LEXICAL_DEPTH, filter)
      : []
    // TASK-3906 — a note replaced by a current SUPERSEDES edge is history. It
    // never takes one of the first HISTORY_FLOOR places: current notes fill
    // them, and history follows, so the current note takes the old one's place
    // while an exact lookup of an old identifier can still reach it further
    // down. includeHistory keeps the plain fused order.
    const superseded = !this.edges?.supersededIds
      ? new Set<string>()
      : await this.edges.supersededIds()
    const all = rrfFuse([vectorHits.map((h) => h.slug), lexical], [1, LEXICAL_WEIGHT])
    const ordered = filter.includeHistory ? all : demoteHistory(all, (slug) => superseded.has(slug))
    const expanded =
      filter.graphExpand && this.edges?.getNeighborhood
        ? await this.expandWithNeighbors(ordered, superseded, vec)
        : ordered
    const fused = expanded.slice(0, Math.max(1, k))
    const distance = new Map(vectorHits.map((h) => [h.slug, h.distance]))
    const missing = fused.map((f) => f.slug).filter((s) => !distance.has(s))
    for (const [s, d] of await this.embeddingStore.distancesFor(vec, missing)) distance.set(s, d)

    const signals = {
      nearestDistance: vectorHits[0]?.distance ?? null,
      lexicalMatches: lexical.length
    }

    const rows = await Promise.all(fused.map((f) => this.knowledge.get(f.slug)))
    const results = fused
      .map((h, i) => {
        const row = rows[i]
        if (!row) return null
        // An entry the lexical leg found but that has no vector carries no
        // distance and counts as weak. It is kept: dropping it hid exact-title
        // and exact-identifier hits whenever vectors went missing (INBOX-2665).
        const d = distance.get(h.slug) ?? null
        return {
          slug: row.slug,
          projectId: row.projectId,
          workspaceId: row.workspaceId,
          scope: row.scope,
          type: row.type,
          title: row.title,
          filePath: row.filePath,
          createdAt: row.createdAt,
          lastVerifiedAt: row.lastVerifiedAt,
          distance: d,
          score: h.score,
          weak: d === null || d > NO_MATCH_DISTANCE,
          superseded: superseded.has(row.slug),
          excerpt: filter.excerpts === false ? '' : this.excerptOf(row.filePath)
        }
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
    return {
      enabled: true,
      providerId: provider.id,
      results,
      noConfidentMatch: !hasConfidentMatch(signals),
      ...signals
    }
  }

  // TASK-3907 — each of the first EXPAND_SEEDS hits is followed by up to
  // EXPAND_PER_SEED knowledge notes one current edge away from it, nearest to
  // the query first (never superseded ones, never a note already placed). A
  // neighbour already further down the list moves up. It inherits the seed's score.
  private async expandWithNeighbors(
    ranked: { slug: string; score: number }[],
    superseded: Set<string>,
    vec: Float32Array
  ): Promise<{ slug: string; score: number }[]> {
    const near = new Map<string, string[]>()
    for (const seed of ranked.slice(0, EXPAND_SEEDS)) {
      const ids: string[] = []
      for (const n of await this.edges!.getNeighborhood!(seed.slug, 1, EXPAND_EDGE_TYPES)) {
        if (superseded.has(n.nodeId) || !(await this.knowledge.get(n.nodeId))) continue
        ids.push(n.nodeId)
      }
      near.set(seed.slug, ids)
    }
    const all = [...new Set([...near.values()].flat())]
    const dist = all.length > 0 ? await this.embeddingStore!.distancesFor(vec, all) : new Map()
    const out: { slug: string; score: number }[] = []
    const placed = new Set<string>()
    const push = (h: { slug: string; score: number }): void => {
      if (placed.has(h.slug)) return
      placed.add(h.slug)
      out.push(h)
    }
    for (const h of ranked) {
      push(h)
      const ids = (near.get(h.slug) ?? [])
        .filter((id) => !placed.has(id))
        .sort((x, y) => (dist.get(x) ?? 9) - (dist.get(y) ?? 9))
        .slice(0, EXPAND_PER_SEED)
      for (const id of ids) push({ slug: id, score: h.score })
    }
    return out
  }

  /**
   * TASK-3906 — `newSlug` replaces `oldSlug`. Supersede, never delete: the old
   * note keeps its text and gains `status: superseded` + `supersededBy`; a
   * SUPERSEDES edge (new → old) records when (valid_from) and who (source); the
   * old note's own outgoing edges end (valid_to = now). Search then hides the
   * old note unless includeHistory.
   */
  async supersedeKnowledge(input: SupersedeKnowledgeInput): Promise<SupersedeKnowledgeResult> {
    const { newSlug, oldSlug, source } = input
    if (!this.edges?.closeOutgoing || !this.edges.getFrom) {
      throw new KnowledgeValidationError('knowledge_supersede needs the local SQLite edge store')
    }
    if (newSlug === oldSlug) throw new KnowledgeValidationError('a note cannot supersede itself')
    const [newRow, oldRow] = await Promise.all([
      this.knowledge.get(newSlug),
      this.knowledge.get(oldSlug)
    ])
    if (!newRow) throw new KnowledgeNotFoundError(newSlug)
    if (!oldRow) throw new KnowledgeNotFoundError(oldSlug)
    const back = await this.edges.getFrom(oldSlug, 'SUPERSEDES')
    if (back.some((e) => e.toId === newSlug)) {
      throw new KnowledgeValidationError(
        `${oldSlug} already supersedes ${newSlug} — that would be a cycle`
      )
    }
    const validFrom = this.now().toISOString()
    await this.edges.add(newSlug, oldSlug, 'SUPERSEDES', { source, validFrom })
    const closedEdges = await this.edges.closeOutgoing(oldSlug, validFrom)
    if (fs.existsSync(oldRow.filePath)) {
      const { frontmatter, body } = parseFrontmatter(fs.readFileSync(oldRow.filePath, 'utf8'))
      const structured = { ...(frontmatter.structured ?? {}), supersededBy: newSlug }
      // A feature's status vocabulary has no 'superseded'; its supersededBy says it.
      if (frontmatter.type !== 'feature') structured.status = 'superseded'
      fs.writeFileSync(
        oldRow.filePath,
        serializeFrontmatter({ ...frontmatter, structured }, body),
        'utf8'
      )
    }
    return { newSlug, oldSlug, validFrom, source, closedEdges }
  }

  // Fire-and-forget embed. Failures log a warning but never reject — the row
  // stays in knowledge_index without a vector and only the lexical leg can
  // find it until a backfill pass picks it up.
  // The lexical row is written in line, so a search right after a write finds
  // it; the vectors follow from the fire-and-forget embed.
  /**
   * TASK-3909 — notes of the same project this one may duplicate, nearest
   * first: candidates from the vector leg (first chunk) and the lexical leg,
   * each classified by distance + word overlap. An ambiguous pair goes to the
   * judge when one is configured (ambiguous pairs only — never every capture).
   */
  async findDuplicates(input: {
    projectId: string
    title: string
    body: string
  }): Promise<DuplicateMatch[]> {
    const text = `${input.title}\n${input.body}`
    const mine = textTokens(text)
    if (mine.size < DUP_MIN_TOKENS) return []
    const filter = { projectId: input.projectId }
    const slugs = new Set<string>()
    let vec: Float32Array | null = null
    if (this.embeddingStore?.isEnabled() && this.embeddingProvider) {
      const provider = await this.embeddingProvider()
      if (provider.id !== 'noop') {
        vec = await provider.embed(embeddingChunks(input.title, input.body)[0])
        for (const h of await this.embeddingStore.search(vec, 5, filter)) slugs.add(h.slug)
      }
    }
    if (this.lexicalIndex) {
      for (const s of await this.lexicalIndex.search(text.slice(0, 1000), 5, filter)) slugs.add(s)
    }
    if (slugs.size === 0) return []
    const distance =
      vec && this.embeddingStore
        ? await this.embeddingStore.distancesFor(vec, [...slugs])
        : new Map<string, number>()
    const out: DuplicateMatch[] = []
    for (const slug of slugs) {
      // A neighbour whose file does not parse is lint's business, not a reason
      // to refuse this capture.
      const src = await this.readKnowledgeSource(slug).catch(() => null)
      if (!src) continue
      const overlap = jaccard(mine, textTokens(`${src.frontmatter.title}\n${src.body}`))
      const d = distance.get(slug) ?? null
      const m: DuplicateMatch = {
        slug,
        title: src.frontmatter.title,
        distance: d,
        overlap: Math.round(overlap * 1000) / 1000,
        verdict: classifyPair(d, overlap, mine.size)
      }
      if (m.verdict === 'ambiguous' && this.judge) {
        m.judged = await this.judge.sameNote(
          { title: input.title, body: input.body },
          { slug, title: src.frontmatter.title, body: src.body }
        )
      }
      if (m.verdict !== 'distinct') out.push(m)
    }
    return out.sort(
      (a, b) =>
        (a.distance ?? 9) - (b.distance ?? 9) ||
        b.overlap - a.overlap ||
        a.slug.localeCompare(b.slug)
    )
  }

  private async indexText(slug: string, title: string, body: string): Promise<void> {
    await this.lexicalIndex?.upsert(slug, title, body)
    this.scheduleEmbed(slug, title, body)
  }

  private scheduleEmbed(slug: string, title: string, body: string): void {
    if (!this.embeddingStore || !this.embeddingProvider) return
    void (async (): Promise<void> => {
      try {
        const provider = await this.embeddingProvider!()
        if (!this.embeddingStore!.isEnabled() || provider.id === 'noop') return
        const chunks = embeddingChunks(title, body)
        const vectors = await provider.embedBatch(chunks)
        await this.embeddingStore!.upsertBySlug(
          slug,
          provider.id,
          provider.dims,
          vectors,
          embeddingTextHash(chunks)
        )
      } catch (err) {
        console.warn(`[choda-deck] embed failed for knowledge ${slug}:`, (err as Error).message)
      }
    })()
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

// TASK-2369: this used to swallow the error and return '' — which was then
// written into the frontmatter as `commitSha: `, silently turning staleness off
// (git was not on the MCP server's PATH, so every pin failed). Refuse instead:
// an unpinned ref must be a visible failure, never a quiet empty string.
function pinnedHeadSha(git: GitOps, cwd: string): string {
  let sha: string
  try {
    sha = git.getHeadSha(cwd).trim()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new KnowledgeValidationError(
      `cannot pin refs to HEAD in ${cwd}: ${msg} (is git on the PATH of this process?)`
    )
  }
  if (!sha) {
    throw new KnowledgeValidationError(`cannot pin refs to HEAD in ${cwd}: git returned no commit`)
  }
  return sha
}

// -1 means the commits since the pin could not be counted (unpinned ref, a SHA
// git does not know, or git itself failing). That is not "fresh", so it is
// reported separately instead of folding into isStale=false.
function stalenessVerdict(staleness: KnowledgeRefStaleness[]): {
  isStale: boolean
  stalenessUnknown: boolean
} {
  return {
    isStale: staleness.some((s) => s.commitsSince > 0),
    stalenessUnknown: staleness.some((s) => s.commitsSince < 0)
  }
}

function normalizeDir(dir: string): string {
  const resolved = path.resolve(dir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function escapeMd(s: string): string {
  return s.replace(/\|/g, '\\|')
}
