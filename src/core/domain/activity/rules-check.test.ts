import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import Database from 'better-sqlite3'
import { readWeekPick, weekPickFile, writeWeekPick } from './activity-week'
import { isGreen, rulesCheck, swapWeekSlot, type GhRunner, type OpenPr } from './rules-check'

// TASK-3129 — rules 1 and 2 of personal-operating-rules, with an injected gh runner.
// TASK-3492 — rule 1 no longer reads the week pick; the pick file only feeds swapWeekSlot.

const WEEK = '2026-W45'
let dir: string
let db: Database.Database

const ok = { conclusion: 'SUCCESS' }
const greenPr: OpenPr = { url: 'https://github.com/x/r/pull/7', statusCheckRollup: [ok, ok] }
const failingPr: OpenPr = {
  url: 'https://github.com/x/r/pull/8',
  statusCheckRollup: [ok, { conclusion: 'FAILURE' }]
}
const pendingPr: OpenPr = {
  url: 'https://github.com/x/r/pull/9',
  statusCheckRollup: [{ conclusion: null, state: 'PENDING' }]
}
const noPrs: GhRunner = () => []
const prs =
  (list: OpenPr[]): GhRunner =>
  () =>
    list

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-check-'))
  db = new Database(':memory:')
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, cwd TEXT);
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, project_id TEXT, label TEXT, cwd TEXT, archived_at TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT, updated_at TEXT);`)
  for (const id of ['tms', 'mavue-studio', 'ba-nghiep', 'juvenis-maxime', 'capabilities']) {
    db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(id, id, `C:\\dev\\${id}`)
  }
  writeWeekPick(dir, {
    week: WEEK,
    picked: ['tms', 'mavue-studio', 'ba-nghiep', 'juvenis-maxime'],
    pickedAt: '2026-11-02T00:00:00Z',
    swaps: []
  })
})
afterEach(() => {
  db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function task(id: string, projectId: string, status: string, updatedAt = '2026-11-06'): void {
  db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?)').run(id, projectId, status, updatedAt)
}

const NOW = new Date('2026-11-06T12:00:00Z')
const check = (projectId: string, gh: GhRunner = noPrs): ReturnType<typeof rulesCheck> =>
  rulesCheck(db, projectId, WEEK, gh, NOW)

// TASK-3492 — rule 1 counts projects waiting on Butter; it never reads the week pick.
function waitOn(n: number): void {
  const ids = ['mavue-studio', 'ba-nghiep', 'juvenis-maxime', 'capabilities']
  for (let i = 0; i < n; i++) task(`TASK-W${i}`, ids[i], 'IMPLEMENTED', '2025-01-01')
}

describe('rulesCheck — rule 1', () => {
  it('passes a project with nothing waiting anywhere', () => {
    expect(check('tms')).toEqual({
      projectId: 'tms',
      week: WEEK,
      verdict: 'pass',
      reasons: [],
      warnings: []
    })
  })

  it('without a week-pick file, gives no rule-1 reason', () => {
    fs.rmSync(weekPickFile(dir, WEEK))
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('week-'))).toEqual([])
    waitOn(3)
    expect(check('tms').reasons).toEqual([])
  })

  it('with 3 other projects waiting, gives no rule-1 reason', () => {
    waitOn(3)
    expect(check('tms').verdict).toBe('pass')
  })

  it('with 4 other projects waiting, blocks naming each with its tasks or PR', () => {
    waitOn(3)
    db.prepare("UPDATE projects SET cwd = 'C:\\dev\\pr-repo' WHERE id = 'capabilities'").run()
    task('TASK-R', 'capabilities', 'READY', '2026-11-05')
    const gh: GhRunner = (cwd) => (cwd.endsWith('pr-repo') ? [greenPr] : [])
    const r = check('tms', gh)
    expect(r.verdict).toBe('blocked')
    expect(r.reasons).toHaveLength(1)
    expect(r.reasons[0].rule).toBe(1)
    for (const s of ['mavue-studio: TASK-W0', 'ba-nghiep: TASK-W1', 'juvenis-maxime: TASK-W2']) {
      expect(r.reasons[0].message).toContain(s)
    }
    expect(r.reasons[0].message).toContain(`capabilities: ${greenPr.url}`)
  })

  it('a project already waiting gets its rule-2 reason only, even with 4 others waiting', () => {
    waitOn(4)
    task('TASK-1', 'tms', 'IMPLEMENTED')
    expect(check('tms').reasons.map((r) => r.rule)).toEqual([2])
  })

  it('asks gh only about projects with an IMPLEMENTED task or a task touched in 7 days', () => {
    task('TASK-OLD', 'mavue-studio', 'DONE', '2026-10-01T00:00:00.000Z')
    task('TASK-NEW', 'ba-nghiep', 'DONE', '2026-11-04T00:00:00.000Z')
    task('TASK-IMP', 'juvenis-maxime', 'IMPLEMENTED', '2025-01-01')
    const asked: string[] = []
    check('tms', (cwd) => {
      asked.push(cwd)
      return []
    })
    // juvenis-maxime already waits on its IMPLEMENTED task, so gh is not asked
    expect(asked).toEqual(['C:\\dev\\tms', 'C:\\dev\\ba-nghiep'])
  })
})

describe('rulesCheck — rule 2', () => {
  it('a green open PR blocks with a rule-2 reason whose url is that PR', () => {
    const r = check('tms', prs([greenPr]))
    expect(r.verdict).toBe('blocked')
    expect(r.reasons).toEqual([
      { rule: 2, message: expect.stringContaining(greenPr.url), url: greenPr.url }
    ])
  })

  it('an open PR with a failing or a pending check gives no rule-2 reason', () => {
    expect(isGreen(failingPr)).toBe(false)
    expect(isGreen(pendingPr)).toBe(false)
    expect(isGreen({ url: 'u', statusCheckRollup: [] })).toBe(false)
    const r = check('tms', prs([failingPr, pendingPr]))
    expect(r.verdict).toBe('pass')
    expect(r.reasons).toEqual([])
  })

  it('a gh failure is a warning and never blocks on its own', () => {
    const broken: GhRunner = () => {
      throw new Error('spawn gh ENOENT')
    }
    const r = check('tms', broken)
    expect(r.verdict).toBe('pass')
    expect(r.warnings[0]).toContain('cannot check PRs: spawn gh ENOENT')
  })

  it('one IMPLEMENTED task, however old, blocks naming it; none passes', () => {
    task('TASK-1', 'tms', 'IMPLEMENTED', '2025-01-01')
    const r = check('tms', noPrs)
    expect(r.verdict).toBe('blocked')
    expect(r.reasons).toHaveLength(1)
    expect(r.reasons[0]).toMatchObject({ rule: 2 })
    expect(r.reasons[0].message).toContain('TASK-1')

    db.prepare("UPDATE tasks SET status = 'DONE' WHERE id = 'TASK-1'").run()
    expect(check('tms', noPrs).verdict).toBe('pass')
  })
})

describe('swapWeekSlot', () => {
  it('a clean picked project hands its slot over and the swap is recorded', () => {
    const res = swapWeekSlot(db, dir, WEEK, 'tms', 'capabilities', {
      gh: noPrs,
      now: new Date('2026-11-06T10:00:00Z')
    })
    expect(res.ok).toBe(true)
    const pick = readWeekPick(dir, WEEK)!
    expect(pick.picked).toEqual(['capabilities', 'mavue-studio', 'ba-nghiep', 'juvenis-maxime'])
    expect(pick.swaps).toEqual([{ out: 'tms', in: 'capabilities', at: '2026-11-06T10:00:00.000Z' }])
  })

  it('a READY task in <out> refuses with code 3 naming it and leaves the file byte-identical', () => {
    task('TASK-9', 'tms', 'READY')
    const before = fs.readFileSync(weekPickFile(dir, WEEK))
    const res = swapWeekSlot(db, dir, WEEK, 'tms', 'capabilities', { gh: noPrs })
    expect(res).toMatchObject({ ok: false, code: 3 })
    expect(!res.ok && res.error).toContain('TASK-9')
    expect(fs.readFileSync(weekPickFile(dir, WEEK)).equals(before)).toBe(true)
  })

  it('a green open PR in <out> refuses with code 3 naming the PR and leaves the file unchanged', () => {
    const before = fs.readFileSync(weekPickFile(dir, WEEK))
    const res = swapWeekSlot(db, dir, WEEK, 'tms', 'capabilities', { gh: prs([greenPr]) })
    expect(res).toMatchObject({ ok: false, code: 3 })
    expect(!res.ok && res.error).toContain(greenPr.url)
    expect(fs.readFileSync(weekPickFile(dir, WEEK)).equals(before)).toBe(true)
  })

  it('--override swaps an unclean project and records the reason', () => {
    task('TASK-9', 'tms', 'IN-PROGRESS')
    const res = swapWeekSlot(db, dir, WEEK, 'tms', 'capabilities', {
      override: 'client paused the project',
      gh: noPrs
    })
    expect(res.ok).toBe(true)
    expect(readWeekPick(dir, WEEK)!.swaps[0]).toMatchObject({
      out: 'tms',
      in: 'capabilities',
      override: 'client paused the project'
    })
  })

  it('refuses with code 1 when <out> is not picked or <in> already is, naming the id', () => {
    const notPicked = swapWeekSlot(db, dir, WEEK, 'capabilities', 'tms', { gh: noPrs })
    expect(notPicked).toMatchObject({ ok: false, code: 1 })
    expect(!notPicked.ok && notPicked.error).toContain('"capabilities"')
    const already = swapWeekSlot(db, dir, WEEK, 'tms', 'mavue-studio', { gh: noPrs })
    expect(already).toMatchObject({ ok: false, code: 1 })
    expect(!already.ok && already.error).toContain('"mavue-studio"')
  })
})
