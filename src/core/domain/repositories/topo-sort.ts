/**
 * TASK-3254 — Kahn topological sort over "blocked by" edges, shared with
 * TASK-3257 (focus_board ranking).
 *
 * `items` must already be in tie-break order (e.g. created_at, rowid): among
 * the items whose blockers are all output, the one earliest in `items` goes
 * next, so the result is deterministic. Blockers that are not in `items` are
 * ignored. Items left on a cycle are appended in their input order, so the
 * result always holds every item exactly once.
 */
export function topoSort<T>(
  items: readonly T[],
  getId: (item: T) => string,
  getBlockers: (item: T) => readonly string[]
): T[] {
  const indexById = new Map<string, number>()
  items.forEach((item, i) => indexById.set(getId(item), i))

  const indegree = new Array<number>(items.length).fill(0)
  const dependents: number[][] = items.map(() => [])
  items.forEach((item, i) => {
    for (const blockerId of new Set(getBlockers(item))) {
      const b = indexById.get(blockerId)
      if (b === undefined || b === i) continue
      indegree[i]++
      dependents[b].push(i)
    }
  })

  // Min-heap of ready indices: the lowest input index is the tie-break winner.
  const heap = new MinHeap()
  indegree.forEach((d, i) => {
    if (d === 0) heap.push(i)
  })

  const out: T[] = []
  const emitted = new Array<boolean>(items.length).fill(false)
  while (heap.size > 0) {
    const i = heap.pop()
    out.push(items[i])
    emitted[i] = true
    for (const j of dependents[i]) {
      if (--indegree[j] === 0) heap.push(j)
    }
  }

  if (out.length < items.length) {
    items.forEach((item, i) => {
      if (!emitted[i]) out.push(item)
    })
  }
  return out
}

class MinHeap {
  private readonly a: number[] = []

  get size(): number {
    return this.a.length
  }

  push(v: number): void {
    const a = this.a
    a.push(v)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p] <= a[i]) break
      ;[a[p], a[i]] = [a[i], a[p]]
      i = p
    }
  }

  pop(): number {
    const a = this.a
    const top = a[0]
    const last = a.pop()!
    if (a.length > 0) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < a.length && a[l] < a[m]) m = l
        if (r < a.length && a[r] < a[m]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]
        i = m
      }
    }
    return top
  }
}
