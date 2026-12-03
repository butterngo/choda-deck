import type { InstrumentedServer } from '../instrumented-server'
import { z } from 'zod'
import { textResponse } from './types'
import { LifecycleError } from '../../../core/domain/lifecycle/errors'
import type { InboxOperations } from '../../../core/domain/interfaces/inbox-repository.interface'
import type { ConversationOperations } from '../../../core/domain/interfaces/conversation-repository.interface'
import type { InboxLifecycleOperations } from '../../../core/domain/interfaces/inbox-lifecycle.interface'
import type { TaskOperations } from '../../../core/domain/interfaces/task-repository.interface'
import type { InboxStatus } from '../../../core/domain/task-types'
import { callerMemberOrNull } from '../caller-identity'
import {
  addInboxWithDedupe,
  OPEN_INBOX_STATUSES
} from '../../../core/domain/similarity/inbox-dedupe'
import { clusterInboxItems } from '../../../core/domain/similarity/inbox-clusters'
import type { EmbeddingCache } from '../../../core/domain/similarity/text-similarity'

export type InboxToolsDeps = InboxOperations &
  ConversationOperations &
  InboxLifecycleOperations &
  Pick<TaskOperations, 'findTasks'>

// TASK-3636 — given on the local (stdio, SQLite) server only: there inbox_add
// answers an exact duplicate with the existing id and lists similar open items
// and tasks. The remote server omits it and keeps the plain insert (out of scope).
export interface InboxDedupeOptions {
  cache: EmbeddingCache
  now?: () => number
}

async function tryLifecycle<T>(
  fn: () => T | Promise<T>
): Promise<ReturnType<typeof textResponse>> {
  try {
    return textResponse(await fn())
  } catch (e) {
    if (e instanceof LifecycleError) return textResponse(e.message)
    throw e
  }
}

export const register = (
  server: InstrumentedServer,
  svc: InboxToolsDeps,
  dedupe?: InboxDedupeOptions
): void => {
  server.registerTool(
    'inbox_add',
    {
      description:
        'Add a raw idea to inbox. Returns INBOX-NNN with status=raw. Locally: when the same ' +
        'content (whitespace-normalized) is already an open item of the project created < 24 h ' +
        'ago, returns { id, duplicateOf } with that id and inserts nothing; otherwise the new ' +
        "item carries similar: [{ id, kind: 'inbox' | 'task', similarity }] — open items and " +
        'open task titles whose embedding cosine passes the threshold. Nothing is merged.',
      inputSchema: {
        projectId: z.string().describe('Project ID (required)'),
        content: z.string().describe('Raw idea content'),
        workspaceId: z
          .string()
          .optional()
          .describe(
            'App/workspace scope, if already clear. Omit to leave domain-level (null) — research fills it later via inbox_ready.'
          )
      }
    },
    async ({ projectId, content, workspaceId }) => {
      const input = { projectId, content, workspaceId, createdBy: callerMemberOrNull() }
      if (!dedupe) return textResponse(await svc.createInbox(input))
      return textResponse(
        await addInboxWithDedupe(input, { svc, cache: dedupe.cache, now: dedupe.now })
      )
    }
  )

  server.registerTool(
    'inbox_update',
    {
      description:
        'Update inbox item content (text only, not status). Allowed in raw/researching/ready. Blocked in converted/archived to preserve trace.',
      inputSchema: {
        id: z.string().describe('Inbox item ID'),
        content: z.string().describe('New content text')
      }
    },
    async ({ id, content }) => {
      const item = await svc.getInbox(id)
      if (!item) return textResponse(`Inbox ${id} not found`)
      if (item.status === 'converted' || item.status === 'archived') {
        return textResponse(
          `Inbox ${id} is ${item.status} — content locked to preserve trace history`
        )
      }
      return textResponse(await svc.updateInbox(id, { content }))
    }
  )

  const listSchema = {
    projectId: z
      .string()
      .optional()
      .describe("Project ID. Use 'global' for items without a project."),
    status: z
      .enum(['raw', 'researching', 'ready', 'converted', 'archived'])
      .optional()
      .describe('Filter by status')
  }
  // TASK-3637 — groupBy is offered on the local (stdio, SQLite) server only, the
  // same place inbox_add gets its similarity; the remote schema is unchanged.
  const groupBySchema = {
    groupBy: z
      .enum(['cluster'])
      .optional()
      .describe(
        "'cluster': return { clusters: [{ leaderId, members }] } instead of a list. Open " +
          'items (raw/researching/ready, or only `status` when given) in created_at order; ' +
          'an item joins the first cluster of its project whose leader has the same ' +
          'whitespace-normalized content or an embedding cosine at the inbox_add threshold, ' +
          'otherwise it leads a new cluster. Members oldest first, leader first.'
      )
  }

  server.registerTool(
    'inbox_list',
    {
      description: dedupe
        ? "List inbox items, filter by project and status; groupBy 'cluster' groups open items into leader clusters"
        : 'List inbox items, filter by project and status',
      inputSchema: dedupe ? { ...listSchema, ...groupBySchema } : listSchema
    },
    async (args: { projectId?: string; status?: InboxStatus; groupBy?: 'cluster' }) => {
      const { projectId, status, groupBy } = args
      const filter: Parameters<typeof svc.findInbox>[0] = {}
      if (projectId === 'global') filter.projectId = null
      else if (projectId) filter.projectId = projectId
      if (!dedupe || groupBy !== 'cluster') {
        if (status) filter.status = status
        return textResponse(await svc.findInbox(filter))
      }
      const statuses = status ? [status] : OPEN_INBOX_STATUSES
      const lists = await Promise.all(statuses.map((s) => svc.findInbox({ ...filter, status: s })))
      return textResponse({ clusters: await clusterInboxItems(lists.flat(), dedupe.cache) })
    }
  )

  server.registerTool(
    'inbox_get',
    {
      description: 'Get inbox item + linked conversation (if any)',
      inputSchema: { id: z.string().describe('Inbox item ID (e.g. INBOX-001)') }
    },
    async ({ id }) => {
      const item = await svc.getInbox(id)
      if (!item) return textResponse(`Inbox ${id} not found`)
      const convList = await svc.findConversationsByLink('inbox', id)
      const conversations = await Promise.all(
        convList.map(async (c) => ({
          id: c.id,
          title: c.title,
          status: c.status,
          decisionSummary: c.decisionSummary,
          messages: (await svc.getConversationMessages(c.id)).map((m) => ({
            id: m.id,
            authorName: m.authorName,
            content: m.content,
            readBy: m.readBy,
            createdAt: m.createdAt
          }))
        }))
      )
      return textResponse({ item, conversations })
    }
  )

  server.registerTool(
    'inbox_research',
    {
      description:
        'Start research on an inbox item. Transitions raw → researching, opens a conversation linked to the inbox, returns conversation ID. Research messages added via conversation_add.',
      inputSchema: {
        id: z.string().describe('Inbox item ID'),
        researcher: z.string().default('Claude').describe('Researcher name')
      }
    },
    async ({ id, researcher }) =>
      tryLifecycle(async () => ({
        ...(await svc.startInboxResearch(id, researcher)),
        hint: 'Add research findings via conversation_add. Call inbox_ready when done.'
      }))
  )

  server.registerTool(
    'inbox_ready',
    {
      description:
        'Mark research complete. Transitions researching → ready. Pass workspaceId to localize the item to the app research identified (ADR-032 Pillar 6).',
      inputSchema: {
        id: z.string().describe('Inbox item ID'),
        workspaceId: z
          .string()
          .optional()
          .describe('App/workspace identified during research — localizes the item before convert.')
      }
    },
    async ({ id, workspaceId }) => {
      const item = await svc.getInbox(id)
      if (!item) return textResponse(`Inbox ${id} not found`)
      if (item.status !== 'researching') {
        return textResponse(`Inbox ${id} is ${item.status}, not researching`)
      }
      return textResponse(
        await svc.updateInbox(
          id,
          workspaceId !== undefined ? { status: 'ready', workspaceId } : { status: 'ready' }
        )
      )
    }
  )

  server.registerTool(
    'inbox_convert',
    {
      description:
        'Convert inbox item → task. Atomic: creates task, sets linked_task_id, transitions to converted, closes linked conversation.',
      inputSchema: {
        id: z.string().describe('Inbox item ID'),
        title: z.string().describe('Task title'),
        priority: z.enum(['critical', 'high', 'medium', 'low']).optional(),
        labels: z.array(z.string()).optional(),
        body: z.string().optional().describe('Task body (omit for default template)'),
        assignee: z
          .string()
          .optional()
          .describe('Team member (Keycloak username) the new task is assigned to')
      }
    },
    async ({ id, title, priority, labels, body, assignee }) =>
      tryLifecycle(() => svc.convertInboxToTask(id, { title, priority, labels, body, assignee }))
  )

  server.registerTool(
    'inbox_archive',
    {
      description: 'Archive an inbox item (reject). Closes linked conversation.',
      inputSchema: {
        id: z.string().describe('Inbox item ID'),
        reason: z.string().optional().describe('Why archived')
      }
    },
    async ({ id, reason }) => tryLifecycle(() => svc.archiveInbox(id, reason))
  )
}
