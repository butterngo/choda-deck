import type { InstrumentedServer } from '../instrumented-server'
import { z } from 'zod'
import { textResponse } from './types'
import type { AgentMemoryOperations } from '../../../core/domain/interfaces/agent-memory-operations.interface'

export const register = (server: InstrumentedServer, svc: AgentMemoryOperations): void => {
  server.registerTool(
    'memory_recall',
    {
      description:
        'Recall memories across scopes (task → workspace → project → user), merged and ranked by relevance to `query` (BM25 over memory content), weighted by importance and decayed by age. Without `query`, ranked by importance × age decay. At least one scope ID must be provided. Read-only: recall does not change any memory.',
      inputSchema: {
        taskId: z.string().optional().describe('Recall task-scoped memories'),
        workspaceId: z.string().optional().describe('Recall workspace-scoped memories'),
        projectId: z.string().optional().describe('Recall project-scoped memories'),
        userId: z.string().optional().describe('Recall user-scoped memories'),
        tags: z.array(z.string()).optional().describe('Filter by tags (any match)'),
        limit: z.number().int().positive().optional().describe('Max memories to return'),
        query: z
          .string()
          .optional()
          .describe('Text to rank memories against, e.g. the current task title and body')
      }
    },
    async ({ taskId, workspaceId, projectId, userId, tags, limit, query }) => {
      if (!taskId && !workspaceId && !projectId && !userId) {
        return textResponse({ error: 'At least one scope ID (taskId, workspaceId, projectId, userId) is required' })
      }
      const memories = await svc.recallMemories({
        taskId,
        workspaceId,
        projectId,
        userId,
        tags,
        limit,
        query
      })
      return textResponse(memories)
    }
  )
}
