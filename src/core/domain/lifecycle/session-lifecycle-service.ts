import type Database from 'better-sqlite3'
import type { SessionRepository } from '../repositories/session-repository'
import type { ContextSourceRepository } from '../repositories/context-source-repository'
import type { ConversationRepository } from '../repositories/conversation-repository'
import type { TaskRepository } from '../repositories/task-repository'
import type { SessionEventRepository } from '../repositories/session-event-repository'
import type { RelationshipRepository } from '../repositories/relationship-repository'
import type { CodeRefRepository } from '../repositories/code-ref-repository'
import type { AgentMemory, SessionEvent } from '../task-types'
import type { MemoryRecallInput } from '../interfaces/agent-memory-operations.interface'
import type {
  AbandonSessionResult,
  CheckpointSessionInput,
  CheckpointSessionResult,
  EndSessionInput,
  EndSessionResult,
  ResumeSessionResult,
  SessionLifecycleOperations,
  SessionSummaryPayload,
  StartSessionInput,
  StartSessionResult
} from '../interfaces/session-lifecycle.interface'
import { findAcItems } from './ac-check'

export type RecallMemoriesFn = (input: MemoryRecallInput) => AgentMemory[]
const RELEVANT_GOTCHAS_LIMIT = 5
// TASK-3255 — a project scope held 141 memories and session_start returned all of them.
export const SESSION_START_RECALL_LIMIT = 10
import { now } from '../repositories/shared'
import {
  ConversationNotFoundError,
  SessionNotFoundError,
  SessionMismatchError,
  SessionStatusError,
  TaskLockedBySessionError,
  TaskNotFoundError,
  TaskStatusError
} from './errors'

export class SessionLifecycleService implements SessionLifecycleOperations {
  constructor(
    private readonly db: Database.Database,
    private readonly sessions: SessionRepository,
    private readonly contextSources: ContextSourceRepository,
    private readonly conversations: ConversationRepository,
    private readonly tasks: TaskRepository,
    private readonly sessionEvents: SessionEventRepository,
    private readonly relationships: RelationshipRepository,
    private readonly codeRefs: CodeRefRepository,
    private readonly recallMemoriesFn: RecallMemoriesFn
  ) {}

  async startSession(input: StartSessionInput): Promise<StartSessionResult> {
    const tx = this.db.transaction((): StartSessionResult => {
      const existingActiveSessions = this.sessions.findByProject(input.projectId, 'active')

      let recallQuery: string | undefined
      if (input.taskId) {
        const task = this.tasks.get(input.taskId)
        if (!task) throw new TaskNotFoundError(input.taskId)
        if (task.status === 'DONE') {
          throw new TaskStatusError(
            input.taskId,
            task.status,
            'cannot start a session on a DONE task — reopen it first'
          )
        }
        recallQuery = `${task.title}
${task.body ?? ''}`
        const lockingSession = existingActiveSessions.find((s) => s.taskId === input.taskId)
        if (lockingSession) throw new TaskLockedBySessionError(input.taskId, lockingSession.id)
      }

      const session = this.sessions.create({
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        taskId: input.taskId,
        startedAt: now(),
        status: 'active',
        ccSessionId: input.ccSessionId
      })

      if (input.taskId) {
        this.tasks.update(input.taskId, { status: 'IN-PROGRESS' })
      }

      const contextSources = this.contextSources.findByProject(input.projectId, true)

      const recalledMemories = this.recallMemoriesFn({
        taskId: input.taskId,
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        query: recallQuery,
        limit: SESSION_START_RECALL_LIMIT
      })

      const relevantGotchas = input.taskId
        ? this.codeRefs.findGotchasGuardingTask(input.taskId, RELEVANT_GOTCHAS_LIMIT)
        : []
      // Logged so a later digest can tell "gotcha shown, mistake repeated anyway".
      if (relevantGotchas.length > 0) {
        this.sessionEvents.create({
          sessionId: session.id,
          eventType: 'observation',
          payloadJson: JSON.stringify({
            kind: 'gotcha_injected',
            slugs: relevantGotchas.map((g) => g.slug)
          }),
          memoryCandidate: false
        })
      }

      return {
        session,
        contextSources,
        existingActiveSessions,
        recalledMemories,
        relevantGotchas
      }
    })
    return tx()
  }

  async endSession(id: string, input: EndSessionInput): Promise<EndSessionResult> {
    return this.endSessionSync(id, input)
  }

  /**
   * Synchronous variant of `endSession`. Used by other lifecycle services that
   * compose this call inside their own `db.transaction()` callback — `better-sqlite3`
   * transactions must stay synchronous, so the public async wrapper would not be
   * callable from there.
   */
  endSessionSync(id: string, input: EndSessionInput): EndSessionResult {
    const tx = this.db.transaction((): EndSessionResult => {
      const session = this.sessions.get(id)
      if (!session) throw new SessionNotFoundError(id)
      if (session.status !== 'active') {
        throw new SessionStatusError(id, session.status, 'only active sessions can end')
      }
      // TASK-1577 — the caller said which task this session should be on. If it
      // is not, ending it would close work that belongs to someone else.
      if (input.expectTaskId !== undefined && session.taskId !== input.expectTaskId) {
        throw new SessionMismatchError(
          id,
          `is bound to ${session.taskId ?? 'no task'}, but the caller expected ${input.expectTaskId}`
        )
      }

      const endedAt = now()

      // TASK-1621 — closing a conversation is opt-in and per-conversation.
      // Previously every linked conversation was decided and stamped with the
      // session's own `handoff.resumePoint`, which silently resolved unrelated
      // open threads and overwrote their decision record. Nothing is closed
      // unless the caller names it and supplies that thread's own summary.
      const closedConversationIds: string[] = []
      const linkedIds = new Set(this.conversations.findByLink('session', id).map((c) => c.id))
      for (const request of input.closeConversations ?? []) {
        const conv = this.conversations.get(request.conversationId)
        if (!conv) throw new ConversationNotFoundError(request.conversationId)
        if (!linkedIds.has(conv.id)) {
          throw new Error(
            `Conversation ${conv.id} is not linked to session ${id} — session_end may only close its own linked conversations`
          )
        }
        if (conv.status === 'decided') continue
        // Append-only decision turn (TASK-1067), then refold. Writing the
        // header directly would leave state no message backs, which any later
        // recomputeHeader silently erases.
        this.conversations.addMessage({
          conversationId: conv.id,
          authorName: 'session_end',
          content: request.decisionSummary,
          kind: 'decision'
        })
        this.conversations.recomputeHeader(conv.id)
        // The fold only flips to `decided` once every registered participant
        // has signed off — report what actually closed, not what was asked for.
        if (this.conversations.get(conv.id)?.status === 'decided') {
          closedConversationIds.push(conv.id)
        }
      }

      let taskUpdated: EndSessionResult['taskUpdated'] = null
      if (session.taskId) {
        const task = this.tasks.get(session.taskId)
        if (task) {
          // ADR-028: session_end lands the task in IMPLEMENTED (code written,
          // awaiting review + master → DONE), not DONE — Butter reviews each
          // parallel plan step-by-step and promotes to DONE later.
          this.tasks.update(session.taskId, { status: 'IMPLEMENTED' })
          taskUpdated = { id: task.id, title: task.title, newStatus: 'IMPLEMENTED' }
        }
      }

      const updated = this.sessions.update(id, {
        status: 'completed',
        endedAt,
        handoff: input.handoff
      })

      if (input.summary) {
        const merged = aggregateSessionSummary(this.sessionEvents, this.tasks, id, input.summary)
        this.sessionEvents.create({
          sessionId: id,
          eventType: 'observation',
          payloadJson: JSON.stringify({ kind: 'session_summary', ...merged }),
          memoryCandidate: false
        })
      }

      // INBOX-424: derive durable `modifies` TOUCHES edges from this session's
      // channel-1 `file_modified` events — same scan the summary aggregator runs,
      // one projection. The hook only fires on Edit|Write|MultiEdit so relation is
      // unconditionally `modifies`; `reference` edges stay manual (the hook can't
      // see reads). file_modified carries no taskId — attribution is the bound
      // session's task, so a taskless session derives nothing. addTouches dedupes
      // per (task, file), making this idempotent across checkpoints + re-ends.
      if (session.taskId) {
        this.deriveTouchesFromFileEdits(id, session.taskId, session.projectId, endedAt)
      }

      // TASK-1751: record when the modifies set could not be derived, so a
      // consumer can tell "changed nothing" apart from "we could not see".
      // Editing through a Bash heredoc or sed bypasses the file_modified hook
      // (INBOX-1841), so a session with real commits derives zero TOUCHES and
      // closes looking identical to one that touched nothing. TASK-1734 prints a
      // warning at close; this leaves a durable mark, because a consumer reading
      // the session six weeks later never sees stdout. Commits are the evidence
      // that work happened: commits AND zero events is the undeterminable case,
      // while no commits and no events stays plainly "nothing changed".
      this.recordUnderivableModifies(id, input.handoff.commits ?? [])

      // TASK-998 (GOTCHA-AUTO): draft one candidate gotcha per handoff decision.
      // Emitted as memory_candidate observation rows (kind='gotcha_draft') — they
      // surface in `memoryCandidates` for the agent to refine and the human to
      // confirm. Nothing persists as a real gotcha here (no silent writes).
      // affectedFeatureId is inferred deterministically from the bound task's
      // REALIZES edge (task → feature); null → draft flags `needsFeature` so the
      // agent asks the human which feature it belongs to.
      const featureId = session.taskId ? this.inferFeatureForTask(session.taskId) : null
      for (const decision of input.handoff.decisions ?? []) {
        const draft = draftGotchaFromDecision(decision, featureId)
        this.sessionEvents.create({
          sessionId: id,
          eventType: 'observation',
          payloadJson: JSON.stringify({ kind: 'gotcha_draft', ...draft }),
          memoryCandidate: true
        })
      }

      const memoryCandidates = this.sessionEvents.listMemoryCandidates(id)
      const selfEditPrompt = buildSelfEditPrompt(memoryCandidates)

      return { session: updated, closedConversationIds, taskUpdated, memoryCandidates, selfEditPrompt }
    })
    return tx()
  }

  async abandonSession(id: string, reason: string): Promise<AbandonSessionResult> {
    const tx = this.db.transaction((): AbandonSessionResult => {
      const session = this.sessions.get(id)
      if (!session) throw new SessionNotFoundError(id)
      if (session.status !== 'active') {
        throw new SessionStatusError(id, session.status, 'only active sessions can be abandoned')
      }

      const endedAt = now()

      // TASK-3141 — cancelling a session decides nothing, so it closes no
      // conversation. It used to stamp every linked thread decided with
      // the cancel reason (by a direct header write the fold later erases),
      // resolving unrelated discussions. Same rule as session_end (TASK-1621).
      // Intentionally do NOT touch session.taskId — task stays IN-PROGRESS for human review.
      const handoff = { ...(session.handoff ?? {}), failureReason: reason }
      const updated = this.sessions.update(id, {
        status: 'completed',
        endedAt,
        handoff
      })

      return { session: updated, closedConversationIds: [] }
    })
    return tx()
  }

  async checkpointSession(id: string, input: CheckpointSessionInput): Promise<CheckpointSessionResult> {
    const session = this.sessions.get(id)
    if (!session) throw new SessionNotFoundError(id)
    if (session.status !== 'active') {
      throw new SessionStatusError(id, session.status, 'only active sessions can checkpoint')
    }

    const updated = this.sessions.update(id, {
      checkpoint: input.checkpoint,
      checkpointAt: now()
    })
    return { session: updated }
  }

  // TASK-998: the feature a task REALIZES (task → feature edge, TASK-992). A task
  // normally realizes one feature; if several, the first by edge order is used.
  // Returns null when the task has no REALIZES edge.
  private inferFeatureForTask(taskId: string): string | null {
    const edges = this.relationships.getFrom(taskId, 'REALIZES')
    return edges.length > 0 ? edges[0].toId : null
  }

  // INBOX-424: upsert a file-level code_ref (symbol=null — the sanctioned
  // convention for non-symbol refs) + a `modifies` TOUCHES edge for each DISTINCT
  // path the session edited. Pure-derivation: reads channel-1 events, writes the
  // graph projection; no AC / summary side effects.
  // TASK-1751: count this session's file_modified observations. Shared by the
  // TOUCHES derivation and the underivable mark so the two can never disagree
  // about whether the hook saw anything.
  private countFileModifiedEvents(sessionId: string): number {
    let count = 0
    for (const evt of this.sessionEvents.listBySession(sessionId, 'observation')) {
      const payload = parseObservationPayload(evt.payloadJson)
      if (payload?.kind === 'file_modified' && typeof payload.path === 'string') count++
    }
    return count
  }

  // TASK-1751: persist the "modifies set undeterminable" mark as an observation
  // row, the same durable channel session_summary and gotcha_draft already use —
  // it survives the close and is readable through session_event_list. Written
  // only for the ambiguous shape (commits present, hook saw nothing); marking
  // every session would make the signal worthless.
  private recordUnderivableModifies(sessionId: string, commits: string[]): void {
    if (commits.length === 0) return
    if (this.countFileModifiedEvents(sessionId) > 0) return
    this.sessionEvents.create({
      sessionId,
      eventType: 'observation',
      payloadJson: JSON.stringify({
        kind: 'modifies_underivable',
        reason: 'commits present but no file_modified events — the edit path bypassed the hook',
        commitCount: commits.length
      }),
      memoryCandidate: false
    })
  }

  private deriveTouchesFromFileEdits(
    sessionId: string,
    taskId: string,
    projectId: string,
    nowIso: string
  ): void {
    const paths = new Set<string>()
    for (const evt of this.sessionEvents.listBySession(sessionId, 'observation')) {
      const payload = parseObservationPayload(evt.payloadJson)
      if (payload?.kind === 'file_modified' && typeof payload.path === 'string') {
        paths.add(payload.path)
      }
    }
    for (const path of paths) {
      const ref = this.codeRefs.upsert({ slug: fileRefSlug(path), projectId, path, symbol: null }, nowIso)
      this.codeRefs.addTouches(taskId, ref.slug, 'modifies')
    }
  }

  async resumeSession(id: string): Promise<ResumeSessionResult> {
    const session = this.sessions.get(id)
    if (!session) throw new SessionNotFoundError(id)

    const conversations = this.conversations.findByLink('session', id)
    const contextSources = this.contextSources.findByProject(session.projectId, true)

    return {
      session,
      checkpoint: session.checkpoint,
      conversations,
      contextSources
    }
  }
}

/**
 * ADR-029 step 4 (TASK-913) — auto-fill `filesChanged` + `acCoverage` from the
 * channels 1+2 observation rows of the current session before persisting the
 * `kind='session_summary'` row. Merge rule: **AI input wins**. The aggregator
 * only fills gaps and appends "+ K auto-detected" suffixes when AI provided
 * an `acCoverage[taskId]` and ac_check events also exist for that taskId.
 *
 * Pure with respect to its repository arguments — no side effects. Designed to
 * run inside the same `db.transaction(...)` as the `session_summary` INSERT so
 * a SELECT failure mid-aggregate rolls back the entire end-session payload.
 */
export function aggregateSessionSummary(
  sessionEvents: SessionEventRepository,
  tasks: TaskRepository,
  sessionId: string,
  summary: SessionSummaryPayload
): SessionSummaryPayload {
  const events = sessionEvents.listBySession(sessionId, 'observation')

  const fileStatsByPath = new Map<string, { added: number; removed: number }>()
  const acEvidencesByTask = new Map<string, string[]>()

  for (const evt of events) {
    const payload = parseObservationPayload(evt.payloadJson)
    if (!payload) continue
    if (payload.kind === 'file_modified' && typeof payload.path === 'string') {
      const prev = fileStatsByPath.get(payload.path) ?? { added: 0, removed: 0 }
      prev.added += typeof payload.linesAdded === 'number' ? payload.linesAdded : 0
      prev.removed += typeof payload.linesRemoved === 'number' ? payload.linesRemoved : 0
      fileStatsByPath.set(payload.path, prev)
    } else if (payload.kind === 'ac_check' && typeof payload.taskId === 'string') {
      const list = acEvidencesByTask.get(payload.taskId) ?? []
      list.push(typeof payload.evidence === 'string' ? payload.evidence : '')
      acEvidencesByTask.set(payload.taskId, list)
    }
  }

  const aiFiles = summary.filesChanged ?? []
  const aiPaths = new Set<string>()
  for (const entry of aiFiles) {
    const split = entry.indexOf(' (')
    aiPaths.add(split >= 0 ? entry.slice(0, split) : entry)
  }
  const derivedFiles: string[] = []
  for (const [p, stats] of fileStatsByPath) {
    if (aiPaths.has(p)) continue
    derivedFiles.push(`${p} (+${stats.added}, -${stats.removed})`)
  }
  const mergedFilesChanged = [...aiFiles, ...derivedFiles]

  const aiAcCoverage = summary.acCoverage ?? {}
  const mergedAcCoverage: Record<string, string> = { ...aiAcCoverage }
  for (const [taskId, evidences] of acEvidencesByTask) {
    const n = evidences.length
    const evidenceSummary = evidences.filter((e) => e.length > 0).join('; ')
    const task = tasks.get(taskId)
    const m = task ? findAcItems(task.body ?? '').length : n
    if (aiAcCoverage[taskId]) {
      mergedAcCoverage[taskId] = `${aiAcCoverage[taskId]} + ${n} auto-detected`
    } else {
      mergedAcCoverage[taskId] = `${n}/${m} verified (${evidenceSummary})`
    }
  }

  return {
    ...summary,
    filesChanged: mergedFilesChanged,
    acCoverage: mergedAcCoverage
  }
}

// Deterministic slug for an auto-derived file-level code_ref. Only consumed when
// the (projectId, path, symbol=null) identity is NEW — an existing ref re-pins its
// own slug on upsert (code-ref-repository.ts:31). Path-based → collision-free per
// path (basename alone would collide across directories).
export function fileRefSlug(path: string): string {
  return `code-ref-${path.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase()}`
}

function parseObservationPayload(json: string | null): Record<string, unknown> | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
  } catch {
    /* malformed payload — skip */
  }
  return null
}

export function buildSelfEditPrompt(candidates: SessionEvent[]): string {
  if (candidates.length === 0) return ''
  const gotchaDrafts = candidates.filter((c) => {
    const p = parseObservationPayload(c.payloadJson)
    return p?.kind === 'gotcha_draft'
  })
  const memN = candidates.length - gotchaDrafts.length

  const parts: string[] = []
  if (memN > 0) {
    const word = memN === 1 ? 'event' : 'events'
    parts.push(
      `Review ${memN} candidate ${word} from the session. ` +
        `Call memory_write for 1-3 entries worth remembering across sessions — ` +
        `use type='episodic' with scope='task' for task-specific learnings, ` +
        `or type='procedural' with scope='project' or 'workspace' for reusable patterns.`
    )
  }
  if (gotchaDrafts.length > 0) {
    // TASK-998: route gotcha drafts to knowledge_create(type='gotcha'), not memory_write.
    const word = gotchaDrafts.length === 1 ? 'gotcha draft' : 'gotcha drafts'
    const needFeature = gotchaDrafts.some((c) => {
      const p = parseObservationPayload(c.payloadJson)
      return p?.needsFeature === true
    })
    parts.push(
      `${gotchaDrafts.length} ${word} (kind='gotcha_draft') were proposed from the session's decisions. ` +
        `Review each, refine the structured fields (trigger / context / business_rule / resolution), ` +
        `and call knowledge_create(type='gotcha') for ones worth keeping.` +
        (needFeature
          ? ` Some have no affectedFeatureId (the task has no REALIZES edge) — ask the human which feature before creating those.`
          : '')
    )
  }
  parts.push('Skip entirely if nothing here is worth keeping.')
  return parts.join(' ')
}

/**
 * TASK-998 — heuristic scaffold of a gotcha from one handoff decision string.
 * Deterministic, no LLM (the domain layer runs inside a sync DB transaction): it
 * splits the decision into a rule vs. resolution on the first rationale marker
 * ("because", "rationale:", a dash, or a colon) and carries the raw text so the
 * agent can refine the fields before the human confirms. `affectedFeatureId` is
 * supplied by the caller from the REALIZES edge; null sets `needsFeature`.
 */
export function draftGotchaFromDecision(
  decision: string,
  featureId: string | null
): {
  trigger: string
  context: string
  businessRule: string
  resolution: string
  affectedFeatureId: string | null
  needsFeature: boolean
  sourceDecision: string
} {
  const text = decision.trim()
  // Rationale markers separating the rule from its resolution: the words
  // because / so that, an em/en dash, a SPACE-flanked hyphen (" - "), or a colon.
  // The hyphen must be space-flanked so in-word hyphens ("source-of-truth") do
  // NOT trigger a split — the bug the bare `-` character class caused before.
  const marker = text.match(/\bbecause\b|\bso that\b|[—–]| - |:/i)
  let businessRule = text
  let resolution = ''
  if (marker && marker.index !== undefined && marker.index > 0) {
    businessRule = text.slice(0, marker.index).replace(/[\s,;:—–-]+$/, '').trim()
    resolution = text.slice(marker.index + marker[0].length).trim()
  }
  return {
    trigger: '',
    context: text,
    businessRule,
    resolution,
    affectedFeatureId: featureId,
    needsFeature: featureId === null,
    sourceDecision: text
  }
}
