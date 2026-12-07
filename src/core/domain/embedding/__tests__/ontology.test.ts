import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import Database from 'better-sqlite3'
import { initSchema, migrateKnowledgeTypeToOntology } from '../../repositories/schema'
import { ProjectRepository } from '../../repositories/project-repository'
import { KnowledgeRepository } from '../../repositories/knowledge-repository'
import { RelationshipRepository } from '../../repositories/relationship-repository'
import { KnowledgeService, KnowledgeValidationError } from '../../knowledge-service'
import {
  DEFAULT_TYPES,
  MAX_NODE_TYPES,
  OntologyRepository,
  OntologyViolationError
} from '../../ontology'
import type { GitOps } from '../../knowledge-git'
import type { KnowledgeType } from '../../knowledge-types'

// TASK-3908 — the ontology as data.

const git: GitOps = {
  getHeadSha: () => 'sha',
  countCommitsSince: () => 0,
  isAncestor: () => true,
  filesInCommit: () => []
}

let tmpDir: string
let db: Database.Database
let svc: KnowledgeService
let edges: RelationshipRepository
let ontology: OntologyRepository

const note = (slug: string, type: string, body = 'text'): Promise<unknown> =>
  svc.createKnowledge({
    projectId: 'p1',
    type: type as KnowledgeType,
    scope: 'project',
    title: slug,
    body,
    refs: [],
    slug
  })

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-'))
  db = new Database(path.join(tmpDir, 'test.db'))
  initSchema(db)
  const projects = new ProjectRepository(db)
  fs.mkdirSync(path.join(tmpDir, 'p1'))
  projects.ensure('p1', 'p1', path.join(tmpDir, 'p1'))
  edges = new RelationshipRepository(db)
  ontology = new OntologyRepository(db)
  svc = new KnowledgeService({
    knowledge: new KnowledgeRepository(db),
    projects,
    git,
    contentRoot: path.join(tmpDir, 'vault'),
    edges,
    ontology
  })
  db.prepare(
    "INSERT INTO tasks (id, project_id, title, status, created_at, updated_at) VALUES ('TASK-1', 'p1', 't', 'TODO', 'x', 'x')"
  ).run()
})

afterEach(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ontology data', () => {
  it('seeds at most 12 node types, including tech, service and concept', () => {
    const nodeTypes = ontology.types().filter((t) => t.kind !== 'anchor')
    expect(nodeTypes.length).toBeLessThanOrEqual(MAX_NODE_TYPES)
    expect(nodeTypes.map((t) => t.name)).toEqual(
      expect.arrayContaining(['tech', 'service', 'concept'])
    )
    expect(DEFAULT_TYPES.filter((t) => t.kind !== 'anchor').length).toBe(12)
  })

  it('refuses a 13th node type', () => {
    expect(() =>
      ontology.addType({ name: 'runbook', kind: 'note', requiredFields: [], description: '' })
    ).toThrow(/already 12 node types/)
  })
})

describe('AC-1 — an edge the ontology does not allow is rejected', () => {
  it('names the allowed targets', async () => {
    await note('feat', 'feature')
    await note('trap', 'gotcha')
    await note('postgres', 'tech')
    // A task realizes a feature, never a gotcha.
    expect(() => edges.add('TASK-1', 'trap', 'REALIZES')).toThrow(OntologyViolationError)
    expect(() => edges.add('TASK-1', 'trap', 'REALIZES')).toThrow(
      'REALIZES from a task (TASK-1) must point at feature; trap is a gotcha'
    )
    // A gotcha cannot USES_TECH at all.
    expect(() => edges.add('trap', 'postgres', 'USES_TECH')).toThrow(
      /a gotcha \(trap\) cannot have a USES_TECH edge at all/
    )
    // Allowed ones pass.
    edges.add('TASK-1', 'feat', 'REALIZES')
    edges.add('trap', 'feat', 'ABOUT')
    edges.add('feat', 'postgres', 'USES_TECH')
    expect(edges.getFrom('feat', 'USES_TECH').map((e) => e.toId)).toEqual(['postgres'])
  })

  it('an endpoint found in no table passes (knowledge_lint reports it)', () => {
    expect(() => edges.add('TASK-1', 'not-yet-written', 'REALIZES')).not.toThrow()
  })
})

describe('AC-2 — a note missing a required field is rejected', () => {
  it('a gotcha with an empty body', async () => {
    await expect(note('empty-trap', 'gotcha', '   ')).rejects.toThrow(KnowledgeValidationError)
    await expect(note('empty-trap', 'gotcha', '')).rejects.toThrow(/a gotcha needs body/)
    expect(fs.existsSync(path.join(tmpDir, 'p1', 'docs', 'knowledge', 'empty-trap.md'))).toBe(false)
  })

  it('a required structured field, set as data', async () => {
    db.prepare("UPDATE ontology_types SET required_fields = ? WHERE name = 'service'").run(
      JSON.stringify(['title', 'body', 'structured.status'])
    )
    await expect(note('billing', 'service')).rejects.toThrow(/a service needs structured.status/)
  })

  it('an unknown type lists the known ones', async () => {
    await expect(note('x', 'widget')).rejects.toThrow(/unknown note type "widget" \(known: .*tech/)
  })
})

describe('AC-3 — a new type is a data change, not a migration', () => {
  it('adds a type and its edges with two INSERTs; notes and edges of it then work', async () => {
    db.prepare("DELETE FROM ontology_types WHERE name = 'evaluation'").run() // make room
    const before = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'knowledge_index'").get()
    ontology.addType(
      { name: 'runbook', kind: 'note', requiredFields: ['title', 'body'], description: 'how to' },
      [{ fromType: 'runbook', edgeType: 'ABOUT', toType: 'service' }]
    )
    await note('billing', 'service')
    await note('restart-billing', 'runbook', 'steps')
    edges.add('restart-billing', 'billing', 'ABOUT')
    expect(() => edges.add('restart-billing', 'TASK-1', 'ABOUT')).toThrow(/must point at service/)
    const row = await svc.getKnowledge('restart-billing')
    expect(row?.frontmatter.type).toBe('runbook')
    // The table definition did not change.
    expect(
      db.prepare("SELECT sql FROM sqlite_master WHERE name = 'knowledge_index'").get()
    ).toEqual(before)
  })

  it('drops the old type CHECK, keeping rows, rowids and indexes', () => {
    const old = new Database(':memory:')
    old.exec(`
      CREATE TABLE knowledge_index (slug TEXT PRIMARY KEY, project_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('spike','gotcha')), title TEXT NOT NULL);
      CREATE INDEX idx_k ON knowledge_index(project_id, type);
      INSERT INTO knowledge_index (rowid, slug, project_id, type, title) VALUES (7, 'a', 'p', 'gotcha', 'A');
    `)
    migrateKnowledgeTypeToOntology(old)
    migrateKnowledgeTypeToOntology(old) // idempotent
    const sql = (
      old.prepare("SELECT sql FROM sqlite_master WHERE name = 'knowledge_index'").get() as {
        sql: string
      }
    ).sql
    expect(sql).not.toMatch(/CHECK/)
    expect(old.prepare('SELECT rowid, slug FROM knowledge_index').all()).toEqual([
      { rowid: 7, slug: 'a' }
    ])
    expect(old.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_k'").get()).toBeTruthy()
    old.prepare("INSERT INTO knowledge_index VALUES ('b', 'p', 'tech', 'B')").run()
    old.close()
  })
})

describe('AC-4 — auditEdges', () => {
  it('lists violations and unresolved endpoints of existing edges', async () => {
    await note('feat', 'feature')
    await note('feat-2', 'feature')
    db.prepare(
      "INSERT INTO relationships (from_id, to_id, type) VALUES ('feat', 'feat-2', 'IN'), ('TASK-1', 'feat', 'REALIZES'), ('TASK-1', 'ghost', 'DEPENDS_ON')"
    ).run()
    const a = ontology.auditEdges()
    expect(a.total).toBe(3)
    expect(a.checked).toBe(2)
    expect(a.unresolved).toEqual([{ fromId: 'TASK-1', toId: 'ghost', edgeType: 'DEPENDS_ON' }])
    expect(a.violations.map((v) => `${v.fromType} ${v.edgeType} ${v.toType}`)).toEqual([
      'feature IN feature'
    ])
  })
})
