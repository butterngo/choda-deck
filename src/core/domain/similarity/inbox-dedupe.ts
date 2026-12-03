// TASK-3636 — inbox_add answers an exact duplicate with the existing id instead
// of inserting, and lists open inbox items and tasks that read alike.
//
// Exact duplicate: same normalized content as an open item of the same project
// created less than DUPLICATE_WINDOW_MS ago. String equality, not the embedding:
// it must hold with the noop provider and must never swallow a distinct capture.
// Similar: embedding cosine (Butter, 2026-12-03 — Q3: catches paraphrases), see
// text-similarity.ts for the threshold.

import type { CreateInboxInput, InboxItem, InboxStatus, Task, TaskStatus } from '../task-types'
import type { InboxOperations } from '../interfaces/inbox-repository.interface'
import type { TaskOperations } from '../interfaces/task-repository.interface'
import {
  findSimilar,
  normalizeContent,
  SIMILARITY_THRESHOLD,
  type EmbeddingCache,
  type SimilarHit,
  type SimilarityCandidate
} from './text-similarity'

export const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000

export const OPEN_INBOX_STATUSES: readonly InboxStatus[] = ['raw', 'researching', 'ready']
// IMPLEMENTED stays a candidate: a capture that repeats work awaiting merge is
// exactly what the reader should see.
const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set(['DONE', 'CANCELLED'])

export type SimilarKind = 'inbox' | 'task'

export interface InboxDuplicateResult {
  id: string
  duplicateOf: string
}

export type InboxAddedResult = InboxItem & { similar: SimilarHit<SimilarKind>[] }

export type InboxAddResult = InboxDuplicateResult | InboxAddedResult

export interface InboxDedupeDeps {
  svc: Pick<InboxOperations, 'createInbox' | 'findInbox'> & Pick<TaskOperations, 'findTasks'>
  cache: EmbeddingCache
  now?: () => number
  threshold?: number
}

export async function openInboxItems(
  svc: Pick<InboxOperations, 'findInbox'>,
  projectId: string
): Promise<InboxItem[]> {
  const lists = await Promise.all(
    OPEN_INBOX_STATUSES.map((status) => svc.findInbox({ projectId, status }))
  )
  return lists.flat()
}

export function isOpenTask(task: Task): boolean {
  return !TERMINAL_TASK_STATUSES.has(task.status)
}

export async function addInboxWithDedupe(
  input: CreateInboxInput,
  deps: InboxDedupeDeps
): Promise<InboxAddResult> {
  const now = deps.now ?? Date.now
  const open = await openInboxItems(deps.svc, input.projectId)
  const key = normalizeContent(input.content)
  const duplicate = open
    .filter((item) => now() - Date.parse(item.createdAt) < DUPLICATE_WINDOW_MS)
    .filter((item) => normalizeContent(item.content) === key)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
  if (duplicate) return { id: duplicate.id, duplicateOf: duplicate.id }

  const tasks = (await deps.svc.findTasks({ projectId: input.projectId })).filter(isOpenTask)
  const candidates: SimilarityCandidate<SimilarKind>[] = [
    ...open.map((item) => ({ id: item.id, kind: 'inbox' as const, text: item.content })),
    ...tasks.map((task) => ({ id: task.id, kind: 'task' as const, text: task.title }))
  ]
  const item = await deps.svc.createInbox(input)
  const similar = await findSimilar(
    input.content,
    candidates,
    deps.cache,
    deps.threshold ?? SIMILARITY_THRESHOLD
  )
  return { ...item, similar }
}
