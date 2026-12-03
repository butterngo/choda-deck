import type { OpenDependencyEdge, Task } from '../task-types'
import { topoSort } from '../repositories/topo-sort'

// TASK-3257 — how much finishing a task moves the rest of the backlog, computed
// once per board build from the open DEPENDS_ON subgraph.
//
// Graph: one node per open task that takes part in a "blocked by" edge. An edge
// counts only while its blocker is still open: a DONE blocker no longer holds
// anyone up, and a missing blocker is not a task that could be worked on.
//
// - unblocks(id): open tasks reachable from id through reverse blockedBy edges
//   (BFS) — everything that waits on id, directly or through others.
// - chain(id): the longest waiting chain that starts at id, counted in edges
//   (DP over the Kahn order of topoSort). A cycle member gets 0.
// - openBlockers(id): blockers of id that are not IMPLEMENTED, DONE or CANCELLED.

const SATISFIED = new Set<Task['status']>(['IMPLEMENTED', 'DONE', 'CANCELLED'])

export interface DependencyRank {
  openBlockers(id: string): string[]
  unblocks(id: string): number
  chain(id: string): number
  /** Tasks Kahn's algorithm never emitted: on a cycle, or waiting behind one. */
  cycleMembers: ReadonlySet<string>
}

export function buildDependencyRank(edges: readonly OpenDependencyEdge[]): DependencyRank {
  const openBlockersOf = new Map<string, string[]>()
  // Blocker → the tasks it holds up; only edges whose blocker is itself open.
  const dependentsOf = new Map<string, string[]>()
  const blockersOf = new Map<string, string[]>()
  const nodes = new Set<string>()

  for (const e of edges) {
    if (e.blockerStatus !== null && SATISFIED.has(e.blockerStatus)) continue
    push(openBlockersOf, e.taskId, e.blockerId)
    if (e.blockerStatus === null) continue
    push(dependentsOf, e.blockerId, e.taskId)
    push(blockersOf, e.taskId, e.blockerId)
    nodes.add(e.taskId)
    nodes.add(e.blockerId)
  }

  // Sorted input makes topoSort's tie-break, and so the result, deterministic.
  const ids = [...nodes].sort(byNumericId)
  const order = topoSort(
    ids,
    (id) => id,
    (id) => blockersOf.get(id) ?? []
  )

  // topoSort appends the nodes Kahn never emitted after the emitted ones. A node
  // was emitted exactly when every blocker of it was emitted before it, so one
  // pass over the order recovers the cycle members.
  const emitted = new Set<string>()
  const cycleMembers = new Set<string>()
  for (const id of order) {
    const ready = (blockersOf.get(id) ?? []).every((b) => emitted.has(b))
    if (ready) emitted.add(id)
    else cycleMembers.add(id)
  }

  // Dependents come after their blockers in the order, so walking it backwards
  // finishes every dependent before the task it waits on.
  const chainOf = new Map<string, number>()
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]
    if (cycleMembers.has(id)) {
      chainOf.set(id, 0)
      continue
    }
    let best = 0
    for (const d of dependentsOf.get(id) ?? []) best = Math.max(best, (chainOf.get(d) ?? 0) + 1)
    chainOf.set(id, best)
  }

  const unblocksOf = new Map<string, number>()
  const unblocks = (id: string): number => {
    const cached = unblocksOf.get(id)
    if (cached !== undefined) return cached
    const seen = new Set<string>([id])
    const queue = [id]
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const d of dependentsOf.get(cur) ?? []) {
        if (seen.has(d)) continue
        seen.add(d)
        queue.push(d)
      }
    }
    unblocksOf.set(id, seen.size - 1)
    return seen.size - 1
  }

  return {
    openBlockers: (id) => openBlockersOf.get(id) ?? [],
    unblocks,
    chain: (id) => chainOf.get(id) ?? 0,
    cycleMembers
  }
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else if (!list.includes(value)) list.push(value)
}

export function byNumericId(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true })
}
