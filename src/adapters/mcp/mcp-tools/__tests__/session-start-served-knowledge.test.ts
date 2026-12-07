import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { SqliteTaskService } from '../../../../core/domain/sqlite-task-service'
import { register, type SessionToolsDeps } from '../session-tools'
import type { GitOps } from '../../../../core/domain/knowledge-git'

// TASK-3910 AC-1 — session_start logs what knowledge_context served to the session.

interface RegisteredTool {
  name: string
  handler: (args?: Record<string, unknown>) => Promise<{
    content: Array<{ type: 'text'; text: string }>
  }>
}

const TEST_DB = path.join(__dirname, '__test-session-start-served__.db')
const noopGit: GitOps = {
  getHeadSha: () => '',
  countCommitsSince: () => 0,
  isAncestor: () => false,
  filesInCommit: () => [],
  commitsInWindow: () => []
}

describe('session_start — served-knowledge log', () => {
  let svc: SqliteTaskService
  const tools: RegisteredTool[] = []

  beforeEach(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB)
    svc = new SqliteTaskService(TEST_DB)
    await svc.ensureProject('proj-s', 'Served Project', '/tmp/s')
    await svc.createTask({
      id: 'TASK-S1',
      projectId: 'proj-s',
      title: 'Rename a label',
      priority: 'medium',
      status: 'READY'
    })
    tools.length = 0
    register(
      {
        registerTool: (name: string, _m: unknown, handler: RegisteredTool['handler']) =>
          tools.push({ name, handler })
      } as unknown as Parameters<typeof register>[0],
      svc as unknown as SessionToolsDeps,
      noopGit
    )
  })

  afterEach(async () => {
    await svc.close()
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB)
  })

  it('one log entry per session, readable by session id', async () => {
    const start = tools.find((t) => t.name === 'session_start')!
    const out = JSON.parse(
      (await start.handler({ projectId: 'proj-s', taskId: 'TASK-S1' })).content[0].text
    ) as { sessionId: string; knowledgeContext: { items: unknown[] } }
    expect(out.knowledgeContext.items).toEqual([])
    const served = await svc.getServedKnowledge(out.sessionId)
    expect(served).toHaveLength(1)
    expect(served[0]).toMatchObject({
      sessionId: out.sessionId,
      taskId: 'TASK-S1',
      slug: null,
      via: 'session_start'
    })
    expect(served[0].note).toMatch(/^nothing relevant/)
    expect(await svc.getServedKnowledge('SESSION-other')).toEqual([])
  })
})
