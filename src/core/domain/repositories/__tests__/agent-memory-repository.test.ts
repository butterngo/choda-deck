import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { initSchema } from '../schema'
import { AgentMemoryRepository, MEMORY_HALF_LIFE_DAYS } from '../agent-memory-repository'

let tmpDir: string
let db: Database.Database
let memories: AgentMemoryRepository

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-repo-'))
  db = new Database(path.join(tmpDir, 'test.db'))
  initSchema(db)
  memories = new AgentMemoryRepository(db)
})

afterEach(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('AgentMemoryRepository.create', () => {
  it('inserts and returns the memory with defaults', () => {
    const mem = memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'Deployed to prod successfully'
    })
    expect(mem.scopeType).toBe('project')
    expect(mem.scopeId).toBe('p1')
    expect(mem.memoryType).toBe('episodic')
    expect(mem.content).toBe('Deployed to prod successfully')
    expect(mem.importance).toBe(50)
    expect(mem.tags).toEqual([])
    expect(mem.recallCount).toBe(0)
    expect(mem.lastRecalledAt).toBeNull()
    expect(mem.sourceSessionId).toBeNull()
    expect(mem.sourceEventIds).toEqual([])
    expect(mem.id).toBeTruthy()
    expect(mem.createdAt).toBeTruthy()
  })

  it('stores tags, importance, and sourceEventIds', () => {
    const mem = memories.create({
      scopeType: 'task',
      scopeId: 't1',
      memoryType: 'procedural',
      content: 'Always run lint before commit',
      tags: ['lint', 'workflow'],
      importance: 80,
      sourceSessionId: 'S1',
      sourceEventIds: ['EVT-1', 'EVT-2']
    })
    expect(mem.tags).toEqual(['lint', 'workflow'])
    expect(mem.importance).toBe(80)
    expect(mem.sourceSessionId).toBe('S1')
    expect(mem.sourceEventIds).toEqual(['EVT-1', 'EVT-2'])
  })

  it('rejects invalid scope_type via CHECK constraint', () => {
    expect(() =>
      memories.create({
        scopeType: 'invalid' as never,
        scopeId: 'x',
        memoryType: 'episodic',
        content: 'bad scope'
      })
    ).toThrow()
  })

  it('rejects invalid memory_type via CHECK constraint', () => {
    expect(() =>
      memories.create({
        scopeType: 'project',
        scopeId: 'p1',
        memoryType: 'semantic' as never,
        content: 'bad type'
      })
    ).toThrow()
  })
})

describe('AgentMemoryRepository.recall', () => {
  it('returns [] when no memories match the scope', () => {
    memories.create({ scopeType: 'project', scopeId: 'p1', memoryType: 'episodic', content: 'x' })
    expect(memories.recall({ scopeType: 'project', scopeId: 'NONE' })).toEqual([])
  })

  it('returns memories for the matching scope', () => {
    memories.create({ scopeType: 'project', scopeId: 'p1', memoryType: 'episodic', content: 'A' })
    memories.create({ scopeType: 'project', scopeId: 'p1', memoryType: 'procedural', content: 'B' })
    memories.create({ scopeType: 'project', scopeId: 'p2', memoryType: 'episodic', content: 'C' })
    const result = memories.recall({ scopeType: 'project', scopeId: 'p1' })
    expect(result).toHaveLength(2)
    expect(result.map((m) => m.content).sort()).toEqual(['A', 'B'])
  })

  it('filters by memoryType when provided', () => {
    memories.create({ scopeType: 'project', scopeId: 'p1', memoryType: 'episodic', content: 'Ep' })
    memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'procedural',
      content: 'Proc'
    })
    const result = memories.recall({ scopeType: 'project', scopeId: 'p1', memoryType: 'episodic' })
    expect(result).toHaveLength(1)
    expect(result[0].content).toBe('Ep')
  })

  it('ranks by importance when there is no query and ages are equal', () => {
    memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'low',
      importance: 20
    })
    memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'high',
      importance: 90
    })
    memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'mid',
      importance: 50
    })
    const result = memories.recall({ scopeType: 'project', scopeId: 'p1' })
    expect(result.map((m) => m.content)).toEqual(['high', 'mid', 'low'])
  })

  it('respects limit', () => {
    for (let i = 0; i < 5; i++) {
      memories.create({ scopeType: 'user', scopeId: 'u1', memoryType: 'episodic', content: `m${i}` })
    }
    const result = memories.recall({ scopeType: 'user', scopeId: 'u1', limit: 3 })
    expect(result).toHaveLength(3)
  })

  it('does not leak across scope_type', () => {
    memories.create({ scopeType: 'user', scopeId: 'u1', memoryType: 'episodic', content: 'user' })
    memories.create({
      scopeType: 'project',
      scopeId: 'u1',
      memoryType: 'episodic',
      content: 'project'
    })
    expect(memories.recall({ scopeType: 'user', scopeId: 'u1' })).toHaveLength(1)
  })

  it('handles corrupted tags JSON gracefully — returns []', () => {
    db.prepare(
      `INSERT INTO agent_memories
       (id, scope_type, scope_id, memory_type, content, tags, importance, recall_count)
       VALUES ('bad-tags', 'project', 'px', 'episodic', 'content', 'NOT_JSON', 50, 0)`
    ).run()
    const result = memories.recall({ scopeType: 'project', scopeId: 'px' })
    expect(result).toHaveLength(1)
    expect(result[0].tags).toEqual([])
  })
})

describe('AgentMemoryRepository.promoteMarkPromoted', () => {
  it('adds a promoted tag to the memory', () => {
    const mem = memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'important decision'
    })
    memories.promoteMarkPromoted(mem.id, 'adr-023')
    const updated = memories.get(mem.id)!
    expect(updated.tags).toContain('promoted:adr-023')
  })

  it('preserves existing tags when promoting', () => {
    const mem = memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'y',
      tags: ['foo', 'bar']
    })
    memories.promoteMarkPromoted(mem.id, 'adr-001')
    const updated = memories.get(mem.id)!
    expect(updated.tags).toEqual(['foo', 'bar', 'promoted:adr-001'])
  })

  it('is idempotent — does not duplicate the promoted tag', () => {
    const mem = memories.create({
      scopeType: 'project',
      scopeId: 'p1',
      memoryType: 'episodic',
      content: 'z'
    })
    memories.promoteMarkPromoted(mem.id, 'adr-005')
    memories.promoteMarkPromoted(mem.id, 'adr-005')
    const updated = memories.get(mem.id)!
    expect(updated.tags.filter((t) => t === 'promoted:adr-005')).toHaveLength(1)
  })

  it('is a no-op for a missing id', () => {
    expect(() => memories.promoteMarkPromoted('NO-SUCH', 'adr-x')).not.toThrow()
  })
})

describe('AgentMemoryRepository.recall — tag filter before LIMIT (TASK-3255)', () => {
  it('returns limit rows, all tagged, even when untagged rows outrank them', () => {
    for (let i = 0; i < 5; i++) {
      memories.create({
        scopeType: 'project',
        scopeId: 'p1',
        memoryType: 'episodic',
        content: `untagged high ${i}`,
        importance: 90
      })
    }
    for (let i = 0; i < 6; i++) {
      memories.create({
        scopeType: 'project',
        scopeId: 'p1',
        memoryType: 'episodic',
        content: `tagged low ${i}`,
        tags: ['x'],
        importance: 40
      })
    }
    const out = memories.recall({ scopeType: 'project', scopeId: 'p1', tags: ['x'], limit: 5 })
    expect(out).toHaveLength(5)
    expect(out.every((m) => m.tags.includes('x'))).toBe(true)
  })
})

describe('AgentMemoryRepository.rank — BM25 × importance × age decay (TASK-3255)', () => {
  const NOW = '2026-12-03T00:00:00.000Z'
  const daysAgo = (d: number): string => new Date(Date.parse(NOW) - d * 86_400_000).toISOString()
  const seed = (id: string, content: string, importance: number, createdAt = NOW): void => {
    memories.create({ id, scopeType: 'project', scopeId: 'p1', memoryType: 'episodic', content, importance })
    db.prepare('UPDATE agent_memories SET created_at = ? WHERE id = ?').run(createdAt, id)
  }

  it('ranks a memory sharing query terms above a more important one that shares none', () => {
    seed('M1', 'sqlite migration broke the fts trigger', 50)
    seed('M2', 'prefer short replies on telegram', 90)
    const out = memories.rank({
      scopeType: 'project',
      scopeId: 'p1',
      query: 'fix the sqlite fts migration',
      now: NOW
    })
    expect(out.map((r) => r.memory.id)).toEqual(['M1', 'M2'])
    expect(out[0].matched).toBe(true)
    expect(out[1].matched).toBe(false)
  })

  it('among matching memories, a stronger BM25 match wins at equal importance and age', () => {
    seed('weak', 'sqlite came up once in a long note about deploys and releases', 60)
    seed('strong', 'sqlite fts sqlite fts index rebuild', 60)
    const out = memories.recall({ scopeType: 'project', scopeId: 'p1', query: 'sqlite fts', now: NOW })
    expect(out.map((m) => m.id)).toEqual(['strong', 'weak'])
  })

  it('halves the score of a memory one half-life old', () => {
    seed('new', 'same words', 60, NOW)
    seed('old', 'same words', 60, daysAgo(MEMORY_HALF_LIFE_DAYS))
    const out = memories.rank({ scopeType: 'project', scopeId: 'p1', now: NOW })
    expect(out.map((r) => r.memory.id)).toEqual(['new', 'old'])
    expect(out[1].score / out[0].score).toBeCloseTo(0.5, 6)
  })

  it('lets a newer, less important memory overtake an old important one', () => {
    seed('old-important', 'a', 90, daysAgo(MEMORY_HALF_LIFE_DAYS * 3))
    seed('new-plain', 'b', 50, NOW)
    const out = memories.recall({ scopeType: 'project', scopeId: 'p1', now: NOW })
    expect(out.map((m) => m.id)).toEqual(['new-plain', 'old-important'])
  })

  it('ignores a query with no word in it', () => {
    seed('a', 'alpha', 80)
    seed('b', 'beta', 40)
    const out = memories.recall({ scopeType: 'project', scopeId: 'p1', query: '--- :: ()', now: NOW })
    expect(out.map((m) => m.id)).toEqual(['a', 'b'])
  })

  it('keeps the index in step with content updates and deletes', () => {
    seed('x', 'original words', 50)
    db.prepare("UPDATE agent_memories SET content = 'replacement text' WHERE id = 'x'").run()
    const hit = (q: string): boolean =>
      memories.rank({ scopeType: 'project', scopeId: 'p1', query: q, now: NOW })[0]?.matched ?? false
    expect(hit('original')).toBe(false)
    expect(hit('replacement')).toBe(true)
    db.prepare("DELETE FROM agent_memories WHERE id = 'x'").run()
    const left = db.prepare('SELECT COUNT(*) AS n FROM agent_memories_fts').get() as { n: number }
    expect(left.n).toBe(0)
  })

  it('backfills rows that existed before the index on the next initSchema', () => {
    seed('pre', 'written before the index existed', 50)
    db.exec('DELETE FROM agent_memories_fts')
    initSchema(db)
    const out = memories.rank({ scopeType: 'project', scopeId: 'p1', query: 'index', now: NOW })
    expect(out[0].matched).toBe(true)
  })

  it('does not throw on corrupted tags JSON when filtering by tag', () => {
    db.prepare(
      `INSERT INTO agent_memories (id, scope_type, scope_id, memory_type, content, tags)
       VALUES ('bad', 'project', 'p1', 'episodic', 'c', 'NOT_JSON')`
    ).run()
    seed('good', 'c', 50)
    db.prepare(`UPDATE agent_memories SET tags = '["x"]' WHERE id = 'good'`).run()
    const out = memories.recall({ scopeType: 'project', scopeId: 'p1', tags: ['x'] })
    expect(out.map((m) => m.id)).toEqual(['good'])
  })
})
