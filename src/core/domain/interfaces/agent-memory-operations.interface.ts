import type { AgentMemory, MemoryScopeType, MemoryType } from '../task-types'

export interface MemoryWriteInput {
  scopeType: MemoryScopeType
  scopeId: string
  memoryType: MemoryType
  content: string
  tags?: string[]
  importance?: number
  sourceSessionId?: string
  sourceEventIds?: string[]
}

export interface MemoryRecallInput {
  taskId?: string
  workspaceId?: string
  projectId?: string
  userId?: string
  tags?: string[]
  limit?: number
  /** Free text the memories are ranked against by BM25 (TASK-3255). */
  query?: string
}

export interface AgentMemoryOperations {
  writeMemory(input: MemoryWriteInput): Promise<AgentMemory>
  recallMemories(input: MemoryRecallInput): Promise<AgentMemory[]>
  markMemoryPromoted(memoryId: string, adrSlug: string): Promise<void>
}
