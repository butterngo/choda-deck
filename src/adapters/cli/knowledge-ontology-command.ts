import type Database from 'better-sqlite3'
import type { EdgeAudit } from '../../core/domain/ontology'
import type { KnowledgeEvalIo } from './knowledge-eval-command'

// TASK-3908 AC-4 — `choda-deck knowledge ontology [--orgs a,b]`: every current
// edge checked against ontology_edges, read-only. Exit 0 when nothing violates,
// 1 otherwise. Node names are printed only for edges whose known endpoints all
// belong to the listed orgs (default: personal, jsp); every other edge is
// counted per org, so a report can be shared without another org's data.

export const DEFAULT_SHOWN_ORGS = ['personal', 'jsp']

/** The org of a node's project, '' when the node or its project has none. */
export type OrgOf = (id: string) => string

export function formatOntologyAudit(
  a: EdgeAudit,
  orgOf: OrgOf,
  shown: string[] = DEFAULT_SHOWN_ORGS
): string {
  const nameable = (ids: string[]): boolean => {
    const orgs = ids.map(orgOf).filter((o) => o !== '')
    return orgs.length > 0 && orgs.every((o) => shown.includes(o))
  }
  const hidden = new Map<string, number>()
  const hide = (ids: string[]): void => {
    const o = ids.map(orgOf).find((x) => x !== '' && !shown.includes(x)) || 'no org'
    hidden.set(o, (hidden.get(o) ?? 0) + 1)
  }
  const lines = [
    `edges: ${a.total} current, ${a.checked} with both endpoints known, ${a.unresolved.length} with an endpoint in no table`,
    `violations: ${a.violations.length}`
  ]
  const byTriple = new Map<string, number>()
  for (const v of a.violations) {
    const k = `${v.fromType} ${v.edgeType} ${v.toType}`
    byTriple.set(k, (byTriple.get(k) ?? 0) + 1)
  }
  for (const [k, n] of [...byTriple].sort((x, y) => y[1] - x[1])) lines.push(`  ${n}x ${k}`)
  for (const v of a.violations) {
    if (nameable([v.fromId, v.toId])) lines.push(`  - ${v.message}`)
    else hide([v.fromId, v.toId])
  }
  if (a.unresolved.length > 0) {
    lines.push('unresolved endpoints (passed; for knowledge_lint):')
    for (const u of a.unresolved) {
      if (nameable([u.fromId, u.toId])) lines.push(`  - ${u.fromId} ${u.edgeType} ${u.toId}`)
      else hide([u.fromId, u.toId])
    }
  }
  if (hidden.size > 0) {
    lines.push(`not named (orgs outside ${shown.join(', ')}):`)
    for (const [o, n] of hidden) lines.push(`  ${o}: ${n} edge(s)`)
  }
  return lines.join('\n') + '\n'
}

function orgLookup(db: Database.Database): OrgOf {
  const q = db.prepare(
    `SELECT COALESCE(
       (SELECT p.org FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = @id),
       (SELECT p.org FROM knowledge_index k JOIN projects p ON p.id = k.project_id WHERE k.slug = @id),
       (SELECT p.org FROM code_refs c JOIN projects p ON p.id = c.project_id WHERE c.slug = @id),
       (SELECT p.org FROM workspaces w JOIN projects p ON p.id = w.project_id WHERE w.id = @id),
       '') AS org`
  )
  return (id) => ((q.get({ id }) as { org: string | null }).org ?? '') as string
}

export async function knowledgeOntologyCommand(
  args: string[],
  io: KnowledgeEvalIo
): Promise<number> {
  let shown = DEFAULT_SHOWN_ORGS
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--orgs' && args[i + 1]) shown = args[++i].split(',').map((s) => s.trim())
    else {
      io.err(`error: unknown argument "${args[i]}"\n`)
      return 2
    }
  }
  const { createCliServices } = await import('./service-factory')
  const { svc, dbPath } = await createCliServices()
  await svc.close() // opening it ran the migrations; the audit itself only reads
  const { default: Sqlite } = await import('better-sqlite3')
  const { OntologyRepository } = await import('../../core/domain/ontology')
  const db = new Sqlite(dbPath, { readonly: true })
  try {
    const audit = new OntologyRepository(db).auditEdges()
    io.out(formatOntologyAudit(audit, orgLookup(db), shown))
    return audit.violations.length === 0 ? 0 : 1
  } finally {
    db.close()
  }
}
