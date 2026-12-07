import { describe, expect, it } from 'vitest'
import { formatOntologyAudit } from './knowledge-ontology-command'

describe('knowledge ontology report (TASK-3908)', () => {
  it('names only edges of the shown orgs and counts the rest', () => {
    const orgs: Record<string, string> = { a: 'personal', b: 'personal', x: 'other', y: 'other' }
    const out = formatOntologyAudit(
      {
        total: 4,
        checked: 2,
        unresolved: [
          { fromId: 'a', toId: 'ghost', edgeType: 'ABOUT' },
          { fromId: 'x', toId: 'ghost', edgeType: 'IN' }
        ],
        violations: [
          {
            fromId: 'a',
            toId: 'b',
            fromType: 'feature',
            edgeType: 'IN',
            toType: 'feature',
            message: 'a-to-b'
          },
          {
            fromId: 'x',
            toId: 'y',
            fromType: 'feature',
            edgeType: 'IN',
            toType: 'feature',
            message: 'x-to-y'
          }
        ]
      },
      (id) => orgs[id] ?? ''
    )
    expect(out).toContain('2x feature IN feature')
    expect(out).toContain('- a-to-b')
    expect(out).toContain('- a ABOUT ghost')
    expect(out).not.toContain('x-to-y')
    expect(out).not.toMatch(/- x /)
    expect(out).toContain('other: 2 edge(s)')
  })
})
