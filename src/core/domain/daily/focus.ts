import type { Session, Task, TaskPriority } from '../task-types'
import type { TaskOperations } from '../interfaces/task-repository.interface'
import type { SessionOperations } from '../interfaces/session-repository.interface'
import type { ProjectOperations } from '../interfaces/project-repository.interface'
import type { WorkspaceOperations } from '../interfaces/workspace-repository.interface'
import { planDate } from './plan-date'
import { buildDependencyRank, byNumericId, type DependencyRank } from './dependency-rank'

// TASK-2686 — the /choda-task-focus tiers in code, so the companion's Today
// screen (TASK-2669) can show every project's focus at once and the skill can
// later call the same definition instead of re-deriving it in prose (TASK-2678).
//
// Ported from ~/.claude/skills/choda-task-focus/SKILL.md §2 (tiers), §3 (resume),
// §5.4 (blocked) and §5.7 (awaiting close). Resolved per PROJECT, not per
// workspace: tasks carry no workspaceId and touches-based scoping resolves almost
// nothing (INBOX-1986), so the workspace is reported only when a session names it.
//
// Tier order, first hit wins (skill §2 note — overdue outranks READY):
//   session → in-progress → pinned → overdue → ready → due-soon → cold
//
// TASK-3257 — inside a tier, tasks rank by priority, then chain length desc,
// then transitive unblock count desc, then due date asc (null last), then id
// (see dependency-rank.ts). A pinned or overdue task with an open blocker skips
// its tier and is listed in `blocked` instead (decision Q0, Butter 2026-12-03).

export type FocusTier =
  | 'session'
  | 'in-progress'
  | 'pinned'
  | 'overdue'
  | 'ready'
  | 'due-soon'
  | 'cold'

export interface FocusTask {
  id: string
  title: string
  status: Task['status']
  priority: TaskPriority | null
  dueDate: string | null
  /** Blockers that are not IMPLEMENTED, DONE or CANCELLED. */
  blockedBy: string[]
  /** Why it ranks where it does, e.g. "unblocks 3 tasks, chain 2". */
  why: string
}

export interface FocusEntry {
  projectId: string
  tier: FocusTier
  focus: FocusTask | null
  also: { id: string; title: string; priority: TaskPriority | null; why: string }[]
  awaitingClose: { id: string; title: string }[]
  /** Pinned or overdue tasks that skipped their tier because a blocker is still open. */
  blocked: { id: string; title: string; blockedBy: string[] }[]
  resume: { sessionId: string; resumePoint: string; looseEnds: string[] } | null
  workspace: { id: string; cwd: string } | null
}

export type FocusDeps = Pick<TaskOperations, 'findTasks' | 'loadOpenDependencyEdges'> &
  Pick<SessionOperations, 'findSessions'> &
  Pick<ProjectOperations, 'listProjects'> &
  Pick<WorkspaceOperations, 'findWorkspaces'>

/** Due within this many days of the plan date counts as due-soon (skill tier 5b). */
export const DUE_SOON_DAYS = 3

const SATISFIED = new Set<Task['status']>(['IMPLEMENTED', 'DONE', 'CANCELLED'])
const OPEN = new Set<Task['status']>(['TODO', 'READY', 'IN-PROGRESS'])
const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }

function priorityRank(t: Task): number {
  return t.priority ? PRIORITY_RANK[t.priority] : 4
}

function byPriorityThenId(a: Task, b: Task): number {
  return priorityRank(a) - priorityRank(b) || byNumericId(a.id, b.id)
}

/** Priority, chain length desc, unblock count desc, due date asc (null last), id. */
function byRank(rank: DependencyRank): (a: Task, b: Task) => number {
  return (a, b) =>
    priorityRank(a) - priorityRank(b) ||
    rank.chain(b.id) - rank.chain(a.id) ||
    rank.unblocks(b.id) - rank.unblocks(a.id) ||
    byDueDate(a.dueDate, b.dueDate) ||
    byNumericId(a.id, b.id)
}

function byDueDate(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

function whyOf(rank: DependencyRank, t: Task): string {
  const parts: string[] = []
  const n = rank.unblocks(t.id)
  if (n > 0) parts.push(`unblocks ${n} task${n === 1 ? '' : 's'}`)
  const chain = rank.chain(t.id)
  if (chain > 0) parts.push(`chain ${chain}`)
  if (rank.cycleMembers.has(t.id)) parts.push('on a blocker cycle')
  if (t.dueDate) parts.push(`due ${t.dueDate}`)
  if (parts.length === 0) parts.push(`${t.priority ?? 'no'} priority`)
  return parts.join(', ')
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The focus of one project at `nowMs`. */
export async function resolveFocus(
  deps: FocusDeps,
  projectId: string,
  nowMs: number = Date.now()
): Promise<FocusEntry> {
  return resolveWithRank(deps, projectId, nowMs, await loadRank(deps))
}

/** One query for the whole board: blockers may sit in any project. */
async function loadRank(deps: FocusDeps): Promise<DependencyRank> {
  return buildDependencyRank(await deps.loadOpenDependencyEdges())
}

async function resolveWithRank(
  deps: FocusDeps,
  projectId: string,
  nowMs: number,
  rank: DependencyRank
): Promise<FocusEntry> {
  const today = planDate(nowMs)
  const tasks = await deps.findTasks({ projectId })
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const sessions = await deps.findSessions(projectId)
  const ranked = byRank(rank)
  const openBlockers = (t: Task): string[] => rank.openBlockers(t.id)

  const childrenOf = new Map<string, Task[]>()
  for (const t of tasks) {
    if (!t.parentTaskId) continue
    const list = childrenOf.get(t.parentTaskId) ?? []
    list.push(t)
    childrenOf.set(t.parentTaskId, list)
  }
  const isAwaitingClose = (t: Task): boolean => {
    const kids = childrenOf.get(t.id) ?? []
    return (
      (t.status === 'TODO' || t.status === 'READY') &&
      kids.length > 0 &&
      kids.every((k) => SATISFIED.has(k.status))
    )
  }
  const awaitingClose = tasks
    .filter(isAwaitingClose)
    .sort(byPriorityThenId)
    .map((t) => ({ id: t.id, title: t.title }))

  const open = tasks.filter((t) => OPEN.has(t.status))
  const unblocked = (list: Task[]): Task[] => list.filter((t) => openBlockers(t).length === 0)

  // Decision Q0 — a pinned or overdue task still waiting on a blocker is not workable.
  const pinned = open.filter((t) => t.pinned)
  const overdue = open.filter((t) => t.dueDate !== null && t.dueDate < today)
  const blocked = dedupe([...pinned, ...overdue])
    .filter((t) => openBlockers(t).length > 0)
    .sort(ranked)
    .map((t) => ({ id: t.id, title: t.title, blockedBy: openBlockers(t) }))

  // Tier 1 — the newest active session bound to a task of this project.
  const active = sessions
    .filter((s) => s.status === 'active' && s.taskId && byId.has(s.taskId))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const sessionTasks = active.map((s) => byId.get(s.taskId!)!)

  const dueSoonLimit = addDays(today, DUE_SOON_DAYS)
  const candidates: [FocusTier, () => Task[]][] = [
    ['session', () => dedupe(sessionTasks)],
    ['in-progress', () => open.filter((t) => t.status === 'IN-PROGRESS').sort(ranked)],
    ['pinned', () => unblocked(pinned).sort(ranked)],
    ['overdue', () => unblocked(overdue).sort(ranked)],
    [
      'ready',
      () => unblocked(open.filter((t) => t.status === 'READY' && !isAwaitingClose(t))).sort(ranked)
    ],
    [
      'due-soon',
      () =>
        unblocked(
          open.filter((t) => t.dueDate !== null && t.dueDate >= today && t.dueDate <= dueSoonLimit)
        ).sort(ranked)
    ]
  ]

  for (const [tier, pick] of candidates) {
    const hits = pick()
    if (hits.length === 0) continue
    const [first, ...rest] = hits
    return {
      projectId,
      tier,
      focus: {
        id: first.id,
        title: first.title,
        status: first.status,
        priority: first.priority,
        dueDate: first.dueDate,
        blockedBy: openBlockers(first),
        why: whyOf(rank, first)
      },
      also: rest.map((t) => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        why: whyOf(rank, t)
      })),
      awaitingClose,
      blocked,
      resume: resumeOf(sessions, first.id),
      workspace: await workspaceOf(deps, projectId, sessions, first.id)
    }
  }

  return {
    projectId,
    tier: 'cold',
    focus: null,
    also: [],
    awaitingClose,
    blocked,
    resume: null,
    workspace: null
  }
}

/** Every registered project's focus, cold ones included. */
export async function focusBoard(
  deps: FocusDeps,
  nowMs: number = Date.now()
): Promise<FocusEntry[]> {
  const projects = await deps.listProjects()
  const rank = await loadRank(deps)
  const out: FocusEntry[] = []
  for (const p of projects) out.push(await resolveWithRank(deps, p.id, nowMs, rank))
  return out
}

function dedupe(list: Task[]): Task[] {
  const seen = new Set<string>()
  return list.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
}

/** Skill §3 — the newest session of the focus task that left a resume point. */
function resumeOf(sessions: Session[], taskId: string): FocusEntry['resume'] {
  const withPoint = sessions
    .filter((s) => s.taskId === taskId && (s.handoff?.resumePoint || s.checkpoint?.resumePoint))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  if (!withPoint) return null
  return {
    sessionId: withPoint.id,
    resumePoint: (withPoint.handoff?.resumePoint || withPoint.checkpoint?.resumePoint)!,
    looseEnds: withPoint.handoff?.looseEnds ?? []
  }
}

async function workspaceOf(
  deps: FocusDeps,
  projectId: string,
  sessions: Session[],
  taskId: string
): Promise<FocusEntry['workspace']> {
  const newest = sessions
    .filter((s) => s.taskId === taskId && s.workspaceId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  if (!newest) return null
  const ws = (await deps.findWorkspaces(projectId)).find((w) => w.id === newest.workspaceId)
  return ws ? { id: ws.id, cwd: ws.cwd } : null
}
