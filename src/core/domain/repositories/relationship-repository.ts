import type Database from 'better-sqlite3'
import type { EdgeMeta, Relationship, RelationType } from '../task-types'

function rowToRelationship(row: { from_id: string; to_id: string; type: string }): Relationship {
  return { fromId: row.from_id, toId: row.to_id, type: row.type as RelationType }
}

export class RelationshipRepository {
  constructor(private readonly db: Database.Database) {}

  // TASK-3906 — every write stamps valid_from and source. A caller that names
  // no source is 'system' (code acting on its own); tools pass 'user', session
  // flows 'session', task writes 'task'.
  add(fromId: string, toId: string, type: RelationType, meta: EdgeMeta = {}): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO relationships (from_id, to_id, type, valid_from, source, confidence) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        fromId,
        toId,
        type,
        meta.validFrom ?? new Date().toISOString(),
        meta.source ?? 'system',
        meta.confidence ?? null
      )
  }

  /** TASK-3906 — end every still-current outgoing edge of a node, except SUPERSEDES chains. */
  closeOutgoing(fromId: string, validTo: string): number {
    return this.db
      .prepare(
        "UPDATE relationships SET valid_to = ? WHERE from_id = ? AND valid_to IS NULL AND type <> 'SUPERSEDES'"
      )
      .run(validTo, fromId).changes
  }

  /** TASK-3906 — slugs replaced by a still-current SUPERSEDES edge. */
  supersededIds(): Set<string> {
    const rows = this.db
      .prepare("SELECT to_id FROM relationships WHERE type = 'SUPERSEDES' AND valid_to IS NULL")
      .all() as Array<{ to_id: string }>
    return new Set(rows.map((r) => r.to_id))
  }

  /** TASK-3906 — the validity columns of one edge, or null. */
  getEdge(
    fromId: string,
    toId: string,
    type: RelationType
  ): {
    validFrom: string | null
    validTo: string | null
    source: string | null
    confidence: number | null
  } | null {
    const row = this.db
      .prepare(
        'SELECT valid_from, valid_to, source, confidence FROM relationships WHERE from_id = ? AND to_id = ? AND type = ?'
      )
      .get(fromId, toId, type) as
      | {
          valid_from: string | null
          valid_to: string | null
          source: string | null
          confidence: number | null
        }
      | undefined
    return row
      ? {
          validFrom: row.valid_from,
          validTo: row.valid_to,
          source: row.source,
          confidence: row.confidence
        }
      : null
  }

  remove(fromId: string, toId: string, type: RelationType): void {
    this.db
      .prepare('DELETE FROM relationships WHERE from_id = ? AND to_id = ? AND type = ?')
      .run(fromId, toId, type)
  }

  getForItem(itemId: string): Relationship[] {
    const rows = this.db
      .prepare('SELECT * FROM relationships WHERE from_id = ? OR to_id = ?')
      .all(itemId, itemId) as Array<{ from_id: string; to_id: string; type: string }>
    return rows.map(rowToRelationship)
  }

  getFrom(itemId: string, type?: RelationType): Relationship[] {
    const rows = type
      ? (this.db
          .prepare('SELECT * FROM relationships WHERE from_id = ? AND type = ?')
          .all(itemId, type) as Array<{ from_id: string; to_id: string; type: string }>)
      : (this.db.prepare('SELECT * FROM relationships WHERE from_id = ?').all(itemId) as Array<{
          from_id: string
          to_id: string
          type: string
        }>)
    return rows.map(rowToRelationship)
  }

  // Inbound counterpart to getFrom — edges pointing AT itemId. Needed for the
  // ADR-NNN graph queries whose answer is the source node: "which tasks REALIZE
  // this feature?" = getTo(featureSlug, 'REALIZES') → from_ids; "which gotchas
  // are ABOUT it?" = getTo(featureSlug, 'ABOUT').
  getTo(itemId: string, type?: RelationType): Relationship[] {
    const rows = type
      ? (this.db
          .prepare('SELECT * FROM relationships WHERE to_id = ? AND type = ?')
          .all(itemId, type) as Array<{ from_id: string; to_id: string; type: string }>)
      : (this.db.prepare('SELECT * FROM relationships WHERE to_id = ?').all(itemId) as Array<{
          from_id: string
          to_id: string
          type: string
        }>)
    return rows.map(rowToRelationship)
  }

  // TASK-1443 — full-graph read. Both endpoints must be in `ids` (a caller-
  // assembled project node set) so a project's graph dump never leaks an edge
  // whose other end belongs to a different project.
  getForNodeSet(ids: string[]): Relationship[] {
    if (ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(',')
    const rows = this.db
      .prepare(
        `SELECT * FROM relationships WHERE from_id IN (${placeholders}) AND to_id IN (${placeholders})`
      )
      .all(...ids, ...ids) as Array<{ from_id: string; to_id: string; type: string }>
    return rows.map(rowToRelationship)
  }
}
