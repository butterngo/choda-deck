import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import Database from 'better-sqlite3'
import { initSchema } from './repositories/schema'
import { ProjectRepository } from './repositories/project-repository'
import { WorkspaceRepository } from './repositories/workspace-repository'
import { KnowledgeRepository } from './repositories/knowledge-repository'
import { RelationshipRepository } from './repositories/relationship-repository'
import {
  KnowledgeService,
  KnowledgeConflictError,
  KnowledgeNotFoundError,
  KnowledgeValidationError
} from './knowledge-service'
import type { GitOps } from './knowledge-git'
import { parseFrontmatter, serializeFrontmatter } from './knowledge-frontmatter'

class FakeGitOps implements GitOps {
  headSha = 'head1'
  commitsSinceMap = new Map<string, number>()
  /** TASK-2369 — simulate `spawnSync git ENOENT` (git not on the PATH). */
  unavailable = false

  getHeadSha(): string {
    if (this.unavailable) throw new Error('git rev-parse HEAD failed: spawnSync git ENOENT')
    return this.headSha
  }

  countCommitsSince(_cwd: string, sinceSha: string, filePath: string): number {
    if (this.unavailable) throw new Error('git log failed: spawnSync git ENOENT')
    const key = `${sinceSha}::${filePath}`
    return this.commitsSinceMap.get(key) ?? 0
  }

  isAncestor(): boolean {
    return true
  }

  filesInCommit(): string[] {
    return []
  }
}

let tmpDir: string
let projectCwd: string
let dbPath: string
let db: Database.Database
let projects: ProjectRepository
let repo: KnowledgeRepository
let git: FakeGitOps
let svc: KnowledgeService

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-test-'))
  projectCwd = path.join(tmpDir, 'repo')
  fs.mkdirSync(projectCwd, { recursive: true })
  dbPath = path.join(tmpDir, 'test.db')
  db = new Database(dbPath)
  initSchema(db)
  projects = new ProjectRepository(db)
  projects.ensure('proj-k', 'Knowledge Test', projectCwd)
  repo = new KnowledgeRepository(db)
  git = new FakeGitOps()
  svc = new KnowledgeService({
    knowledge: repo,
    projects,
    git,
    contentRoot: path.join(tmpDir, 'vault'),
    now: () => new Date('2026-04-29T00:00:00Z')
  })
})

afterEach(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('createKnowledge', () => {
  it('writes file + index + INDEX.md for project scope', async () => {
    git.headSha = 'sha-aaa'
    const entry = await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Test Decision',
      body: '# body content\n\nsome text\n',
      refs: [{ path: 'src/foo.ts' }]
    })

    expect(entry.slug).toBe('test-decision')
    expect(entry.frontmatter.refs[0].commitSha).toBe('sha-aaa')
    expect(fs.existsSync(entry.filePath)).toBe(true)

    const raw = fs.readFileSync(entry.filePath, 'utf8')
    const { frontmatter, body } = parseFrontmatter(raw)
    expect(frontmatter.type).toBe('decision')
    expect(frontmatter.refs).toEqual([{ path: 'src/foo.ts', commitSha: 'sha-aaa' }])
    expect(body).toContain('# body content')

    const indexRow = repo.get('test-decision')
    expect(indexRow?.title).toBe('Test Decision')

    const indexMd = fs.readFileSync(path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md'), 'utf8')
    expect(indexMd).toContain('test-decision')
    expect(indexMd).toContain('Test Decision')
  })

  it('rejects duplicate slug', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Same Title',
      body: 'a',
      refs: []
    })
    await expect(svc.createKnowledge({
        projectId: 'proj-k',
        type: 'decision',
        scope: 'project',
        title: 'Same Title',
        body: 'b',
        refs: []
      })).rejects.toThrow(KnowledgeConflictError)
  })

  it('rejects unknown projectId', async () => {
    await expect(svc.createKnowledge({
        projectId: 'no-such',
        type: 'decision',
        scope: 'project',
        title: 'X',
        body: 'b',
        refs: []
      })).rejects.toThrow(KnowledgeValidationError)
  })
})

describe('createKnowledge — worktree guard', () => {
  it('rejects workspace whose cwd is a git worktree', async () => {
    const workspaces = new WorkspaceRepository(db)
    const worktreeCwd = path.join(tmpDir, 'repo.worktrees', 'task-1')
    fs.mkdirSync(worktreeCwd, { recursive: true })
    workspaces.add('proj-k', 'ws-wt', 'wt', worktreeCwd)

    const svcWithWs = new KnowledgeService({
      knowledge: repo,
      projects,
      workspaces,
      git,
      contentRoot: path.join(tmpDir, 'vault'),
      now: () => new Date('2026-04-29T00:00:00Z')
    })

    await expect(svcWithWs.createKnowledge({
        projectId: 'proj-k',
        workspaceId: 'ws-wt',
        type: 'spike',
        scope: 'project',
        title: 'Worktree Spike',
        body: 'b',
        refs: []
      })).rejects.toThrow(KnowledgeValidationError)

    const expectedPath = path.join(worktreeCwd, 'docs', 'knowledge', 'worktree-spike.md')
    expect(fs.existsSync(expectedPath)).toBe(false)
    expect(repo.get('worktree-spike')).toBeNull()
  })
})

describe('getKnowledge — staleness', () => {
  it('returns isStale=true with per-ref commitsSince', async () => {
    git.headSha = 'sha-aaa'
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'spike',
      scope: 'project',
      title: 'Spike One',
      body: 'spike body',
      refs: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }]
    })

    git.commitsSinceMap.set('sha-aaa::src/a.ts', 3)
    git.commitsSinceMap.set('sha-aaa::src/b.ts', 0)

    const entry = await svc.getKnowledge('spike-one')
    expect(entry).not.toBeNull()
    expect(entry?.staleness).toEqual([
      { path: 'src/a.ts', commitSha: 'sha-aaa', commitsSince: 3 },
      { path: 'src/b.ts', commitSha: 'sha-aaa', commitsSince: 0 }
    ])
    expect(entry?.isStale).toBe(true)
  })

  it('returns null for missing slug', async () => {
    expect(await svc.getKnowledge('nope')).toBeNull()
  })
})

describe('listKnowledge', () => {
  it('filters by type', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'D1',
      body: 'a',
      refs: []
    })
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'spike',
      scope: 'project',
      title: 'S1',
      body: 'a',
      refs: []
    })

    const decisions = await svc.listKnowledge({ type: 'decision' })
    expect(decisions).toHaveLength(1)
    expect(decisions[0].slug).toBe('d1')

    const all = await svc.listKnowledge()
    expect(all).toHaveLength(2)
  })
})

describe('deleteKnowledge', () => {
  it('removes file + DB row + regenerates INDEX.md', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'spike',
      scope: 'project',
      title: 'Disposable',
      body: 'b',
      refs: []
    })
    const filePath = path.join(projectCwd, 'docs', 'knowledge', 'disposable.md')
    const indexMdPath = path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md')
    expect(fs.existsSync(filePath)).toBe(true)

    const result = await svc.deleteKnowledge('disposable')
    expect(result.slug).toBe('disposable')
    expect(result.deletedFile).toBe(true)
    expect(fs.existsSync(filePath)).toBe(false)
    expect(repo.get('disposable')).toBeNull()

    const indexMd = fs.readFileSync(indexMdPath, 'utf8')
    expect(indexMd).toContain('No entries yet')
  })

  it('throws KnowledgeNotFoundError on missing slug', async () => {
    await expect(svc.deleteKnowledge('nope')).rejects.toThrow(KnowledgeNotFoundError)
  })
})

describe('updateKnowledge', () => {
  it('body-only update keeps pins and lastVerifiedAt', async () => {
    let today = new Date('2026-04-01T00:00:00Z')
    const clocked = new KnowledgeService({
      knowledge: repo,
      projects,
      git,
      contentRoot: path.join(tmpDir, 'vault'),
      now: () => today
    })
    git.headSha = 'sha-a'
    await clocked.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Body Only',
      body: 'old body\n',
      refs: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }]
    })

    git.headSha = 'sha-b'
    today = new Date('2026-04-29T00:00:00Z')
    git.commitsSinceMap.set('sha-a::src/a.ts', 3)
    const result = await clocked.updateKnowledge({ slug: 'body-only', body: 'new body\n' })

    expect(result.body).toBe('new body\n')
    expect(result.frontmatter.refs.map((r) => r.commitSha)).toEqual(['sha-a', 'sha-a'])
    expect(result.frontmatter.lastVerifiedAt).toBe('2026-04-01')
    expect(result.isStale).toBe(true)

    const onDisk = parseFrontmatter(
      fs.readFileSync(path.join(projectCwd, 'docs', 'knowledge', 'body-only.md'), 'utf8')
    )
    expect(onDisk.frontmatter.refs.map((r) => r.commitSha)).toEqual(['sha-a', 'sha-a'])
    expect(onDisk.frontmatter.lastVerifiedAt).toBe('2026-04-01')
    expect(repo.get('body-only')?.lastVerifiedAt).toBe('2026-04-01')
  })

  it('updates body with refs passed, re-pins refs to HEAD, bumps lastVerifiedAt', async () => {
    git.headSha = 'sha-old'
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Edit Me',
      body: 'old body\n',
      refs: [{ path: 'src/y.ts' }]
    })
    git.commitsSinceMap.set('sha-old::src/y.ts', 4)
    expect((await svc.getKnowledge('edit-me'))?.isStale).toBe(true)

    git.headSha = 'sha-new'
    git.commitsSinceMap.set('sha-new::src/y.ts', 0)
    const result = await svc.updateKnowledge({
      slug: 'edit-me',
      body: 'new body\n',
      refs: [{ path: 'src/y.ts' }]
    })

    expect(result.body).toBe('new body\n')
    expect(result.frontmatter.refs[0].commitSha).toBe('sha-new')
    expect(result.frontmatter.lastVerifiedAt).toBe('2026-04-29')
    expect(result.isStale).toBe(false)

    const after = await svc.getKnowledge('edit-me')
    expect(after?.body).toContain('new body')
    expect(after?.body).not.toContain('old body')
    expect(after?.frontmatter.refs[0].commitSha).toBe('sha-new')
    expect(after?.isStale).toBe(false)
  })

  it('replaces refs when provided, body unchanged', async () => {
    git.headSha = 'sha-aaa'
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'spike',
      scope: 'project',
      title: 'Refs Only',
      body: 'keep me\n',
      refs: [{ path: 'src/old.ts' }]
    })

    git.headSha = 'sha-bbb'
    const result = await svc.updateKnowledge({
      slug: 'refs-only',
      refs: [{ path: 'src/new1.ts' }, { path: 'src/new2.ts' }]
    })

    expect(result.body).toContain('keep me')
    expect(result.frontmatter.refs).toEqual([
      { path: 'src/new1.ts', commitSha: 'sha-bbb' },
      { path: 'src/new2.ts', commitSha: 'sha-bbb' }
    ])
  })

  it('throws KnowledgeNotFoundError on missing slug', async () => {
    await expect(svc.updateKnowledge({ slug: 'nope', body: 'x' })).rejects.toThrow(KnowledgeNotFoundError)
  })

  it('throws KnowledgeValidationError when neither body nor refs provided', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'spike',
      scope: 'project',
      title: 'No Op',
      body: 'b',
      refs: []
    })
    await expect(svc.updateKnowledge({ slug: 'no-op' })).rejects.toThrow(KnowledgeValidationError)
  })

  it('regenerates INDEX.md after update', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Reindex',
      body: 'old',
      refs: []
    })
    const indexMdPath = path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md')
    fs.unlinkSync(indexMdPath)
    expect(fs.existsSync(indexMdPath)).toBe(false)

    await svc.updateKnowledge({ slug: 'reindex', body: 'new body\n' })

    const after = fs.readFileSync(indexMdPath, 'utf8')
    expect(after).toContain('reindex')
  })

  it('preserves a hand-edited title/date on an unrelated entry when INDEX.md regenerates (TASK-1432)', async () => {
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'gotcha',
      scope: 'project',
      title: 'Old Title',
      body: 'body\n',
      refs: []
    })
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Unrelated',
      body: 'body\n',
      refs: []
    })

    const handEditedPath = path.join(projectCwd, 'docs', 'knowledge', 'old-title.md')
    const raw = fs.readFileSync(handEditedPath, 'utf8')
    const { frontmatter, body } = parseFrontmatter(raw)
    frontmatter.title = 'New Hand-Edited Title'
    frontmatter.lastVerifiedAt = '2026-07-01'
    fs.writeFileSync(handEditedPath, serializeFrontmatter(frontmatter, body), 'utf8')

    // A write on the UNRELATED entry regenerates INDEX.md from the DB —
    // this used to revert old-title's DB-cached (stale) title/date.
    await svc.updateKnowledge({ slug: 'unrelated', body: 'new body\n' })

    const indexMd = fs.readFileSync(
      path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md'),
      'utf8'
    )
    expect(indexMd).toContain('New Hand-Edited Title')
    expect(indexMd).not.toContain('Old Title')
    expect(indexMd).toContain('2026-07-01')

    // DB row itself is untouched (write-path fix deliberately deferred — see
    // updateKnowledge's TASK-1432 comment); only the rendered index reads disk.
    expect((await repo.get('old-title'))?.title).toBe('Old Title')
  })
})

describe('verifyKnowledge', () => {
  it('re-pins refs to new HEAD and resets staleness', async () => {
    git.headSha = 'sha-old'
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'learning',
      scope: 'project',
      title: 'Learn One',
      body: 'b',
      refs: [{ path: 'src/x.ts' }]
    })
    git.commitsSinceMap.set('sha-old::src/x.ts', 5)

    const before = await svc.getKnowledge('learn-one')
    expect(before?.isStale).toBe(true)

    git.headSha = 'sha-new'
    git.commitsSinceMap.set('sha-new::src/x.ts', 0)
    const result = await svc.verifyKnowledge('learn-one')

    expect(result.isStale).toBe(false)
    expect(result.refs[0].commitSha).toBe('sha-new')

    const after = await svc.getKnowledge('learn-one')
    expect(after?.frontmatter.refs[0].commitSha).toBe('sha-new')
    expect(after?.isStale).toBe(false)
  })
})

// ── TASK-2369 — a git failure is never written as an empty SHA ───────────────
// The MCP server spawns git without a shell; with git missing from its PATH,
// every pin used to land as `commitSha: ` and staleness read as fresh.
describe('TASK-2369 — git unavailable', () => {
  async function createPinned(title: string): Promise<string> {
    git.headSha = 'sha-good'
    const entry = await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'learning',
      scope: 'project',
      title,
      body: 'original body\n',
      refs: [{ path: 'src/x.ts' }]
    })
    return entry.slug
  }

  it('createKnowledge refuses a ref that needs HEAD, and writes nothing', async () => {
    git.unavailable = true
    await expect(
      svc.createKnowledge({
        projectId: 'proj-k',
        type: 'learning',
        scope: 'project',
        title: 'Needs Head',
        body: 'b',
        refs: [{ path: 'src/x.ts' }]
      })
    ).rejects.toThrow(/cannot pin refs to HEAD in .*ENOENT/)

    expect(fs.existsSync(path.join(projectCwd, 'docs', 'knowledge', 'needs-head.md'))).toBe(false)
    expect(repo.get('needs-head')).toBeNull()
  })

  it('createKnowledge still accepts refs that carry their own SHA', async () => {
    git.unavailable = true
    const entry = await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'learning',
      scope: 'project',
      title: 'Own Sha',
      body: 'b',
      refs: [{ path: 'src/x.ts', commitSha: 'sha-given' }]
    })
    expect(entry.frontmatter.refs).toEqual([{ path: 'src/x.ts', commitSha: 'sha-given' }])
  })

  it('verifyKnowledge fails and leaves the file and the DB row untouched', async () => {
    const slug = await createPinned('Verify Me')
    const filePath = repo.get(slug)!.filePath
    const before = fs.readFileSync(filePath, 'utf8')
    const rowBefore = repo.get(slug)

    git.unavailable = true
    await expect(svc.verifyKnowledge(slug)).rejects.toThrow(KnowledgeValidationError)

    expect(fs.readFileSync(filePath, 'utf8')).toBe(before)
    expect(parseFrontmatter(before).frontmatter.refs[0].commitSha).toBe('sha-good')
    expect(repo.get(slug)).toEqual(rowBefore)
  })

  it('updateKnowledge (body only) keeps the pinned SHA without needing git (TASK-3139)', async () => {
    const slug = await createPinned('Update Me')
    const filePath = repo.get(slug)!.filePath

    git.unavailable = true
    await svc.updateKnowledge({ slug, body: 'new body\n' })
    const after = parseFrontmatter(fs.readFileSync(filePath, 'utf8'))
    expect(after.frontmatter.refs[0].commitSha).toBe('sha-good')
    expect(after.body).toContain('new body')
  })

  it('updateKnowledge (refs passed) fails instead of blanking the pinned SHA', async () => {
    const slug = await createPinned('Update Refs')
    const filePath = repo.get(slug)!.filePath
    const before = fs.readFileSync(filePath, 'utf8')

    git.unavailable = true
    await expect(
      svc.updateKnowledge({ slug, body: 'new body\n', refs: [{ path: 'src/x.ts' }] })
    ).rejects.toThrow(/cannot pin refs to HEAD/)
    expect(fs.readFileSync(filePath, 'utf8')).toBe(before)
  })

  it('reports drift it cannot count as unknown, not as fresh — and INDEX.md says so', async () => {
    const slug = await createPinned('Unknown Drift')

    git.unavailable = true
    const entry = await svc.getKnowledge(slug)
    expect(entry?.staleness[0].commitsSince).toBe(-1)
    expect(entry?.isStale).toBe(false)
    expect(entry?.stalenessUnknown).toBe(true)

    // Any regeneration renders the row with `?`, distinct from fresh ('') and stale ('✱').
    await svc.createKnowledge({
      projectId: 'proj-k',
      type: 'learning',
      scope: 'project',
      title: 'Trigger Regen',
      body: 'b',
      refs: []
    })
    const indexMd = fs.readFileSync(path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md'), 'utf8')
    const row = indexMd.split('\n').find((l) => l.startsWith(`| [${slug}]`))
    expect(row?.trimEnd().endsWith('| ? |')).toBe(true)
    expect(indexMd).toContain('? staleness unknown')
  })

  it('a pinned ref with git available is neither stale nor unknown', async () => {
    const slug = await createPinned('Fresh One')
    const entry = await svc.getKnowledge(slug)
    expect(entry?.isStale).toBe(false)
    expect(entry?.stalenessUnknown).toBe(false)
  })
})

// ── ADR-022 (TASK-651) — workspace-scoped knowledge ──────────────────────────
describe('workspace-scoped knowledge', () => {
  let workspaces: WorkspaceRepository
  let workspaceCwd: string
  let wsSvc: KnowledgeService

  beforeEach(() => {
    workspaces = new WorkspaceRepository(db)
    workspaceCwd = path.join(tmpDir, 'ws-repo')
    fs.mkdirSync(workspaceCwd, { recursive: true })
    workspaces.add('proj-k', 'ws-1', 'Workspace 1', workspaceCwd)
    // sibling project + workspace to test cross-project guard
    projects.ensure('proj-other', 'Other', path.join(tmpDir, 'other'))
    workspaces.add('proj-other', 'ws-other', 'Other WS', path.join(tmpDir, 'other-ws'))
    wsSvc = new KnowledgeService({
      knowledge: repo,
      projects,
      workspaces,
      git,
      contentRoot: path.join(tmpDir, 'vault'),
      now: () => new Date('2026-04-29T00:00:00Z')
    })
  })

  it('createKnowledge with workspaceId writes file under workspaceCwd', async () => {
    const entry = await wsSvc.createKnowledge({
      projectId: 'proj-k',
      workspaceId: 'ws-1',
      type: 'decision',
      scope: 'project',
      title: 'WS Decision',
      body: 'body\n',
      refs: []
    })

    expect(entry.filePath).toBe(path.join(workspaceCwd, 'docs', 'knowledge', 'ws-decision.md'))
    expect(fs.existsSync(entry.filePath)).toBe(true)
    expect(entry.frontmatter.workspaceId).toBe('ws-1')

    const indexRow = repo.get('ws-decision')
    expect(indexRow?.workspaceId).toBe('ws-1')

    const wsIndex = fs.readFileSync(path.join(workspaceCwd, 'docs', 'knowledge', 'INDEX.md'), 'utf8')
    expect(wsIndex).toContain('ws-decision')
    expect(wsIndex).toContain('proj-k/ws-1')

    // Project INDEX.md should not list it
    const projIndexPath = path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md')
    if (fs.existsSync(projIndexPath)) {
      const projIndex = fs.readFileSync(projIndexPath, 'utf8')
      expect(projIndex).not.toContain('ws-decision')
    }
  })

  // TASK-2369 — work-project-b-be's SAD note is project-level (workspaceId null) but
  // its file sits in the work-project-b-be workspace folder; every workspace regen
  // used to rewrite that folder's INDEX.md without it.
  it("a workspace INDEX.md keeps a project-level entry whose file lives in that folder", async () => {
    const fp = path.join(workspaceCwd, 'docs', 'knowledge', 'project-level-here.md')
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(
      fp,
      serializeFrontmatter(
        {
          type: 'evaluation',
          title: 'Project Level Here',
          projectId: 'proj-k',
          scope: 'project',
          refs: [],
          createdAt: '2026-10-02',
          lastVerifiedAt: '2026-10-02'
        },
        '# body\n'
      ),
      'utf8'
    )
    await wsSvc.registerExistingKnowledge({ filePath: fp, projectId: 'proj-k' })
    expect(repo.get('project-level-here')?.workspaceId).toBeNull()

    await wsSvc.createKnowledge({
      projectId: 'proj-k',
      workspaceId: 'ws-1',
      type: 'decision',
      scope: 'project',
      title: 'WS Note',
      body: 'b',
      refs: []
    })

    const wsIndex = fs.readFileSync(path.join(workspaceCwd, 'docs', 'knowledge', 'INDEX.md'), 'utf8')
    expect(wsIndex).toContain('ws-note')
    expect(wsIndex).toContain('project-level-here')

    // ...and the project folder's INDEX.md does not claim a file it does not hold.
    const projIndexPath = path.join(projectCwd, 'docs', 'knowledge', 'INDEX.md')
    if (fs.existsSync(projIndexPath)) {
      expect(fs.readFileSync(projIndexPath, 'utf8')).not.toContain('project-level-here')
    }
  })

  it('createKnowledge rejects workspaceId from a different project', async () => {
    await expect(wsSvc.createKnowledge({
        projectId: 'proj-k',
        workspaceId: 'ws-other',
        type: 'decision',
        scope: 'project',
        title: 'Cross Project',
        body: 'b',
        refs: []
      })).rejects.toThrow(KnowledgeValidationError)
  })

  it('createKnowledge rejects unknown workspaceId', async () => {
    await expect(wsSvc.createKnowledge({
        projectId: 'proj-k',
        workspaceId: 'no-such-ws',
        type: 'decision',
        scope: 'project',
        title: 'Bad',
        body: 'b',
        refs: []
      })).rejects.toThrow(KnowledgeValidationError)
  })

  it('listKnowledge filters by workspaceId', async () => {
    await wsSvc.createKnowledge({
      projectId: 'proj-k',
      workspaceId: 'ws-1',
      type: 'decision',
      scope: 'project',
      title: 'WS Entry',
      body: 'b',
      refs: []
    })
    await wsSvc.createKnowledge({
      projectId: 'proj-k',
      type: 'decision',
      scope: 'project',
      title: 'Project Entry',
      body: 'b',
      refs: []
    })

    expect(await wsSvc.listKnowledge({ workspaceId: 'ws-1' })).toHaveLength(1)
    expect((await wsSvc.listKnowledge({ workspaceId: 'ws-1' }))[0].slug).toBe('ws-entry')
    expect(await wsSvc.listKnowledge({ workspaceId: null })).toHaveLength(1)
    expect((await wsSvc.listKnowledge({ workspaceId: null }))[0].slug).toBe('project-entry')
    expect(await wsSvc.listKnowledge({ projectId: 'proj-k' })).toHaveLength(2)
  })

  it('frontmatter round-trip preserves workspaceId', async () => {
    await wsSvc.createKnowledge({
      projectId: 'proj-k',
      workspaceId: 'ws-1',
      type: 'decision',
      scope: 'project',
      title: 'Round Trip',
      body: 'b',
      refs: []
    })
    const filePath = path.join(workspaceCwd, 'docs', 'knowledge', 'round-trip.md')
    const raw = fs.readFileSync(filePath, 'utf8')
    expect(raw).toContain('workspaceId: ws-1')
    const { frontmatter } = parseFrontmatter(raw)
    expect(frontmatter.workspaceId).toBe('ws-1')
  })

  describe('registerExistingKnowledge', () => {
    function writePreExisting(targetCwd: string, slug: string, workspaceId?: string): string {
      const fp = path.join(targetCwd, 'docs', 'knowledge', `${slug}.md`)
      fs.mkdirSync(path.dirname(fp), { recursive: true })
      const content = serializeFrontmatter(
        {
          type: 'decision',
          title: `Title ${slug}`,
          projectId: 'proj-k',
          workspaceId,
          scope: 'project',
          refs: [],
          createdAt: '2026-01-15',
          lastVerifiedAt: '2026-01-15'
        },
        '# body\n'
      )
      fs.writeFileSync(fp, content, 'utf8')
      return fp
    }

    it('indexes an existing workspace-scoped file without rewriting it', async () => {
      const fp = writePreExisting(workspaceCwd, 'pre-existing', 'ws-1')
      const before = fs.readFileSync(fp, 'utf8')

      const entry = await wsSvc.registerExistingKnowledge({
        filePath: fp,
        projectId: 'proj-k',
        workspaceId: 'ws-1'
      })

      expect(entry.slug).toBe('pre-existing')
      expect(entry.frontmatter.createdAt).toBe('2026-01-15')

      const after = fs.readFileSync(fp, 'utf8')
      expect(after).toBe(before) // not modified

      const row = repo.get('pre-existing')
      expect(row?.workspaceId).toBe('ws-1')
      expect(row?.title).toBe('Title pre-existing')
    })

    it('is idempotent on re-run', async () => {
      const fp = writePreExisting(workspaceCwd, 'idem', 'ws-1')
      await wsSvc.registerExistingKnowledge({
        filePath: fp,
        projectId: 'proj-k',
        workspaceId: 'ws-1'
      })
      await wsSvc.registerExistingKnowledge({
        filePath: fp,
        projectId: 'proj-k',
        workspaceId: 'ws-1'
      })
      expect(repo.list({ projectId: 'proj-k', workspaceId: 'ws-1' })).toHaveLength(1)
    })

    it('rejects projectId mismatch with frontmatter', async () => {
      const fp = writePreExisting(workspaceCwd, 'mismatch', 'ws-1')
      await expect(wsSvc.registerExistingKnowledge({
          filePath: fp,
          projectId: 'proj-other',
          workspaceId: 'ws-1'
        })).rejects.toThrow(KnowledgeValidationError)
    })

    it('rejects workspaceId mismatch with frontmatter', async () => {
      const fp = writePreExisting(workspaceCwd, 'wsmismatch', 'ws-1')
      await expect(wsSvc.registerExistingKnowledge({
          filePath: fp,
          projectId: 'proj-k',
          workspaceId: undefined
        })).rejects.toThrow(KnowledgeValidationError)
    })

    it('rejects file that does not exist', async () => {
      await expect(wsSvc.registerExistingKnowledge({
          filePath: path.join(tmpDir, 'nope.md'),
          projectId: 'proj-k'
        })).rejects.toThrow(KnowledgeValidationError)
    })
  })

  it('schema migration is idempotent (re-run initSchema is safe)', () => {
    expect(() => initSchema(db)).not.toThrow()
    expect(() => initSchema(db)).not.toThrow()
    // workspace_id column still queryable
    const cols = db.pragma('table_info(knowledge_index)') as Array<{ name: string }>
    expect(cols.some((c) => c.name === 'workspace_id')).toBe(true)
  })

  // TASK-992 — feature/gotcha create derives ADR-NNN graph edges via the edge port.
  describe('write-path edge sync', () => {
    let edges: RelationshipRepository
    let edgeSvc: KnowledgeService

    beforeEach(() => {
      edges = new RelationshipRepository(db)
      edgeSvc = new KnowledgeService({
        knowledge: repo,
        projects,
        git,
        contentRoot: path.join(tmpDir, 'vault'),
        now: () => new Date('2026-04-29T00:00:00Z'),
        edges
      })
    })

    it('creating a feature derives REALIZES (task→feature) + IN (feature→workspace)', async () => {
      const f = await edgeSvc.createKnowledge({
        projectId: 'proj-k',
        type: 'feature',
        scope: 'project',
        title: 'Sync Feature',
        body: 'b',
        refs: [],
        structured: {
          realizesTasks: ['TASK-101', 'TASK-102'],
          inWorkspaces: ['ws-api', 'ws-portal']
        }
      })

      expect(edges.getTo(f.slug, 'REALIZES').map((e) => e.fromId).sort()).toEqual([
        'TASK-101',
        'TASK-102'
      ])
      expect(edges.getFrom(f.slug, 'IN').map((e) => e.toId).sort()).toEqual(['ws-api', 'ws-portal'])
    })

    it('creating a gotcha derives ABOUT (gotcha→feature)', async () => {
      const f = await edgeSvc.createKnowledge({
        projectId: 'proj-k',
        type: 'feature',
        scope: 'project',
        title: 'Host Feature',
        body: 'b',
        refs: []
      })
      const g = await edgeSvc.createKnowledge({
        projectId: 'proj-k',
        type: 'gotcha',
        scope: 'project',
        title: 'A Gotcha',
        body: 'b',
        refs: [],
        structured: { affectedFeatureId: f.slug }
      })

      expect(edges.getTo(f.slug, 'ABOUT').map((e) => e.fromId)).toEqual([g.slug])
    })

    it('a feature with no structured frontmatter creates no edges', async () => {
      const f = await edgeSvc.createKnowledge({
        projectId: 'proj-k',
        type: 'feature',
        scope: 'project',
        title: 'Bare Feature',
        body: 'b',
        refs: []
      })
      expect(edges.getFrom(f.slug)).toHaveLength(0)
      expect(edges.getTo(f.slug)).toHaveLength(0)
    })
  })
})
