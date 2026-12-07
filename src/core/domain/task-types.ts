// Task management types — pure types, zero runtime dependencies

export type TaskStatus = 'TODO' | 'READY' | 'IN-PROGRESS' | 'IMPLEMENTED' | 'DONE' | 'CANCELLED'
export type TaskPriority = 'critical' | 'high' | 'medium' | 'low'
// ADR-NNN Pillar 3 graph edges. The first four are the original task/tech edges;
// the last five are TASK-992's first-class knowledge-graph edges, all stored in
// the generic `relationships` table (from_id, to_id, type) which carries no `type`
// CHECK — so adding a future edge type needs no DB migration, only a widening here.
// (TOUCHES lives in its own table, TASK-988, because it carries a relation attribute.)
export type RelationType =
  | 'DEPENDS_ON'
  | 'IMPLEMENTS'
  | 'USES_TECH'
  | 'DECIDED_BY'
  | 'REALIZES'
  | 'ABOUT'
  | 'PINS'
  | 'IN'
  | 'INTEGRATES_WITH'
  // TASK-2341: gotcha slug → code_ref slug it guards; session_start surfaces it.
  | 'GUARDS'
  // TASK-3906: newer note → the note it replaces. The old note keeps its text;
  // search hides it unless includeHistory.
  | 'SUPERSEDES'

/** TASK-3907 — one node reached by graph_neighborhood. */
export interface NeighborhoodNode {
  nodeId: string
  /** Hops from the start node (1 or 2). */
  depth: number
  /** The node the edge was walked from. */
  via: string
  edgeType: RelationType
  /** 'out' = via → node, 'in' = node → via. */
  direction: 'out' | 'in'
}

/** TASK-3906 — who or what wrote an edge. 'legacy' = written before edges were stamped. */
export type EdgeSource = 'session' | 'task' | 'user' | 'system' | 'legacy'

export const EDGE_SOURCES: readonly EdgeSource[] = ['session', 'task', 'user', 'system', 'legacy']

export interface EdgeMeta {
  source?: EdgeSource
  confidence?: number | null
  /** ISO timestamp; defaults to now. */
  validFrom?: string
}
export type DocumentType = 'adr' | 'guide' | 'spec' | 'note' | 'research'

export const TASK_STATUSES: TaskStatus[] = [
  'TODO',
  'READY',
  'IN-PROGRESS',
  'IMPLEMENTED',
  'DONE',
  'CANCELLED'
]

// Statuses that "resolve" a task for the blockedBy DAG: a blocker in any of
// these no longer blocks its dependents, and is excluded from the READY filter.
// IMPLEMENTED counts as resolved — code is written, so downstream parallel work
// can proceed before the implemented task is reviewed + mastered (→ DONE).
export const RESOLVED_STATUSES: TaskStatus[] = ['IMPLEMENTED', 'DONE', 'CANCELLED']

export interface Project {
  id: string
  name: string
  cwd: string
}

export interface Document {
  id: string
  projectId: string
  type: DocumentType
  title: string
  filePath: string | null
  createdAt: string
  updatedAt: string
}

export interface Tag {
  itemId: string
  tag: string
}

export interface Relationship {
  fromId: string
  toId: string
  type: RelationType
}

export interface Task {
  id: string
  projectId: string
  parentTaskId: string | null
  title: string
  status: TaskStatus
  priority: TaskPriority | null
  labels: string[]
  dueDate: string | null
  pinned: boolean
  filePath: string | null
  body: string | null
  blockedBy: string[]
  // TASK-2246 — the team member the task is assigned to (Keycloak
  // preferred_username); set by the converter on the laptop, synced to the remote.
  assignee: string | null
  createdAt: string
  updatedAt: string
}

export interface TaskDependency {
  sourceId: string
  targetId: string
}

/**
 * TASK-3257 — one DEPENDS_ON edge whose waiting task is open (TODO, READY,
 * IN-PROGRESS): `taskId` is blocked by `blockerId`. `blockerStatus` is null when
 * the blocker row does not exist. The blocker may sit in any project.
 */
export interface OpenDependencyEdge {
  taskId: string
  blockerId: string
  blockerStatus: TaskStatus | null
}

/** TASK-2670 — one row of task_status_changes: a status that actually changed. */
export interface TaskStatusChange {
  id: number
  taskId: string
  fromStatus: TaskStatus
  toStatus: TaskStatus
  at: string
}

export interface CreateTaskInput {
  id?: string
  projectId: string
  parentTaskId?: string
  title: string
  status?: TaskStatus
  priority?: TaskPriority
  labels?: string[]
  dueDate?: string
  filePath?: string
  body?: string
  blockedBy?: string[]
  assignee?: string | null
}

export interface UpdateTaskInput {
  title?: string
  status?: TaskStatus
  priority?: TaskPriority | null
  parentTaskId?: string | null
  labels?: string[]
  dueDate?: string | null
  pinned?: boolean
  filePath?: string | null
  body?: string | null
  blockedBy?: string[]
  assignee?: string | null
}

export interface TaskBlocker {
  id: string
  type: 'subtask' | 'dependency'
  status: TaskStatus
  title: string
}

export class TaskBlockedError extends Error {
  readonly blockers: TaskBlocker[]
  readonly taskId: string
  constructor(taskId: string, blockers: TaskBlocker[]) {
    const lines = blockers.map((b) => `  - ${b.id} [${b.type}, ${b.status}] ${b.title}`)
    super(
      `Task ${taskId} cannot be marked DONE — ${blockers.length} blocker(s) not done:\n${lines.join('\n')}`
    )
    this.name = 'TaskBlockedError'
    this.taskId = taskId
    this.blockers = blockers
  }
}

export interface TaskFilter {
  projectId?: string
  status?: TaskStatus
  priority?: TaskPriority
  parentTaskId?: string
  pinned?: boolean
  dueBefore?: string
  query?: string
  labels?: string[]
  assignee?: string
  limit?: number
}

export interface CreateDocumentInput {
  id?: string
  projectId: string
  type: DocumentType
  title: string
  filePath?: string
}

export interface UpdateDocumentInput {
  title?: string
  type?: DocumentType
  filePath?: string | null
}

// ── Sessions (L3 — Session Lifecycle) ────────────────────────────────────────

export type SessionStatus = 'active' | 'completed'

export interface SessionHandoff {
  commits?: string[]
  decisions?: string[]
  resumePoint?: string
  looseEnds?: string[]
  tasksUpdated?: string[]
  /**
   * Set by `abandonSession` (failure path) — distinguishes from `endSession` (success/done path).
   */
  failureReason?: string
  testResults?: {
    passed: string[]
    skipped: string[]
  }
}

export interface SessionCheckpoint {
  resumePoint?: string
  notes?: string
  lastConversationId?: string
  dirtyFiles?: string[]
  lastCommit?: string
}

export interface Session {
  id: string
  projectId: string
  workspaceId: string | null
  taskId: string | null
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  /**
   * TASK-985 (ADR-031) — Claude Code transcript session UUID, captured at
   * session_start. Used at session_end to locate `~/.claude/projects/<cwd-slug>/<id>.jsonl`
   * for deterministic resumePoint derivation. null when the caller did not supply it
   * (falls back to heuristic correlation by cwd-slug + time window).
   */
  ccSessionId: string | null
  handoff: SessionHandoff | null
  checkpoint: SessionCheckpoint | null
  checkpointAt: string | null
  createdAt: string
}

export interface CreateSessionInput {
  id?: string
  projectId: string
  workspaceId?: string
  taskId?: string
  startedAt?: string
  status?: SessionStatus
  handoff?: SessionHandoff
  ccSessionId?: string
}

export interface UpdateSessionInput {
  endedAt?: string | null
  status?: SessionStatus
  taskId?: string | null
  handoff?: SessionHandoff | null
  checkpoint?: SessionCheckpoint | null
  checkpointAt?: string | null
}

// ── Context sources (L1 — Context Engine) ───────────────────────────────────

export type ContextSourceType = 'file' | 'sqlite_query' | 'mcp_tool'
export type ContextCategory = 'who' | 'what' | 'how' | 'state' | 'decisions'

export interface ContextSource {
  id: string
  projectId: string
  sourceType: ContextSourceType
  sourcePath: string
  label: string
  category: ContextCategory
  priority: number
  isActive: boolean
}

export interface CreateContextSourceInput {
  id?: string
  projectId: string
  sourceType: ContextSourceType
  sourcePath: string
  label: string
  category: ContextCategory
  priority?: number
  isActive?: boolean
}

export interface UpdateContextSourceInput {
  sourceType?: ContextSourceType
  sourcePath?: string
  label?: string
  category?: ContextCategory
  priority?: number
  isActive?: boolean
}

// ── Conversations (L2 — Conversation Protocol) ──────────────────────────────

export type ConversationStatus = 'open' | 'decided'
export type ConversationLinkType = 'task' | 'adr' | 'commit' | 'inbox' | 'session'
export type ConversationActionStatus = 'pending' | 'done'

export interface Conversation {
  id: string
  projectId: string
  title: string
  status: ConversationStatus
  createdBy: string
  decisionSummary: string | null
  signedOff: string[]
  createdAt: string
  decidedAt: string | null
}

export interface ConversationParticipant {
  conversationId: string
  name: string
}

// TASK-1067 — a conversation is an append-only log. `decision` and `signoff`
// turns are messages too; the conversation header (status/decisionSummary/
// signedOff) is a fold over these. Plain chat turns are `message`.
export type ConversationMessageKind = 'message' | 'decision' | 'signoff'

export interface ConversationMessage {
  id: string
  conversationId: string
  authorName: string
  content: string
  kind: ConversationMessageKind
  readBy: string[]
  createdAt: string
}

export interface ConversationLink {
  conversationId: string
  linkedType: ConversationLinkType
  linkedId: string
}

export interface ConversationAction {
  id: string
  conversationId: string
  assignee: string
  description: string
  status: ConversationActionStatus
  linkedTaskId: string | null
  createdAt: string
}

export interface CreateConversationInput {
  id?: string
  projectId: string
  title: string
  createdBy: string
  status?: ConversationStatus
  participants?: Array<{ name: string }>
  ownerType?: 'interactive' | null
  ownerSessionId?: string | null
}

export interface UpdateConversationInput {
  title?: string
  status?: ConversationStatus
  decisionSummary?: string | null
  decidedAt?: string | null
}

export interface CreateConversationMessageInput {
  id?: string
  conversationId: string
  authorName: string
  content: string
  // Defaults to 'message' when omitted (plain chat turn).
  kind?: ConversationMessageKind
}

export interface CreateConversationActionInput {
  id?: string
  conversationId: string
  assignee: string
  description: string
  status?: ConversationActionStatus
  linkedTaskId?: string
}

export interface UpdateConversationActionInput {
  status?: ConversationActionStatus
  linkedTaskId?: string | null
}

// ── Inbox ────────────────────────────────────────────────────────────────────

export type InboxStatus = 'raw' | 'researching' | 'ready' | 'converted' | 'archived'

export const INBOX_STATUSES: InboxStatus[] = [
  'raw',
  'researching',
  'ready',
  'converted',
  'archived'
]

export interface InboxItem {
  id: string
  projectId: string | null
  // Nullable app-level scope (ADR-032 Pillar 6). null = domain-level (not yet
  // localized); filled progressively as research identifies the app.
  workspaceId: string | null
  content: string
  status: InboxStatus
  linkedTaskId: string | null
  // TASK-2245 — the team member who captured it on choda-remote (their
  // Keycloak preferred_username). null for local captures and older rows.
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateInboxInput {
  projectId: string
  content: string
  workspaceId?: string | null
  linkedTaskId?: string
  createdBy?: string | null
}

export interface UpdateInboxInput {
  content?: string
  status?: InboxStatus
  workspaceId?: string | null
  linkedTaskId?: string | null
}

export interface InboxFilter {
  projectId?: string | null
  workspaceId?: string | null
  status?: InboxStatus
}

// ── Agent Memory Layer (Phase 1 — ADR-023) ──────────────────────────────────

export type SessionEventType =
  | 'tool_call'
  | 'decision'
  | 'observation'
  | 'task_update'
  | 'memory_write'
  | 'memory_recall'

export interface SessionEvent {
  id: string
  sessionId: string
  eventType: SessionEventType
  payloadJson: string | null
  memoryCandidate: boolean
  createdAt: string
}

export interface CreateSessionEventInput {
  id?: string
  sessionId: string
  eventType: SessionEventType
  payloadJson?: string
  memoryCandidate?: boolean
}

export type MemoryScopeType = 'user' | 'project' | 'workspace' | 'task'
export type MemoryType = 'episodic' | 'procedural'

export interface AgentMemory {
  id: string
  scopeType: MemoryScopeType
  scopeId: string
  memoryType: MemoryType
  content: string
  tags: string[]
  importance: number
  sourceSessionId: string | null
  sourceEventIds: string[]
  createdAt: string
  lastRecalledAt: string | null
  recallCount: number
}

export interface CreateAgentMemoryInput {
  id?: string
  scopeType: MemoryScopeType
  scopeId: string
  memoryType: MemoryType
  content: string
  tags?: string[]
  importance?: number
  sourceSessionId?: string
  sourceEventIds?: string[]
}

export interface MemoryRecallQuery {
  scopeType: MemoryScopeType
  scopeId: string
  memoryType?: MemoryType
  tags?: string[]
  limit?: number
  /** Free text ranked against memory content by BM25 (TASK-3255). */
  query?: string
  /** ISO time the age decay is measured from. Defaults to the current time. */
  now?: string
  /** Overrides MEMORY_HALF_LIFE_DAYS — only the half-life sweep passes it. */
  halfLifeDays?: number
}
