import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { initSchema } from '../schema'
import { ProjectRepository } from '../project-repository'
import { RelationshipRepository } from '../relationship-repository'
import { CounterRepository } from '../counter-repository'
import { TaskRepository } from '../task-repository'
import { topoSort } from '../topo-sort'

// TASK-3254 — transitive cycle guard for blockers and parents, and topological
// getSubtasks. In-memory SQLite.

let db: Database.Database
let tasks: TaskRepository

function countDependsOn(): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM relationships WHERE type = 'DEPENDS_ON'")
    .get() as { n: number }
  return row.n
}

beforeEach(() => {
  db = new Database(':memory:')
  initSchema(db)
  new ProjectRepository(db).ensure('p', 'P', 'C:\\dev\\p')
  tasks = new TaskRepository(db, new RelationshipRepository(db), new CounterRepository(db))
})

afterEach(() => {
  db.close()
})

describe('blocker cycles', () => {
  beforeEach(() => {
    tasks.create({ id: 'C', projectId: 'p', title: 'C' })
    tasks.create({ id: 'B', projectId: 'p', title: 'B', blockedBy: ['C'] })
    tasks.create({ id: 'A', projectId: 'p', title: 'A', blockedBy: ['B'] })
  })

  it('update C blockedBy [A] throws and leaves C.blockedBy unchanged', () => {
    expect(() => tasks.update('C', { blockedBy: ['A'] })).toThrow('Cycle detected')
    expect(tasks.get('C')!.blockedBy).toEqual([])
  })

  it('the error names the full cycle path C → A → B → C', () => {
    expect(() => tasks.update('C', { blockedBy: ['A'] })).toThrow('C → A → B → C')
  })

  it('create with blockers on an existing chain is accepted', () => {
    // D is new, so nothing can reach it yet: a create alone cannot close a cycle.
    expect(() =>
      tasks.create({ id: 'D', projectId: 'p', title: 'D', blockedBy: ['A'] })
    ).not.toThrow()
  })

  it('addDependency(C, A) throws the same error and inserts no row', () => {
    const before = countDependsOn()
    let updateMsg = ''
    try {
      tasks.update('C', { blockedBy: ['A'] })
    } catch (e) {
      updateMsg = (e as Error).message
    }
    expect(() => tasks.addDependency('C', 'A')).toThrow(updateMsg)
    expect(updateMsg).toContain('C → A → B → C')
    expect(countDependsOn()).toBe(before)
    expect(
      db.prepare("SELECT 1 FROM relationships WHERE from_id = 'C' AND to_id = 'A'").get()
    ).toBeUndefined()
  })

  it('addDependency still accepts a safe edge', () => {
    tasks.addDependency('A', 'C')
    expect(tasks.get('A')!.blockedBy.sort()).toEqual(['B', 'C'])
  })

  it('wouldCreateCycle returns null for a safe edge and the path for a cycle', () => {
    expect(tasks.wouldCreateCycle('A', 'C', 'blocker')).toBeNull()
    expect(tasks.wouldCreateCycle('C', 'A', 'blocker')).toEqual(['C', 'A', 'B', 'C'])
  })
})

describe('parent cycles', () => {
  it('update A parentTaskId=C throws on a grandparent chain and A stays a root', () => {
    tasks.create({ id: 'A', projectId: 'p', title: 'A' })
    tasks.create({ id: 'B', projectId: 'p', title: 'B', parentTaskId: 'A' })
    tasks.create({ id: 'C', projectId: 'p', title: 'C', parentTaskId: 'B' })
    expect(() => tasks.update('A', { parentTaskId: 'C' })).toThrow('A → C → B → A')
    expect(tasks.get('A')!.parentTaskId).toBeNull()
  })

  it('update A parentTaskId=A throws', () => {
    tasks.create({ id: 'A', projectId: 'p', title: 'A' })
    expect(() => tasks.update('A', { parentTaskId: 'A' })).toThrow('cannot be its own parent')
    expect(tasks.get('A')!.parentTaskId).toBeNull()
  })

  it('a non-cyclic re-parent is accepted', () => {
    tasks.create({ id: 'A', projectId: 'p', title: 'A' })
    tasks.create({ id: 'B', projectId: 'p', title: 'B' })
    tasks.create({ id: 'C', projectId: 'p', title: 'C', parentTaskId: 'B' })
    expect(tasks.update('A', { parentTaskId: 'C' }).parentTaskId).toBe('C')
  })
})

describe('2,000-node DAG fixture', () => {
  // mulberry32 — fixed seed so the fixture is the same on every run.
  function rng(seed: number): () => number {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it('accepts every edge, and the p95 cycle check is < 50 ms', () => {
    const N = 2000
    const EDGES_PER_NODE = 3
    const rand = rng(3254)
    const insert = db.transaction(() => {
      for (let i = 0; i < N; i++) tasks.create({ id: `N${i}`, projectId: 'p', title: `N${i}` })
    })
    insert()

    // Edges only from a lower index to a higher one: N_i is blocked by N_j, i < j.
    const edges: Array<[number, number]> = []
    for (let i = 0; i < N - 1; i++) {
      const targets = new Set<number>()
      for (let k = 0; k < EDGES_PER_NODE; k++) {
        targets.add(i + 1 + Math.floor(rand() * (N - 1 - i)))
      }
      for (const j of targets) edges.push([i, j])
    }
    // Insert the deepest edges first, so each new edge's DFS has the most graph to walk.
    edges.reverse()

    const timings: number[] = []
    for (const [i, j] of edges) {
      const t0 = performance.now()
      expect(tasks.wouldCreateCycle(`N${i}`, `N${j}`, 'blocker')).toBeNull()
      timings.push(performance.now() - t0)
      tasks.addDependency(`N${i}`, `N${j}`)
    }

    expect(countDependsOn()).toBe(edges.length)
    timings.sort((a, b) => a - b)
    const p95 = timings[Math.ceil(timings.length * 0.95) - 1]
    console.log(
      `[TASK-3254] cycle check over ${edges.length} inserts on ${N} nodes: p95=${p95.toFixed(3)} ms, max=${timings[timings.length - 1].toFixed(3)} ms`
    )
    expect(p95).toBeLessThan(50)
  }, 120_000)
})

describe('getSubtasks topological order', () => {
  it('siblings created C, B, A with A blocks B and B blocks C come back [A, B, C]', () => {
    tasks.create({ id: 'P', projectId: 'p', title: 'Parent' })
    tasks.create({ id: 'C', projectId: 'p', title: 'C', parentTaskId: 'P' })
    tasks.create({ id: 'B', projectId: 'p', title: 'B', parentTaskId: 'P' })
    tasks.create({ id: 'A', projectId: 'p', title: 'A', parentTaskId: 'P' })
    tasks.update('B', { blockedBy: ['A'] })
    tasks.update('C', { blockedBy: ['B'] })
    expect(tasks.getSubtasks('P').map((t) => t.id)).toEqual(['A', 'B', 'C'])
  })

  it('a blocked sibling moves after its blocker; ties keep created_at order', () => {
    tasks.create({ id: 'P', projectId: 'p', title: 'Parent' })
    tasks.create({ id: 'X', projectId: 'p', title: 'X', parentTaskId: 'P' })
    tasks.create({ id: 'Y', projectId: 'p', title: 'Y', parentTaskId: 'P' })
    tasks.create({ id: 'Z', projectId: 'p', title: 'Z', parentTaskId: 'P' })
    tasks.update('X', { blockedBy: ['Z'] })
    expect(tasks.getSubtasks('P').map((t) => t.id)).toEqual(['Y', 'Z', 'X'])
  })
})

describe('topoSort', () => {
  const node = (id: string, blockedBy: string[] = []): { id: string; blockedBy: string[] } => ({
    id,
    blockedBy
  })

  it('ignores blockers outside the set and keeps input order on ties', () => {
    const out = topoSort(
      [node('a', ['zzz']), node('b'), node('c', ['b'])],
      (n) => n.id,
      (n) => n.blockedBy
    )
    expect(out.map((n) => n.id)).toEqual(['a', 'b', 'c'])
  })

  it('appends nodes on a cycle in input order instead of dropping them', () => {
    const out = topoSort(
      [node('x', ['y']), node('y', ['x']), node('z')],
      (n) => n.id,
      (n) => n.blockedBy
    )
    expect(out.map((n) => n.id)).toEqual(['z', 'x', 'y'])
  })
})
