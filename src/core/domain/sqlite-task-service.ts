import Database from 'better-sqlite3'
import { KnowledgeLint, type KnowledgeLintInput, type KnowledgeLintReport } from './knowledge-lint'
import { OntologyRepository } from './ontology'
import * as sqliteVec from 'sqlite-vec'
import type { TaskService } from './task-service.interface'
import { fetchSinceFromSqlite } from '../sync/sync-source'
import { applyDeltaToSqlite } from '../sync/sync-sink'
import type { TableDelta } from '../sync/sync-pull'
import type { ApplyResult } from '../sync/sync-apply'
import { EmbeddingStore } from './embedding/embedding-store'
import { loadEmbeddingProvider } from './embedding/embedding-provider-factory'
import { KnowledgeLexicalIndex } from './embedding/lexical-index'
import type { EmbeddingProvider } from './embedding/embedding-provider.interface'
import type { SessionOperations } from './interfaces/session-repository.interface'
import type { ContextSourceOperations } from './interfaces/context-source-repository.interface'
import type { ConversationOperations } from './interfaces/conversation-repository.interface'
import type { InboxOperations } from './interfaces/inbox-repository.interface'
import type { ProjectOperations } from './interfaces/project-repository.interface'
import type { WorkspaceOperations } from './interfaces/workspace-repository.interface'
import type {
  InboxLifecycleOperations,
  InboxConvertInput,
  InboxConvertResult,
  InboxResearchResult
} from './interfaces/inbox-lifecycle.interface'
import type {
  ConversationLifecycleOperations,
  OpenConversationInput,
  DecideConversationInput,
  DecideConversationResult,
  SignoffConversationResult
} from './interfaces/conversation-lifecycle.interface'
import type {
  SessionLifecycleOperations,
  StartSessionInput,
  StartSessionResult,
  EndSessionInput,
  EndSessionResult,
  AbandonSessionResult,
  CheckpointSessionInput,
  CheckpointSessionResult,
  ResumeSessionResult
} from './interfaces/session-lifecycle.interface'
import { InboxLifecycleService } from './lifecycle/inbox-lifecycle-service'
import { ConversationLifecycleService } from './lifecycle/conversation-lifecycle-service'
import { SessionLifecycleService } from './lifecycle/session-lifecycle-service'
import { InvestigationLifecycleService } from './lifecycle/investigation-lifecycle-service'
import { InvestigationRepository } from './repositories/investigation-repository'
import type { InvestigationOperations } from './interfaces/investigation.interface'
import type {
  AddEvidenceInput,
  Evidence,
  Hypothesis,
  HypothesisStatus,
  Investigation,
  ResolveInvestigationInput,
  ResolveInvestigationResult,
  StartInvestigationInput
} from './investigation-types'
import {
  assertAcProof,
  flipAcCheckbox,
  type CheckAcItemInput,
  type CheckAcItemResult
} from './lifecycle/ac-check'
import {
  AmbiguousSessionError,
  NoActiveSessionError,
  SessionMismatchError,
  TaskNotFoundError
} from './lifecycle/errors'
import { KnowledgeService } from './knowledge-service'
import { KnowledgeRepository } from './repositories/knowledge-repository'
import { CodeRefRepository } from './repositories/code-ref-repository'
import type { KnowledgeOperations } from './interfaces/knowledge-operations.interface'
import type {
  CodeRefPrefixFilter,
  CodeRefRow,
  TouchesEdge,
  TouchesRelation,
  UpsertCodeRefInput
} from './code-ref-types'
import type {
  CreateKnowledgeInput,
  KnowledgeEntry,
  KnowledgeSource,
  KnowledgeListFilter,
  KnowledgeListItem,
  KnowledgeSearchFilter,
  KnowledgeSearchResult,
  KnowledgeVerifyResult,
  RegisterExistingKnowledgeInput,
  SupersedeKnowledgeInput,
  SupersedeKnowledgeResult,
  UpdateKnowledgeInput
} from './knowledge-types'
import type {
  Task,
  CreateTaskInput,
  UpdateTaskInput,
  TaskFilter,
  TaskDependency,
  OpenDependencyEdge,
  TaskStatusChange,
  Document,
  DocumentType,
  CreateDocumentInput,
  UpdateDocumentInput,
  Relationship,
  EdgeMeta,
  NeighborhoodNode,
  RelationType,
  Session,
  SessionStatus,
  CreateSessionInput,
  UpdateSessionInput,
  ContextSource,
  CreateContextSourceInput,
  UpdateContextSourceInput,
  Conversation,
  ConversationStatus,
  ConversationMessage,
  ConversationLink,
  ConversationLinkType,
  ConversationParticipant,
  ConversationAction,
  CreateConversationInput,
  UpdateConversationInput,
  CreateConversationMessageInput,
  CreateConversationActionInput,
  UpdateConversationActionInput,
  InboxItem,
  CreateInboxInput,
  UpdateInboxInput,
  InboxFilter
} from './task-types'

import { initSchema } from './repositories/schema'
import { ProjectRepository } from './repositories/project-repository'
import type {
  ProjectPatch,
  ProjectPurpose,
  ProjectRow,
  RemoveProjectResult
} from './repositories/project-repository'
import { WorkspaceRepository } from './repositories/workspace-repository'
import type { WorkspacePatch, WorkspaceRow } from './repositories/workspace-repository'
import { TaskRepository } from './repositories/task-repository'
import { DocumentRepository } from './repositories/document-repository'
import { TagRepository } from './repositories/tag-repository'
import { RelationshipRepository } from './repositories/relationship-repository'
import {
  KnowledgeContextService,
  type KnowledgeContextInput,
  type KnowledgeContextResult,
  type ServedKnowledgeRow
} from './knowledge-context'
import { SessionRepository } from './repositories/session-repository'
import { ContextSourceRepository } from './repositories/context-source-repository'
import { ConversationRepository } from './repositories/conversation-repository'
import { InboxRepository } from './repositories/inbox-repository'
import {
  DeployCheckRepository,
  type DeployCheckRow,
  type DeployChecks,
  type SetDeployCheckInput
} from './repositories/deploy-check-repository'
import type { DeployCheckOperations } from './interfaces/deploy-check-operations.interface'
import { ProjectMemberRepository } from './repositories/project-member-repository'
import { CounterRepository } from './repositories/counter-repository'
import { ToolInvocationsRepository } from './repositories/tool-invocations-repository'
import { SessionEventRepository } from './repositories/session-event-repository'
import { AgentMemoryRepository, type RankedMemory } from './repositories/agent-memory-repository'
import type {
  ToolInvocation,
  ToolInvocationAggregate,
  ToolInvocationWindow
} from './interfaces/tool-invocations-repository.interface'
import type { SessionEventOperations } from './interfaces/session-event-operations.interface'
import type {
  AgentMemoryOperations,
  MemoryWriteInput,
  MemoryRecallInput
} from './interfaces/agent-memory-operations.interface'

export interface SqliteTaskServiceOptions {
  // TASK-2253 — set when this service backs the HTTP remote: inbox ids become
  // INBOX-R-NNN so they cannot collide with a laptop's INBOX-NNN.
  remoteInboxIds?: boolean
}

export class SqliteTaskService
  implements
    TaskService,
    ProjectOperations,
    WorkspaceOperations,
    SessionOperations,
    ContextSourceOperations,
    ConversationOperations,
    InboxOperations,
    InboxLifecycleOperations,
    ConversationLifecycleOperations,
    SessionLifecycleOperations,
    KnowledgeOperations,
    SessionEventOperations,
    AgentMemoryOperations,
    InvestigationOperations,
    DeployCheckOperations
{
  private readonly db: Database.Database
  private readonly projects: ProjectRepository
  private readonly workspaces: WorkspaceRepository
  private readonly tasks: TaskRepository
  private readonly documents: DocumentRepository
  private readonly tagsRepo: TagRepository
  private readonly relationships: RelationshipRepository
  private readonly sessions: SessionRepository
  private readonly contextSources: ContextSourceRepository
  private readonly conversations: ConversationRepository
  private readonly inbox: InboxRepository
  private readonly projectMembers: ProjectMemberRepository
  private readonly deployChecks: DeployCheckRepository
  private readonly counters: CounterRepository
  private readonly toolInvocations: ToolInvocationsRepository
  private readonly sessionEvents: SessionEventRepository
  private readonly agentMemories: AgentMemoryRepository
  private readonly investigations: InvestigationRepository
  private readonly inboxLifecycle: InboxLifecycleService
  private readonly conversationLifecycle: ConversationLifecycleService
  private readonly sessionLifecycle: SessionLifecycleService
  private readonly investigationLifecycle: InvestigationLifecycleService
  private readonly knowledgeRepo: KnowledgeRepository
  private readonly knowledgeService: KnowledgeService
  private readonly codeRefs: CodeRefRepository
  private readonly embeddingStore: EmbeddingStore
  private readonly embeddingProviderPromise: Promise<EmbeddingProvider>
  private embeddingReadyPromise: Promise<void> | null = null

  constructor(dbPath: string, options: SqliteTaskServiceOptions = {}) {
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    const vecLoaded = loadVecExtension(this.db)
    initSchema(this.db)
    this.embeddingStore = new EmbeddingStore(this.db, vecLoaded)
    this.embeddingProviderPromise = loadEmbeddingProvider().catch((err) => {
      console.warn('[choda-deck] embedding provider load failed:', (err as Error).message)
      throw err
    })

    this.projects = new ProjectRepository(this.db)
    this.workspaces = new WorkspaceRepository(this.db)
    this.relationships = new RelationshipRepository(this.db)
    this.counters = new CounterRepository(this.db)
    this.toolInvocations = new ToolInvocationsRepository(this.db)
    this.sessionEvents = new SessionEventRepository(this.db)
    this.agentMemories = new AgentMemoryRepository(this.db)
    this.tasks = new TaskRepository(this.db, this.relationships, this.counters)
    this.documents = new DocumentRepository(this.db)
    this.tagsRepo = new TagRepository(this.db)
    this.sessions = new SessionRepository(this.db)
    this.contextSources = new ContextSourceRepository(this.db)
    this.conversations = new ConversationRepository(this.db)
    this.inbox = new InboxRepository(this.db, this.counters, {
      remoteIds: options.remoteInboxIds === true
    })
    this.projectMembers = new ProjectMemberRepository(this.db)
    this.deployChecks = new DeployCheckRepository(this.db)
    this.investigations = new InvestigationRepository(this.db, this.counters)
    this.investigationLifecycle = new InvestigationLifecycleService(
      this.db,
      this.investigations,
      this.sessions,
      this.sessionEvents
    )
    this.inboxLifecycle = new InboxLifecycleService(
      this.db,
      this.inbox,
      this.conversations,
      this.tasks
    )
    this.conversationLifecycle = new ConversationLifecycleService(
      this.db,
      this.conversations,
      this.tasks,
      this.sessions
    )
    this.codeRefs = new CodeRefRepository(this.db)
    this.sessionLifecycle = new SessionLifecycleService(
      this.db,
      this.sessions,
      this.contextSources,
      this.conversations,
      this.tasks,
      this.sessionEvents,
      this.relationships,
      this.codeRefs,
      (input) => this.recallMemoriesSync(input)
    )
    this.knowledgeRepo = new KnowledgeRepository(this.db)
    this.knowledgeService = new KnowledgeService({
      knowledge: this.knowledgeRepo,
      projects: this.projects,
      workspaces: this.workspaces,
      embeddingStore: this.embeddingStore,
      embeddingProvider: () => this.embeddingProviderPromise,
      edges: this.relationships,
      lexicalIndex: new KnowledgeLexicalIndex(this.db),
      ontology: new OntologyRepository(this.db)
    })
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  async initialize(): Promise<void> {
    /* schema bootstrapped in constructor */
  }
  async initializeAsync(): Promise<void> {
    if (this.embeddingReadyPromise) return this.embeddingReadyPromise
    this.embeddingReadyPromise = (async (): Promise<void> => {
      let provider: EmbeddingProvider
      try {
        provider = await this.embeddingProviderPromise
      } catch {
        return
      }
      const report = this.embeddingStore.ensureSchema(provider)
      if (report.reembeddedAll) {
        console.warn(
          `[choda-deck] embedding provider switched ${report.previousProviderId} → ${report.activeProviderId}; cleared per-row embeddings, run backfill to repopulate`
        )
      }
    })()
    return this.embeddingReadyPromise
  }
  async close(): Promise<void> {
    this.db.close()
  }

  // TASK-3636 — the provider knowledge search uses, shared with inbox_add's similarity.
  getEmbeddingProvider(): Promise<EmbeddingProvider> {
    return this.embeddingProviderPromise
  }

  async backup(absolutePath: string): Promise<void> {
    const escaped = absolutePath.replace(/'/g, "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }

  // ── Tool invocations (TASK-681) ────────────────────────────────────────────
  async recordToolInvocation(invocation: ToolInvocation): Promise<void> {
    await this.toolInvocations.recordToolInvocation(invocation)
  }
  async countToolInvocations(): Promise<number> {
    return this.toolInvocations.countToolInvocations()
  }
  async queryToolInvocations(window: ToolInvocationWindow): Promise<ToolInvocationAggregate[]> {
    return this.toolInvocations.queryToolInvocations(window)
  }

  async ensureProject(
    id: string,
    name: string,
    cwd: string,
    org?: string | null,
    purpose?: ProjectPurpose
  ): Promise<void> {
    this.projects.ensure(id, name, cwd, org, purpose)
  }

  async updateProject(id: string, patch: ProjectPatch): Promise<ProjectRow | null> {
    return this.projects.update(id, patch)
  }

  async getProject(id: string): Promise<ProjectRow | null> {
    return this.projects.get(id)
  }

  async listProjects(org?: string): Promise<ProjectRow[]> {
    return this.projects.list(org)
  }

  // TASK-2253 — remote membership on the SQLite backend; picked up by the HTTP
  // transport's scoping wrapper (server-bootstrap membershipOf) by name.
  async listProjectsForMember(member: string): Promise<string[]> {
    return this.projectMembers.listProjectsFor(member)
  }

  // TASK-2253 — the member CLI's repository on the SQLite backend.
  get memberRepository(): ProjectMemberRepository {
    return this.projectMembers
  }

  async removeProject(id: string): Promise<RemoveProjectResult> {
    return this.projects.remove(id)
  }
  async addWorkspace(
    projectId: string,
    id: string,
    label: string,
    cwd: string
  ): Promise<WorkspaceRow> {
    return this.workspaces.add(projectId, id, label, cwd)
  }
  async getWorkspace(id: string): Promise<WorkspaceRow | null> {
    return this.workspaces.get(id)
  }
  async findWorkspaces(projectId: string, includeArchived = false): Promise<WorkspaceRow[]> {
    return this.workspaces.findByProject(projectId, includeArchived)
  }
  async updateWorkspace(id: string, patch: WorkspacePatch): Promise<WorkspaceRow | null> {
    return this.workspaces.update(id, patch)
  }
  async archiveWorkspace(id: string): Promise<WorkspaceRow | null> {
    return this.workspaces.archive(id)
  }
  async unarchiveWorkspace(id: string): Promise<WorkspaceRow | null> {
    return this.workspaces.unarchive(id)
  }

  // ── Task operations ────────────────────────────────────────────────────────
  async createTask(input: CreateTaskInput): Promise<Task> {
    return this.tasks.create(input)
  }
  async updateTask(id: string, input: UpdateTaskInput): Promise<Task> {
    return this.tasks.update(id, input)
  }
  async deleteTask(id: string): Promise<void> {
    this.tasks.delete(id)
  }
  async getTask(id: string): Promise<Task | null> {
    return this.tasks.get(id)
  }
  async findTasks(filter: TaskFilter): Promise<Task[]> {
    return this.tasks.find(filter)
  }
  async getSubtasks(parentId: string): Promise<Task[]> {
    return this.tasks.getSubtasks(parentId)
  }
  async getPinnedTasks(): Promise<Task[]> {
    return this.tasks.getPinned()
  }
  async getDueTasks(date: string): Promise<Task[]> {
    return this.tasks.getDue(date)
  }
  async listStatusChanges(fromIso: string, toIso: string): Promise<TaskStatusChange[]> {
    return this.tasks.listStatusChanges(fromIso, toIso)
  }
  async addDependency(sourceId: string, targetId: string): Promise<void> {
    this.tasks.addDependency(sourceId, targetId)
  }
  async removeDependency(sourceId: string, targetId: string): Promise<void> {
    this.tasks.removeDependency(sourceId, targetId)
  }
  async getDependencies(taskId: string): Promise<TaskDependency[]> {
    return this.tasks.getDependencies(taskId)
  }
  async loadOpenDependencyEdges(): Promise<OpenDependencyEdge[]> {
    return this.tasks.loadOpenDependencyEdges()
  }

  // ── Document operations ────────────────────────────────────────────────────
  async createDocument(input: CreateDocumentInput): Promise<Document> {
    return this.documents.create(input)
  }
  async updateDocument(id: string, input: UpdateDocumentInput): Promise<Document> {
    return this.documents.update(id, input)
  }
  async deleteDocument(id: string): Promise<void> {
    this.documents.delete(id)
  }
  async getDocument(id: string): Promise<Document | null> {
    return this.documents.get(id)
  }
  async findDocuments(projectId: string, type?: DocumentType): Promise<Document[]> {
    return this.documents.findByProject(projectId, type)
  }

  // ── Tags ───────────────────────────────────────────────────────────────────
  async addTag(itemId: string, tag: string): Promise<void> {
    this.tagsRepo.add(itemId, tag)
  }
  async removeTag(itemId: string, tag: string): Promise<void> {
    this.tagsRepo.remove(itemId, tag)
  }
  async getTags(itemId: string): Promise<string[]> {
    return this.tagsRepo.getForItem(itemId)
  }
  async findByTag(tag: string): Promise<string[]> {
    return this.tagsRepo.findItemsByTag(tag)
  }

  // ── Relationships ──────────────────────────────────────────────────────────
  async addRelationship(
    fromId: string,
    toId: string,
    type: RelationType,
    meta?: EdgeMeta
  ): Promise<void> {
    this.relationships.add(fromId, toId, type, meta)
  }
  async removeRelationship(fromId: string, toId: string, type: RelationType): Promise<void> {
    this.relationships.remove(fromId, toId, type)
  }
  async getRelationships(itemId: string): Promise<Relationship[]> {
    return this.relationships.getForItem(itemId)
  }
  async getRelationshipsFrom(itemId: string, type?: RelationType): Promise<Relationship[]> {
    return this.relationships.getFrom(itemId, type)
  }
  async getRelationshipsTo(itemId: string, type?: RelationType): Promise<Relationship[]> {
    return this.relationships.getTo(itemId, type)
  }
  async getRelationshipsForNodes(ids: string[]): Promise<Relationship[]> {
    return this.relationships.getForNodeSet(ids)
  }

  // ── Session operations (M1) ────────────────────────────────────────────────
  async createSession(input: CreateSessionInput): Promise<Session> {
    return this.sessions.create(input)
  }
  async updateSession(id: string, input: UpdateSessionInput): Promise<Session> {
    return this.sessions.update(id, input)
  }
  async getSession(id: string): Promise<Session | null> {
    return this.sessions.get(id)
  }
  async findSessions(projectId: string, status?: SessionStatus): Promise<Session[]> {
    return this.sessions.findByProject(projectId, status)
  }
  async getActiveSession(projectId: string, workspaceId?: string): Promise<Session | null> {
    return this.sessions.getActive(projectId, workspaceId)
  }
  async deleteSession(id: string): Promise<void> {
    this.sessions.delete(id)
  }

  // ── Context source operations (M1) ─────────────────────────────────────────
  async createContextSource(input: CreateContextSourceInput): Promise<ContextSource> {
    return this.contextSources.create(input)
  }
  async updateContextSource(id: string, input: UpdateContextSourceInput): Promise<ContextSource> {
    return this.contextSources.update(id, input)
  }
  async getContextSource(id: string): Promise<ContextSource | null> {
    return this.contextSources.get(id)
  }
  async findContextSources(projectId: string, activeOnly = false): Promise<ContextSource[]> {
    return this.contextSources.findByProject(projectId, activeOnly)
  }
  async deleteContextSource(id: string): Promise<void> {
    this.contextSources.delete(id)
  }

  // ── Conversation operations (M1) ───────────────────────────────────────────
  async createConversation(input: CreateConversationInput): Promise<Conversation> {
    return this.conversations.create(input)
  }
  async updateConversation(id: string, input: UpdateConversationInput): Promise<Conversation> {
    return this.conversations.update(id, input)
  }
  async getConversation(id: string): Promise<Conversation | null> {
    return this.conversations.get(id)
  }
  async findConversations(projectId: string, status?: ConversationStatus): Promise<Conversation[]> {
    return this.conversations.findByProject(projectId, status)
  }
  async deleteConversation(id: string): Promise<void> {
    this.conversations.delete(id)
  }

  async addConversationParticipant(conversationId: string, name: string): Promise<void> {
    this.conversations.addParticipant(conversationId, name)
  }
  async removeConversationParticipant(conversationId: string, name: string): Promise<void> {
    this.conversations.removeParticipant(conversationId, name)
  }
  async getConversationParticipants(conversationId: string): Promise<ConversationParticipant[]> {
    return this.conversations.getParticipants(conversationId)
  }

  async addConversationMessage(
    input: CreateConversationMessageInput
  ): Promise<ConversationMessage> {
    return this.conversations.addMessage(input)
  }
  async getConversationMessages(conversationId: string): Promise<ConversationMessage[]> {
    return this.conversations.getMessages(conversationId)
  }
  // TASK-1067 — refold the header from the message log. Called after a sync merge
  // appends conversation_messages so the derived header converges on every node.
  recomputeConversationHeader(conversationId: string): void {
    this.conversations.recomputeHeader(conversationId)
  }
  async markConversationMessageRead(messageId: string, participantName: string): Promise<void> {
    this.conversations.markMessageRead(messageId, participantName)
  }

  async addConversationAction(input: CreateConversationActionInput): Promise<ConversationAction> {
    return this.conversations.addAction(input)
  }
  async updateConversationAction(
    id: string,
    input: UpdateConversationActionInput
  ): Promise<ConversationAction> {
    return this.conversations.updateAction(id, input)
  }
  async getConversationActions(conversationId: string): Promise<ConversationAction[]> {
    return this.conversations.getActions(conversationId)
  }

  async linkConversation(
    conversationId: string,
    linkedType: ConversationLinkType,
    linkedId: string
  ): Promise<void> {
    this.conversations.link(conversationId, linkedType, linkedId)
  }
  async unlinkConversation(
    conversationId: string,
    linkedType: ConversationLinkType,
    linkedId: string
  ): Promise<void> {
    this.conversations.unlink(conversationId, linkedType, linkedId)
  }
  async getConversationLinks(conversationId: string): Promise<ConversationLink[]> {
    return this.conversations.getLinks(conversationId)
  }
  async findConversationsByLink(
    linkedType: ConversationLinkType,
    linkedId: string
  ): Promise<Conversation[]> {
    return this.conversations.findByLink(linkedType, linkedId)
  }

  // ── Inbox ──────────────────────────────────────────────────────────────────
  async fetchSince(since: number): Promise<TableDelta[]> {
    return fetchSinceFromSqlite(this.db, since)
  }

  async applyDelta(deltas: TableDelta[], origin: string): Promise<ApplyResult> {
    return applyDeltaToSqlite(this.db, deltas, origin)
  }

  // ADR-030 Phase 3 (979b) — raw DB handle for the sync write-through wrapper
  // (laptop sync mode only). The wrapper needs canonical-row reads, Lamport
  // stamping, and pending_ops access that the domain methods don't expose. Not
  // part of any interface; used solely by wrapWithSyncWriteThrough.
  get syncDatabase(): Database.Database {
    return this.db
  }

  async createInbox(input: CreateInboxInput): Promise<InboxItem> {
    return this.inbox.create(input)
  }
  async updateInbox(id: string, input: UpdateInboxInput): Promise<InboxItem> {
    return this.inbox.update(id, input)
  }
  async getInbox(id: string): Promise<InboxItem | null> {
    return this.inbox.get(id)
  }
  async findInbox(filter: InboxFilter): Promise<InboxItem[]> {
    return this.inbox.find(filter)
  }
  async deleteInbox(id: string): Promise<void> {
    this.inbox.delete(id)
  }

  // ── Inbox lifecycle (composite, transactional) ─────────────────────────────
  async startInboxResearch(id: string, researcher: string): Promise<InboxResearchResult> {
    return this.inboxLifecycle.startInboxResearch(id, researcher)
  }
  async convertInboxToTask(id: string, input: InboxConvertInput): Promise<InboxConvertResult> {
    return this.inboxLifecycle.convertInboxToTask(id, input)
  }
  async archiveInbox(id: string, reason?: string): Promise<InboxItem> {
    return this.inboxLifecycle.archiveInbox(id, reason)
  }

  // TASK-2605 — deploy checklist ticks per goal and environment.
  async setDeployCheck(input: SetDeployCheckInput): Promise<DeployCheckRow> {
    return this.deployChecks.set(input)
  }
  async listDeployChecks(goalTaskId: string): Promise<DeployChecks> {
    return this.deployChecks.list(goalTaskId)
  }

  // ── Conversation lifecycle (composite, transactional) ──────────────────────
  async openConversation(input: OpenConversationInput): Promise<Conversation> {
    return this.conversationLifecycle.openConversation(input)
  }
  async decideConversation(
    id: string,
    input: DecideConversationInput
  ): Promise<DecideConversationResult> {
    return this.conversationLifecycle.decideConversation(id, input)
  }
  async signoffConversation(id: string, name: string): Promise<SignoffConversationResult> {
    return this.conversationLifecycle.signoffConversation(id, name)
  }
  async reopenConversation(id: string): Promise<Conversation> {
    return this.conversationLifecycle.reopenConversation(id)
  }

  // ── Session lifecycle (composite, transactional) ──────────────────────────
  async startSession(input: StartSessionInput): Promise<StartSessionResult> {
    return this.sessionLifecycle.startSession(input)
  }
  async endSession(id: string, input: EndSessionInput): Promise<EndSessionResult> {
    return this.sessionLifecycle.endSession(id, input)
  }
  async abandonSession(id: string, reason: string): Promise<AbandonSessionResult> {
    return this.sessionLifecycle.abandonSession(id, reason)
  }
  async checkpointSession(
    id: string,
    input: CheckpointSessionInput
  ): Promise<CheckpointSessionResult> {
    return this.sessionLifecycle.checkpointSession(id, input)
  }
  async resumeSession(id: string): Promise<ResumeSessionResult> {
    return this.sessionLifecycle.resumeSession(id)
  }

  // ── Investigation lifecycle (ADR-035, stdio-only) ──────────────────────────
  async startInvestigation(input: StartInvestigationInput): Promise<Investigation> {
    return this.investigationLifecycle.startInvestigation(input)
  }
  async addHypothesis(investigationId: string, description: string): Promise<Hypothesis> {
    return this.investigationLifecycle.addHypothesis(investigationId, description)
  }
  async setHypothesisStatus(hypothesisId: string, status: HypothesisStatus): Promise<Hypothesis> {
    return this.investigationLifecycle.setHypothesisStatus(hypothesisId, status)
  }
  async addEvidence(input: AddEvidenceInput): Promise<Evidence> {
    return this.investigationLifecycle.addEvidence(input)
  }
  async resolveInvestigation(
    id: string,
    input: ResolveInvestigationInput
  ): Promise<ResolveInvestigationResult> {
    return this.investigationLifecycle.resolveInvestigation(id, input)
  }
  async getInvestigation(id: string): Promise<Investigation | null> {
    return this.investigationLifecycle.getInvestigation(id)
  }

  // ── Knowledge ─────────────────────────────────────────────────────────────
  async createKnowledge(input: CreateKnowledgeInput): Promise<KnowledgeEntry> {
    return this.knowledgeService.createKnowledge(input)
  }
  async registerExistingKnowledge(input: RegisterExistingKnowledgeInput): Promise<KnowledgeEntry> {
    return this.knowledgeService.registerExistingKnowledge(input)
  }
  async readKnowledgeSource(slug: string): Promise<KnowledgeSource | null> {
    return this.knowledgeService.readKnowledgeSource(slug)
  }

  async getKnowledge(slug: string): Promise<KnowledgeEntry | null> {
    return this.knowledgeService.getKnowledge(slug)
  }
  async listKnowledge(filter?: KnowledgeListFilter): Promise<KnowledgeListItem[]> {
    return this.knowledgeService.listKnowledge(filter)
  }
  async updateKnowledge(input: UpdateKnowledgeInput): Promise<KnowledgeEntry> {
    return this.knowledgeService.updateKnowledge(input)
  }
  async verifyKnowledge(slug: string): Promise<KnowledgeVerifyResult> {
    return this.knowledgeService.verifyKnowledge(slug)
  }
  async deleteKnowledge(slug: string): Promise<{ slug: string; deletedFile: boolean }> {
    return this.knowledgeService.deleteKnowledge(slug)
  }
  async supersedeKnowledge(input: SupersedeKnowledgeInput): Promise<SupersedeKnowledgeResult> {
    return this.knowledgeService.supersedeKnowledge(input)
  }
  async getKnowledgeContext(input: KnowledgeContextInput): Promise<KnowledgeContextResult> {
    return new KnowledgeContextService(this.db, this.relationships, (q, k, f) =>
      this.knowledgeService.searchKnowledge(q, k, f)
    ).build(input)
  }
  async getServedKnowledge(sessionId: string): Promise<ServedKnowledgeRow[]> {
    return new KnowledgeContextService(this.db, this.relationships, (q, k, f) =>
      this.knowledgeService.searchKnowledge(q, k, f)
    ).served(sessionId)
  }
  async lintKnowledge(input: KnowledgeLintInput): Promise<KnowledgeLintReport> {
    return new KnowledgeLint(this.db, {
      isStale: async (slug) => (await this.knowledgeService.getKnowledge(slug))?.isStale ?? false
    }).run(input)
  }
  async getNeighborhood(
    nodeId: string,
    depth: number,
    types?: RelationType[]
  ): Promise<NeighborhoodNode[]> {
    return this.relationships.getNeighborhood(nodeId, depth, types)
  }
  searchKnowledge(
    query: string,
    k?: number,
    filter?: KnowledgeSearchFilter
  ): Promise<KnowledgeSearchResult> {
    return this.knowledgeService.searchKnowledge(query, k, filter)
  }

  // ── Code refs + TOUCHES edges (TASK-988) ────────────────────────────────────
  async upsertCodeRef(input: UpsertCodeRefInput): Promise<CodeRefRow> {
    return this.codeRefs.upsert(input, new Date().toISOString().slice(0, 10))
  }
  async getCodeRef(slug: string): Promise<CodeRefRow | null> {
    return this.codeRefs.get(slug)
  }
  async listCodeRefsByPrefix(filter: CodeRefPrefixFilter): Promise<CodeRefRow[]> {
    return this.codeRefs.listByPrefix(filter)
  }
  async addTouches(taskId: string, codeRefSlug: string, relation: TouchesRelation): Promise<void> {
    this.codeRefs.addTouches(taskId, codeRefSlug, relation)
  }
  async getTouchesForTask(taskId: string): Promise<TouchesEdge[]> {
    return this.codeRefs.getTouchesForTask(taskId)
  }
  async getTouchesForCodeRef(codeRefSlug: string): Promise<TouchesEdge[]> {
    return this.codeRefs.getTouchesForCodeRef(codeRefSlug)
  }

  // ── Session Events ─────────────────────────────────────────────────────────
  async createSessionEvent(
    input: import('./task-types').CreateSessionEventInput
  ): Promise<import('./task-types').SessionEvent> {
    return this.sessionEvents.create(input)
  }

  async listSessionEvents(
    sessionId: string,
    eventType?: import('./task-types').SessionEventType,
    limit?: number
  ): Promise<import('./task-types').SessionEvent[]> {
    const all = this.sessionEvents.listBySession(sessionId, eventType)
    return limit !== undefined ? all.slice(0, limit) : all
  }

  // ADR-029 channel 2: narrow body-lock bypass — flip one AC checkbox and emit
  // an `ac_check` observation event in a single transaction. The MCP layer
  // (ac-check.ts) resolves cwd → workspaceId before calling; this method takes
  // an already-resolved workspaceId (or undefined to match any active session
  // in the project).
  /**
   * TASK-1577 — pick the session an ac_check belongs to, or refuse.
   *
   * The old path was `getActive(...)`, i.e. `ORDER BY started_at DESC LIMIT 1`.
   * A workspace may hold several active sessions — `session_start` says so in
   * as many words — so that silently attributed a tick to whichever session
   * started last. On 2026-08-05 it attributed one to a different agent's
   * session, and because the resolved id is echoed in the response, passing it
   * to `session_end` ended that agent's session and flipped their task to
   * IMPLEMENTED. The tick landed on the right task; the attribution did not.
   *
   * Named explicitly -> used verbatim, after checking it is real, active and in
   * the resolved workspace. A named session that fails any of those is an
   * ERROR, never a quiet fall back to the guess — falling back would reintroduce
   * exactly the substitution the caller was trying to prevent by naming it.
   */
  private resolveAcSession(
    projectId: string,
    input: CheckAcItemInput
  ): import('./task-types').Session {
    if (input.sessionId !== undefined) {
      const named = this.sessions.get(input.sessionId)
      if (!named) throw new SessionMismatchError(input.sessionId, 'does not exist')
      if (named.status !== 'active') {
        throw new SessionMismatchError(input.sessionId, `is ${named.status}, not active`)
      }
      if (named.projectId !== projectId) {
        throw new SessionMismatchError(
          input.sessionId,
          `belongs to project ${named.projectId}, not ${projectId}`
        )
      }
      if (input.workspaceId !== undefined && named.workspaceId !== input.workspaceId) {
        throw new SessionMismatchError(
          input.sessionId,
          `is in workspace ${named.workspaceId ?? 'none'}, but cwd resolved to ${input.workspaceId}`
        )
      }
      return named
    }

    const active = this.sessions.findActive(projectId, input.workspaceId)
    if (active.length === 0) {
      throw new NoActiveSessionError(projectId, input.workspaceId ?? null)
    }
    if (active.length > 1) {
      throw new AmbiguousSessionError(
        input.workspaceId ?? null,
        active.map((s) => s.id)
      )
    }
    // Exactly one: unchanged from before, which is the ordinary case and must
    // stay silent.
    return active[0] as import('./task-types').Session
  }

  async checkAcItem(input: CheckAcItemInput): Promise<CheckAcItemResult> {
    const task = this.tasks.get(input.taskId)
    if (!task) throw new TaskNotFoundError(input.taskId)

    const { newBody, item } = flipAcCheckbox(task.body ?? '', task.id, input.acIndex)
    assertAcProof(task.id, input.acIndex, item.text, input.method, input.ref)
    const proof = {
      ...(input.method !== undefined ? { method: input.method } : {}),
      ...(input.ref !== undefined ? { ref: input.ref } : {})
    }

    // TASK-1577 — resolving WHICH session is the part that caused damage, so it
    // is spelled out rather than left to a LIMIT 1.
    const session = this.resolveAcSession(task.projectId, input)

    const tx = this.db.transaction((): CheckAcItemResult => {
      this.tasks.update(task.id, { body: newBody })
      const event = this.sessionEvents.create({
        sessionId: session.id,
        eventType: 'observation',
        payloadJson: JSON.stringify({
          kind: 'ac_check',
          taskId: task.id,
          acIndex: input.acIndex,
          text: item.text,
          evidence: input.evidence,
          sessionId: session.id,
          ...proof
        }),
        memoryCandidate: false
      })
      return {
        taskId: task.id,
        acIndex: input.acIndex,
        text: item.text,
        evidence: input.evidence,
        eventId: event.id,
        sessionId: session.id,
        ...proof
      }
    })
    return tx()
  }

  // ── Agent Memories ─────────────────────────────────────────────────────────
  async writeMemory(input: MemoryWriteInput): Promise<import('./task-types').AgentMemory> {
    return this.agentMemories.create(input)
  }

  async recallMemories(input: MemoryRecallInput): Promise<import('./task-types').AgentMemory[]> {
    return this.recallMemoriesSync(input)
  }

  // TASK-3255 — each scope is ranked in SQL (BM25 × importance × age decay, see
  // AgentMemoryRepository.rank); the merge keeps that order. Scores of different
  // scopes compare because bm25 statistics span the whole agent_memories_fts
  // table. Recall writes nothing: recall_count is no longer bumped.
  private recallMemoriesSync(input: MemoryRecallInput): import('./task-types').AgentMemory[] {
    const { taskId, workspaceId, projectId, userId, tags, limit, query } = input
    const seen = new Set<string>()
    const merged: RankedMemory[] = []
    const ts = new Date().toISOString()

    const collect = (scopeType: import('./task-types').MemoryScopeType, scopeId: string): void => {
      const rows = this.agentMemories.rank({ scopeType, scopeId, tags, limit, query, now: ts })
      for (const row of rows) {
        if (!seen.has(row.memory.id)) {
          seen.add(row.memory.id)
          merged.push(row)
        }
      }
    }

    if (taskId) collect('task', taskId)
    if (workspaceId) collect('workspace', workspaceId)
    if (projectId) collect('project', projectId)
    if (userId) collect('user', userId)

    merged.sort((a, b) => Number(b.matched) - Number(a.matched) || b.score - a.score)

    const result = limit !== undefined ? merged.slice(0, limit) : merged
    return result.map((r) => r.memory)
  }

  async markMemoryPromoted(memoryId: string, adrSlug: string): Promise<void> {
    this.agentMemories.promoteMarkPromoted(memoryId, adrSlug)
  }
}

// Loads the sqlite-vec native extension on the given connection. Returns false
// if the platform binary is missing (e.g. user did not install optional native
// pkg) — embedding features then degrade gracefully.
function loadVecExtension(db: Database.Database): boolean {
  try {
    sqliteVec.load(db)
    return true
  } catch (err) {
    console.warn(
      '[choda-deck] sqlite-vec extension not loaded — semantic search disabled:',
      (err as Error).message
    )
    return false
  }
}
