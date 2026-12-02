// TASK-3596 — the registry lists exactly the eight feature modules, each one a
// folder with an index.ts, and every route id is unique and module-prefixed.

import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { COMPANION_MODULES, routesOf } from './registry'

const EXPECTED = ['status', 'today', 'decide', 'runs', 'capture', 'meetings', 'secrets', 'improve']
const MODULES_DIR = path.join(__dirname, 'modules')

describe('companion module registry', () => {
  it('registers exactly the eight modules, each a modules/<id>/index.ts', () => {
    expect(COMPANION_MODULES.map((m) => m.id)).toEqual(EXPECTED)
    const folders = fs
      .readdirSync(MODULES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
    expect(folders.sort()).toEqual([...EXPECTED].sort())
    for (const id of EXPECTED) {
      expect(fs.existsSync(path.join(MODULES_DIR, id, 'index.ts')), id).toBe(true)
    }
  })

  it('every module exports a CompanionModule shape with at least one route', () => {
    for (const m of COMPANION_MODULES) {
      expect(Array.isArray(m.routes), m.id).toBe(true)
      expect(m.routes.length, m.id).toBeGreaterThan(0)
      for (const r of m.routes) {
        expect(['read', 'write'], r.id).toContain(r.access)
        expect(typeof r.handler, r.id).toBe('function')
        expect(r.pattern.startsWith('/'), r.id).toBe(true)
      }
    }
  })

  it('route ids are unique across the registry', () => {
    const ids = routesOf(COMPANION_MODULES).map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('route ids are <module>.<name>, prefixed by the owning module', () => {
    for (const m of COMPANION_MODULES) {
      for (const r of m.routes) expect(r.id).toMatch(new RegExp(`^${m.id}\\.[A-Za-z]+$`))
    }
  })

  it('no two routes share a method and pattern', () => {
    const keys = routesOf(COMPANION_MODULES).map((r) => `${r.method} ${r.pattern}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('every non-GET route is a write route (bridge token enforced by the router)', () => {
    const open = routesOf(COMPANION_MODULES).filter(
      (r) => r.method !== 'GET' && r.access !== 'write'
    )
    expect(open.map((r) => r.id)).toEqual([])
  })

  it('only the runs module has background work', () => {
    expect(COMPANION_MODULES.filter((m) => m.start).map((m) => m.id)).toEqual(['runs'])
  })
})
