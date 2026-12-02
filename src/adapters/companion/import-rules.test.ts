// TASK-3596 — the module boundary (system-design §4.1): registry.ts is the only
// file under src/adapters/companion/ that imports from modules/, and a module never
// imports another module. Proven to FAIL on planted violations first, then run
// over the real tree.

import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const ROOT = __dirname
const MODULES = path.join(ROOT, 'modules')
const REGISTRY = path.join(ROOT, 'registry.ts')
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g

interface SourceFile {
  file: string
  source: string
}

/** The module folder a path sits in, or null when it is outside modules/. */
function moduleOf(target: string): string | null {
  const rel = path.relative(MODULES, target)
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') return null
  return rel.split(path.sep)[0]
}

function findViolations(files: SourceFile[]): string[] {
  const out: string[] = []
  for (const { file, source } of files) {
    const own = moduleOf(file)
    for (const m of source.matchAll(SPECIFIER)) {
      const target = moduleOf(path.resolve(path.dirname(file), m[1]))
      if (target === null) continue
      if (own === null && file !== REGISTRY) out.push(`${file} imports modules/${target}`)
      if (own !== null && own !== target) out.push(`modules/${own} imports modules/${target}`)
    }
  }
  return out
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return walk(full)
    return e.name.endsWith('.ts') ? [full] : []
  })
}

const at = (...p: string[]): string => path.join(ROOT, ...p)

describe('companion import rules', () => {
  it('catches a non-registry file importing a module', () => {
    const planted = [{ file: at('server.ts'), source: "import { x } from './modules/runs'\n" }]
    expect(findViolations(planted)).toHaveLength(1)
  })

  it('catches a shared file importing a module', () => {
    const planted = [
      {
        file: at('shared', 'service-factory.ts'),
        source: "import { y } from '../modules/meetings/meetings'"
      }
    ]
    expect(findViolations(planted)).toHaveLength(1)
  })

  it('catches a module importing another module (static and dynamic)', () => {
    const planted = [
      {
        file: at('modules', 'improve', 'improve.ts'),
        source: "import { s } from '../runs/workspace-docs'"
      },
      { file: at('modules', 'decide', 'index.ts'), source: "await import('../today/daily-report')" }
    ]
    expect(findViolations(planted)).toEqual([
      'modules/improve imports modules/runs',
      'modules/decide imports modules/today'
    ])
  })

  it('allows registry.ts, same-module imports and imports of shared/', () => {
    const fine = [
      { file: REGISTRY, source: "import { a } from './modules/runs'" },
      { file: at('modules', 'runs', 'index.ts'), source: "import { b } from './runs'" },
      { file: at('modules', 'runs', 'index.ts'), source: "import { c } from '../../shared/http'" }
    ]
    expect(findViolations(fine)).toEqual([])
  })

  it('holds on the real tree', () => {
    // This file's own fixtures are strings that look like violations; skip it.
    const files = walk(ROOT)
      .filter((f) => f !== __filename)
      .map((file) => ({ file, source: fs.readFileSync(file, 'utf8') }))
    expect(files.length).toBeGreaterThan(50)
    expect(findViolations(files)).toEqual([])
  })
})
