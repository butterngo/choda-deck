import type Database from 'better-sqlite3'

// TASK-3908 (goal TASK-3904, company brain phase 2) — the ontology as data.
//
// What kinds of node exist, which edges may connect which kinds, and which
// fields a note of each kind must carry live in two tables, not in code or in a
// CHECK constraint, so adding a kind is an INSERT, not a schema migration:
//
//   ontology_types  (name, kind, required_fields JSON, description)
//   ontology_edges  (from_type, edge_type, to_type)
//
// kind: 'task' (the tasks table), 'note' (a knowledge_index entry) or 'anchor'
// (a container an edge may point at — a workspace). At most MAX_NODE_TYPES
// task + note types: a small ontology is one people can keep in their head.
//
// Edges are checked only when both endpoint kinds resolve. An endpoint that is
// not in any table (a slug written before its note, an id from another store)
// passes: the write is not the place to refuse it; knowledge_lint reports it
// as an orphan (TASK-3909).

export const MAX_NODE_TYPES = 12

export type OntologyKind = 'task' | 'note' | 'anchor'

export interface OntologyType {
  name: string
  kind: OntologyKind
  /** Field names a new note of this type must carry non-empty: 'title', 'body', 'refs' or 'structured.<key>'. */
  requiredFields: string[]
  description: string
}

export interface OntologyEdge {
  fromType: string
  edgeType: string
  toType: string
}

/** The fields a required-field check reads from a note being created. */
export interface NoteFields {
  title?: string
  body?: string
  refs?: unknown[]
  structured?: Record<string, unknown>
}

export class OntologyViolationError extends Error {
  constructor(message: string) {
    super(`Ontology: ${message}`)
    this.name = 'OntologyViolationError'
  }
}

const NOTE_REQUIRED = ['title', 'body']

export const DEFAULT_TYPES: OntologyType[] = [
  { name: 'task', kind: 'task', requiredFields: [], description: 'A unit of work' },
  {
    name: 'feature',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'Something the product does'
  },
  {
    name: 'gotcha',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'A trap and how to avoid it'
  },
  {
    name: 'decision',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'A choice made, with its reasons'
  },
  { name: 'learning', kind: 'note', requiredFields: NOTE_REQUIRED, description: 'A lesson' },
  { name: 'spike', kind: 'note', requiredFields: NOTE_REQUIRED, description: 'An investigation' },
  {
    name: 'postmortem',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'What went wrong and why'
  },
  {
    name: 'evaluation',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'An option measured against criteria'
  },
  {
    name: 'code_ref',
    kind: 'note',
    requiredFields: ['title'],
    description: 'An anchor into source code'
  },
  {
    name: 'tech',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'A technology, library or tool in use'
  },
  {
    name: 'service',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'A running service or system'
  },
  {
    name: 'concept',
    kind: 'note',
    requiredFields: NOTE_REQUIRED,
    description: 'A domain term and its definition'
  },
  { name: 'workspace', kind: 'anchor', requiredFields: [], description: 'A repo or app scope' }
]

const PROSE = ['gotcha', 'decision', 'learning', 'spike', 'postmortem', 'evaluation']
const ENTITIES = ['feature', 'tech', 'service', 'concept']
const NOTES = DEFAULT_TYPES.filter((t) => t.kind === 'note').map((t) => t.name)

const triples = (from: string[], edgeType: string, to: string[]): OntologyEdge[] =>
  from.flatMap((f) => to.map((t) => ({ fromType: f, edgeType, toType: t })))

export const DEFAULT_EDGES: OntologyEdge[] = [
  ...triples(['task'], 'DEPENDS_ON', ['task']),
  ...triples(['task'], 'REALIZES', ['feature']),
  ...triples(['task', 'code_ref'], 'IMPLEMENTS', ['feature']),
  ...triples(PROSE, 'ABOUT', ENTITIES),
  ...triples(NOTES, 'IN', ['workspace']),
  ...triples(['gotcha'], 'GUARDS', ['code_ref']),
  ...triples(['feature', 'gotcha', 'decision'], 'PINS', ['code_ref']),
  ...triples(['task', 'feature', 'service'], 'USES_TECH', ['tech']),
  ...triples(['task', 'feature', 'service', 'tech'], 'DECIDED_BY', ['decision']),
  ...triples(['feature', 'service'], 'INTEGRATES_WITH', ['service']),
  // A newer note may replace any older note (a feature note can retire an ADR).
  ...triples(NOTES, 'SUPERSEDES', NOTES)
]

export function createOntologyTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ontology_types (
      name TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('task','note','anchor')),
      required_fields TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS ontology_edges (
      from_type TEXT NOT NULL,
      edge_type TEXT NOT NULL,
      to_type TEXT NOT NULL,
      PRIMARY KEY (from_type, edge_type, to_type)
    );
  `)
  // Seed once: a DB that already has types keeps its own data (an operator may
  // have removed a triple on purpose).
  const n = (db.prepare('SELECT COUNT(*) AS n FROM ontology_types').get() as { n: number }).n
  if (n > 0) return
  const insType = db.prepare(
    'INSERT OR IGNORE INTO ontology_types (name, kind, required_fields, description) VALUES (?, ?, ?, ?)'
  )
  const insEdge = db.prepare(
    'INSERT OR IGNORE INTO ontology_edges (from_type, edge_type, to_type) VALUES (?, ?, ?)'
  )
  db.transaction(() => {
    for (const t of DEFAULT_TYPES) {
      insType.run(t.name, t.kind, JSON.stringify(t.requiredFields), t.description)
    }
    for (const e of DEFAULT_EDGES) insEdge.run(e.fromType, e.edgeType, e.toType)
  })()
}

export interface EdgeViolation extends OntologyEdge {
  fromId: string
  toId: string
  message: string
}

export interface EdgeAudit {
  total: number
  checked: number
  /** Edges with an endpoint found in no table — passed, listed for knowledge_lint. */
  unresolved: Array<{ fromId: string; toId: string; edgeType: string }>
  violations: EdgeViolation[]
}

export class OntologyRepository {
  constructor(private readonly db: Database.Database) {}

  /** False on a DB opened without the ontology tables (an old file read-only): checks then pass. */
  private present(): boolean {
    const r = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ontology_types'")
      .get()
    return !!r
  }

  types(): OntologyType[] {
    if (!this.present()) return []
    const rows = this.db
      .prepare('SELECT name, kind, required_fields, description FROM ontology_types ORDER BY name')
      .all() as Array<{
      name: string
      kind: OntologyKind
      required_fields: string
      description: string
    }>
    return rows.map((r) => ({
      name: r.name,
      kind: r.kind,
      requiredFields: JSON.parse(r.required_fields) as string[],
      description: r.description
    }))
  }

  getType(name: string): OntologyType | null {
    return this.types().find((t) => t.name === name) ?? null
  }

  noteTypes(): string[] {
    return this.types()
      .filter((t) => t.kind === 'note')
      .map((t) => t.name)
  }

  edges(): OntologyEdge[] {
    if (!this.present()) return []
    return (
      this.db
        .prepare('SELECT from_type, edge_type, to_type FROM ontology_edges ORDER BY 1, 2, 3')
        .all() as Array<{ from_type: string; edge_type: string; to_type: string }>
    ).map((r) => ({ fromType: r.from_type, edgeType: r.edge_type, toType: r.to_type }))
  }

  /** Adds a node type: a data change. Refuses past MAX_NODE_TYPES task + note types. */
  addType(t: OntologyType, allowedEdges: OntologyEdge[] = []): void {
    const existing = this.types()
    if (
      t.kind !== 'anchor' &&
      !existing.some((e) => e.name === t.name) &&
      existing.filter((e) => e.kind !== 'anchor').length >= MAX_NODE_TYPES
    ) {
      throw new OntologyViolationError(
        `already ${MAX_NODE_TYPES} node types; retire one before adding "${t.name}"`
      )
    }
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO ontology_types (name, kind, required_fields, description) VALUES (?, ?, ?, ?)'
        )
        .run(t.name, t.kind, JSON.stringify(t.requiredFields), t.description)
      const ins = this.db.prepare(
        'INSERT OR IGNORE INTO ontology_edges (from_type, edge_type, to_type) VALUES (?, ?, ?)'
      )
      for (const e of allowedEdges) ins.run(e.fromType, e.edgeType, e.toType)
    })()
  }

  /** The ontology type of a node id, or null when no table holds it. */
  nodeTypeOf(id: string): string | null {
    if (this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(id)) return 'task'
    const k = this.db.prepare('SELECT type FROM knowledge_index WHERE slug = ?').get(id) as
      | { type: string }
      | undefined
    if (k) return k.type
    if (this.db.prepare('SELECT 1 FROM code_refs WHERE slug = ?').get(id)) return 'code_ref'
    if (this.db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id)) return 'workspace'
    return null
  }

  /** null when the edge is allowed (or an endpoint is unknown), else why not and what is allowed. */
  checkEdge(fromId: string, edgeType: string, toId: string): string | null {
    if (!this.present()) return null
    const fromType = this.nodeTypeOf(fromId)
    const toType = this.nodeTypeOf(toId)
    if (!fromType || !toType) return null
    return this.checkTriple(fromType, edgeType, toType, fromId, toId)
  }

  checkTriple(
    fromType: string,
    edgeType: string,
    toType: string,
    fromId = fromType,
    toId = toType
  ): string | null {
    const allowed = this.db
      .prepare(
        'SELECT to_type FROM ontology_edges WHERE from_type = ? AND edge_type = ? ORDER BY 1'
      )
      .all(fromType, edgeType) as Array<{ to_type: string }>
    if (allowed.some((a) => a.to_type === toType)) return null
    const targets = allowed.map((a) => a.to_type)
    return targets.length === 0
      ? `a ${fromType} (${fromId}) cannot have a ${edgeType} edge at all`
      : `${edgeType} from a ${fromType} (${fromId}) must point at ${targets.join(' | ')}; ${toId} is a ${toType}`
  }

  /** Throws OntologyViolationError when the edge is not allowed. */
  assertEdge(fromId: string, edgeType: string, toId: string): void {
    const msg = this.checkEdge(fromId, edgeType, toId)
    if (msg) throw new OntologyViolationError(msg)
  }

  /** The problems of a new note: unknown type, or required fields missing. Empty = fine. */
  checkNote(type: string, fields: NoteFields): string[] {
    if (!this.present()) return []
    const t = this.getType(type)
    if (!t || t.kind !== 'note') {
      return [`unknown note type "${type}" (known: ${this.noteTypes().join(', ')})`]
    }
    const missing = t.requiredFields.filter((f) => isEmpty(fieldValue(fields, f)))
    return missing.length === 0 ? [] : [`a ${type} needs ${missing.join(', ')}`]
  }

  /** AC-4 — every current edge checked against the ontology, read-only. */
  auditEdges(): EdgeAudit {
    const rows = this.db
      .prepare('SELECT from_id, to_id, type FROM relationships WHERE valid_to IS NULL')
      .all() as Array<{ from_id: string; to_id: string; type: string }>
    const audit: EdgeAudit = { total: rows.length, checked: 0, unresolved: [], violations: [] }
    for (const r of rows) {
      const fromType = this.nodeTypeOf(r.from_id)
      const toType = this.nodeTypeOf(r.to_id)
      if (!fromType || !toType) {
        audit.unresolved.push({ fromId: r.from_id, toId: r.to_id, edgeType: r.type })
        continue
      }
      audit.checked++
      const message = this.checkTriple(fromType, r.type, toType, r.from_id, r.to_id)
      if (message) {
        audit.violations.push({
          fromId: r.from_id,
          toId: r.to_id,
          fromType,
          edgeType: r.type,
          toType,
          message
        })
      }
    }
    return audit
  }
}

function fieldValue(fields: NoteFields, name: string): unknown {
  if (name.startsWith('structured.')) return fields.structured?.[name.slice('structured.'.length)]
  return (fields as Record<string, unknown>)[name]
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string') return v.trim().length === 0
  if (Array.isArray(v)) return v.length === 0
  return false
}
