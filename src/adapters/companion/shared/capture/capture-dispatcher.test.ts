import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { CompanionCaptureDispatcher } from './capture-dispatcher'
import {
  CaptureBadRequestError,
  CaptureNotFoundError,
  type CaptureRequest
} from './capture-contract'
import type { BackendTaskService } from '../../../../core/domain/backend-task-service.interface'

function makeSvc(): BackendTaskService {
  return {
    getProject: vi.fn(async (id: string) => (id === 'choda-deck' ? { id } : null)),
    createInbox: vi.fn(async () => ({ id: 'INBOX-1' })),
    createTask: vi.fn(async () => ({ id: 'TASK-9' })),
    openConversation: vi.fn(async () => ({ id: 'CONV-1' })),
    addConversationMessage: vi.fn(async () => ({ id: 'MSG-1', conversationId: 'CONV-7' })),
    createKnowledge: vi.fn(async () => ({ slug: 'adr-x' }))
  } as unknown as BackendTaskService
}

// 1x1 transparent PNG as a base64 data URL.
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let ARTIFACTS: string
beforeEach(() => {
  ARTIFACTS = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-artifacts-'))
})
afterEach(() => {
  fs.rmSync(ARTIFACTS, { recursive: true, force: true })
})
const make = (svc: BackendTaskService): CompanionCaptureDispatcher =>
  new CompanionCaptureDispatcher(svc, ARTIFACTS)

const base = { kind: 'text' as const, sourceUrl: 'http://ex.com/p' }
const payload = { text: 'hello world', projectId: 'choda-deck' }

describe('CompanionCaptureDispatcher — text kind', () => {
  it('inbox → createInbox with source appended, returns inbox id', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({
      ...base,
      destination: 'inbox',
      payload
    })
    expect(res).toEqual({ id: 'INBOX-1', destination: 'inbox' })
    expect(svc.createInbox).toHaveBeenCalledWith({
      projectId: 'choda-deck',
      content: 'hello world\n\nSource: http://ex.com/p'
    })
  })

  it('task → createTask with derived title + body, returns task id', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({
      ...base,
      destination: 'task',
      payload: { ...payload, title: 'My title' }
    })
    expect(res).toEqual({ id: 'TASK-9', destination: 'task' })
    expect(svc.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'choda-deck', title: 'My title' })
    )
    const body = (svc.createTask as ReturnType<typeof vi.fn>).mock.calls[0][0].body
    expect(body).toContain('Source: http://ex.com/p')
  })

  it('conversation (no id) → openConversation, returns new conversation id', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({
      ...base,
      destination: 'conversation',
      payload
    })
    expect(res).toEqual({ id: 'CONV-1', destination: 'conversation' })
    expect(svc.openConversation).toHaveBeenCalled()
    expect(svc.addConversationMessage).not.toHaveBeenCalled()
  })

  it('conversation (with conversationId) → addConversationMessage reply, returns that thread id', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({
      ...base,
      destination: 'conversation',
      payload: { ...payload, conversationId: 'CONV-42' }
    })
    expect(res).toEqual({ id: 'CONV-42', destination: 'conversation' })
    expect(svc.addConversationMessage).toHaveBeenCalledWith({
      conversationId: 'CONV-42',
      authorName: 'companion',
      content: 'hello world\n\nSource: http://ex.com/p'
    })
    expect(svc.openConversation).not.toHaveBeenCalled()
  })

  it('knowledge → createKnowledge (default type learning, project scope), returns slug', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({
      ...base,
      destination: 'knowledge',
      payload
    })
    expect(res).toEqual({ id: 'adr-x', destination: 'knowledge' })
    expect(svc.createKnowledge).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'choda-deck', type: 'learning', scope: 'project', refs: [] })
    )
  })

  it('honors an explicit knowledgeType override', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      ...base,
      destination: 'knowledge',
      payload: { ...payload, knowledgeType: 'gotcha' }
    })
    expect(svc.createKnowledge).toHaveBeenCalledWith(expect.objectContaining({ type: 'gotcha' }))
  })

  it.each([
    ['string payload (no projectId)', 'just text'],
    ['missing projectId', { text: 'hi' }],
    ['missing text', { projectId: 'choda-deck' }],
    ['empty text', { text: '', projectId: 'choda-deck' }]
  ])('throws CaptureBadRequestError on %s', async (_label, badPayload) => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch({
        ...base,
        destination: 'inbox',
        payload: badPayload
      })
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

})

describe('CompanionCaptureDispatcher — image kind', () => {
  const imgReq = (destination: string, extra = {}): CaptureRequest =>
    ({
      kind: 'image',
      destination,
      sourceUrl: 'http://ex.com/p',
      payload: { dataUrl: PNG_DATA_URL, projectId: 'choda-deck', ...extra }
    }) as CaptureRequest

  it('decodes the data URL, writes a file under artifacts/captures, references it', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(imgReq('knowledge'))
    expect(res.destination).toBe('knowledge')
    const captures = fs.readdirSync(path.join(ARTIFACTS, 'captures'))
    expect(captures).toHaveLength(1)
    expect(captures[0]).toMatch(/\.png$/)
    const body = (svc.createKnowledge as ReturnType<typeof vi.fn>).mock.calls[0][0].body
    expect(body).toContain(captures[0])
  })

  it.each(['inbox', 'task'])('rejects the sync-eligible destination %s with 400', async (dest) => {
    const svc = makeSvc()
    await expect(make(svc).dispatch(imgReq(dest))).rejects.toBeInstanceOf(CaptureBadRequestError)
    // nothing written when the destination is rejected
    expect(fs.existsSync(path.join(ARTIFACTS, 'captures'))).toBe(false)
  })

  it.each([
    ['non-data-URL', 'https://x/y.png'],
    ['non-image mime', 'data:text/plain;base64,aGk='],
    ['non-string', 123]
  ])('rejects a bad image payload (%s)', async (_label, dataUrl) => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(imgReq('conversation', { dataUrl }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })
})

// TASK-3156 — screenshots of credential pages are refused unless opted in.
describe('CompanionCaptureDispatcher — credential pages (TASK-3156)', () => {
  const RUNNER_URL = 'https://github.com/o/r/settings/actions/runners/new'
  const capturesCount = (): number =>
    fs.existsSync(path.join(ARTIFACTS, 'captures'))
      ? fs.readdirSync(path.join(ARTIFACTS, 'captures')).length
      : 0
  const imgFrom = (sourceUrl: string, extra = {}): CaptureRequest =>
    ({
      kind: 'image',
      destination: 'knowledge',
      sourceUrl,
      payload: { dataUrl: PNG_DATA_URL, projectId: 'choda-deck', ...extra }
    }) as CaptureRequest
  const elFrom = (sourceUrl: string, extra = {}): CaptureRequest =>
    ({
      kind: 'element',
      destination: 'knowledge',
      sourceUrl,
      payload: {
        pick: { selector: '#token', label: 'token' },
        markdown: 'some text',
        projectId: 'choda-deck',
        ...extra
      }
    }) as CaptureRequest

  it('refuses an image capture of the runner registration page and writes nothing', async () => {
    const svc = makeSvc()
    const err = await make(svc)
      .dispatch(imgFrom(RUNNER_URL))
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CaptureBadRequestError)
    expect((err as Error).message).toContain('credential page')
    expect((err as Error).message).toContain('allowSensitive')
    expect(capturesCount()).toBe(0)
    expect(svc.createKnowledge).not.toHaveBeenCalled()
  })

  it('keeps the same capture when payload.allowSensitive is true', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(imgFrom(RUNNER_URL, { allowSensitive: true }))
    expect(capturesCount()).toBe(1)
  })

  it('refuses an element crop from that page, but not a text-only element pick', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(elFrom(RUNNER_URL, { dataUrl: PNG_DATA_URL }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
    expect(capturesCount()).toBe(0)
    await make(svc).dispatch(elFrom(RUNNER_URL))
    expect(svc.createKnowledge).toHaveBeenCalledTimes(1)
  })

  it('an ordinary page needs no allowSensitive', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(imgFrom('https://example.com/page'))
    expect(capturesCount()).toBe(1)
  })
})

describe('CompanionCaptureDispatcher — network kind', () => {
  const record = {
    method: 'GET',
    url: 'https://api.x/me',
    status: 200,
    responseHeaders: { 'content-type': 'application/json' },
    cookies: { session: 'abc' }
  }
  const netReq = (destination: string, rec: unknown = record): CaptureRequest =>
    ({
      kind: 'network',
      destination,
      sourceUrl: 'http://ex.com/p',
      payload: { record: rec, projectId: 'choda-deck' }
    }) as CaptureRequest

  it('persists a headers/cookies record into the entry body, no response body', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(netReq('conversation'))
    expect(res.destination).toBe('conversation')
    const content = (svc.openConversation as ReturnType<typeof vi.fn>).mock.calls[0][0]
      .initialMessage.content
    expect(content).toContain('GET https://api.x/me')
    expect(content).toContain('content-type')
    expect(content).toContain('session')
  })

  it.each(['inbox', 'task'])('rejects the sync-eligible destination %s with 400', async (dest) => {
    const svc = makeSvc()
    await expect(make(svc).dispatch(netReq(dest))).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  it('rejects a record missing method/url', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(netReq('knowledge', { url: 'https://x' }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  // TASK-3155 — the stored message never carries the credential value; the
  // header name survives so a reader knows it was sent.
  it('redacts an authorization header before the conversation message is stored', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(
      netReq('conversation', {
        ...record,
        requestHeaders: { authorization: 'Bearer zz_test_secret_0001', accept: '*/*' }
      })
    )
    const content = (svc.openConversation as ReturnType<typeof vi.fn>).mock.calls[0][0]
      .initialMessage.content
    expect(content).toContain('[redacted]')
    expect(content).toContain('authorization')
    expect(content).not.toContain('zz_test_secret_0001')
  })
})

describe('CompanionCaptureDispatcher — network-bundle kind (TASK-1372)', () => {
  const entries = [
    { method: 'GET', url: 'https://api.ex.com/a', status: 200, requestHeaders: { accept: '*/*' } },
    { method: 'POST', url: 'https://api.ex.com/b', status: 201, body: '{"ok":true}' },
    { method: 'GET', url: 'https://ex.com/app.js', status: 200 }
  ]
  const bundleReq = (destination: 'inbox' | 'task' | 'conversation' | 'knowledge', payload: unknown): CaptureRequest => ({
    kind: 'network-bundle',
    destination,
    sourceUrl: 'http://ex.com/p',
    payload
  })

  it('writes exactly ONE valid HAR 1.2 file and ONE conversation row linking it', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(
      bundleReq('conversation', { entries, projectId: 'choda-deck' })
    )
    expect(res).toEqual({ id: 'CONV-1', destination: 'conversation' })

    const dir = path.join(ARTIFACTS, 'captures')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.har'))
    expect(files).toHaveLength(1)

    const har = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'))
    expect(har.log.version).toBe('1.2')
    expect(har.log.creator.name).toBe('choda-capture')
    expect(har.log.entries).toHaveLength(3)
    expect(har.log.entries[0].request.method).toBe('GET')
    expect(har.log.entries[1].response.content.text).toBe('{"ok":true}')

    expect(svc.openConversation).toHaveBeenCalledTimes(1)
    const call = (svc.openConversation as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(call.initialMessage.content).toContain(files[0])
    expect(call.initialMessage.content).toContain('3 requests')
  })

  // TASK-3155 — the HAR on disk is redacted too (same parse call site).
  it('writes a HAR whose text carries [redacted] and never the pushed secret', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(
      bundleReq('conversation', {
        entries: [
          {
            method: 'GET',
            url: 'https://api.ex.com/a',
            status: 200,
            requestHeaders: { authorization: 'Bearer zz_test_secret_0001' }
          }
        ],
        projectId: 'choda-deck'
      })
    )
    const dir = path.join(ARTIFACTS, 'captures')
    const file = fs.readdirSync(dir).find((f) => f.endsWith('.har')) as string
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    expect(text).toContain('[redacted]')
    expect(text).not.toContain('zz_test_secret_0001')
  })

  it('empty entries → CaptureBadRequestError (400)', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(bundleReq('conversation', { entries: [], projectId: 'choda-deck' }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  it('inbox destination → guarded 400 (local-only)', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(bundleReq('inbox', { entries, projectId: 'choda-deck' }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  it('malformed entry (missing url) → CaptureBadRequestError', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(
        bundleReq('knowledge', { entries: [{ method: 'GET' }], projectId: 'choda-deck' })
      )
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })
})

describe('CompanionCaptureDispatcher — discovery-session kind (TASK-1410)', () => {
  const events = [
    { type: 'nav', ts: 1, url: 'https://shop.ex/products', title: 'Products' },
    { type: 'click', ts: 2, url: 'https://shop.ex/products', selector: '[data-testid=add]', text: 'Add to cart' },
    { type: 'apicall', ts: 3, url: 'https://api.ex/cart', method: 'POST', status: 201 },
    { type: 'snapshot', ts: 4, url: 'https://shop.ex/cart', snapshotId: 's1' }
  ]
  const SECRET = 'SUPERSECRET_TOKEN_abc123'
  const snapshots = [{ id: 's1', html: `<div data-token="${SECRET}">cart</div>`, css: 'div{color:red}' }]
  const discReq = (
    destination: 'inbox' | 'task' | 'conversation' | 'knowledge',
    payload: unknown
  ): CaptureRequest => ({
    kind: 'discovery-session',
    destination,
    sourceUrl: 'http://shop.ex/products',
    payload
  })

  it('writes timeline.jsonl (one event per line) + draft.md, returns inbox id (AC-2)', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(discReq('inbox', { events, snapshots, projectId: 'choda-deck' }))
    expect(res).toEqual({ id: 'INBOX-1', destination: 'inbox' })

    const capturesDir = path.join(ARTIFACTS, 'captures')
    const sessionDir = fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-'))
    expect(sessionDir).toBeDefined()
    const dir = path.join(capturesDir, sessionDir as string)

    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8').trimEnd()
    const lines = jsonl.split('\n')
    expect(lines).toHaveLength(4)
    expect(lines.every((l) => JSON.parse(l).type)).toBe(true)

    const draft = fs.readFileSync(path.join(dir, 'draft.md'), 'utf8')
    expect(draft).toContain('# Discovery session')
    expect(draft).toContain('POST')
    // snapshot html + css written under snapshots/
    expect(fs.existsSync(path.join(dir, 'snapshots', 's1.html'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'snapshots', 's1.css'))).toBe(true)
  })

  it('persists an apicall event with a response body + reflects it in the draft (TASK-1419)', async () => {
    const svc = makeSvc()
    const withApi = [
      { type: 'nav', ts: 1, url: 'https://shop.ex/products', title: 'Products' },
      { type: 'apicall', ts: 2, url: 'https://api.ex/paging', method: 'POST', status: 200, body: '{"total":64537}' }
    ]
    await make(svc).dispatch(discReq('inbox', { events: withApi, projectId: 'choda-deck' }))
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8')
    const apiLine = JSON.parse(jsonl.trimEnd().split('\n').find((l) => l.includes('apicall')) as string)
    expect(apiLine).toMatchObject({ type: 'apicall', method: 'POST', status: 200, body: '{"total":64537}' })
    const draft = fs.readFileSync(path.join(dir, 'draft.md'), 'utf8')
    expect(draft).toContain('api POST https://api.ex/paging → 200')
    expect(draft).toContain('body 15b')
  })

  it('a response body over the inline cap is spilled to a file, referenced by bodyPath (TASK-1424 AC-1)', async () => {
    const svc = makeSvc()
    const bigBody = '{"total":64537,"items":[' + 'x'.repeat(33 * 1024) + ']}'
    const withBigBody = [
      { type: 'nav', ts: 1, url: 'https://shop.ex/products', title: 'Products' },
      { type: 'apicall', ts: 2, url: 'https://api.ex/paging', method: 'POST', status: 200, body: bigBody }
    ]
    await make(svc).dispatch(discReq('inbox', { events: withBigBody, projectId: 'choda-deck' }))
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8')
    const apiLine = JSON.parse(jsonl.trimEnd().split('\n').find((l) => l.includes('apicall')) as string)
    expect(apiLine.body).toBeUndefined()
    expect(apiLine.bodyPath).toBe('bodies/1-res.txt')
    const spilled = fs.readFileSync(path.join(dir, apiLine.bodyPath), 'utf8')
    expect(spilled).toBe(bigBody)
  })

  it('a response body at/under the inline cap stays inline, no bodyPath (TASK-1424 AC-1)', async () => {
    const svc = makeSvc()
    const smallBody = '{"total":1}'
    const withSmallBody = [
      { type: 'apicall', ts: 1, url: 'https://api.ex/cart', method: 'GET', status: 200, body: smallBody }
    ]
    await make(svc).dispatch(discReq('inbox', { events: withSmallBody, projectId: 'choda-deck' }))
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8')
    const apiLine = JSON.parse(jsonl.trimEnd().split('\n').find((l) => l.includes('apicall')) as string)
    expect(apiLine.body).toBe(smallBody)
    expect(apiLine.bodyPath).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'bodies'))).toBe(false)
  })

  it("a POST's request body is captured into reqBody and reaches the timeline (TASK-1424 AC-2)", async () => {
    const svc = makeSvc()
    const withReqBody = [
      {
        type: 'apicall',
        ts: 1,
        url: 'https://api.ex/crawler/paging',
        method: 'POST',
        status: 200,
        body: '{"total":64537}',
        reqBody: '{"page":1,"filters":{"status":"active"}}'
      }
    ]
    await make(svc).dispatch(discReq('inbox', { events: withReqBody, projectId: 'choda-deck' }))
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8')
    const apiLine = JSON.parse(jsonl.trimEnd().split('\n').find((l) => l.includes('apicall')) as string)
    const reqBody = '{"page":1,"filters":{"status":"active"}}'
    expect(apiLine.reqBody).toBe(reqBody)
    const draft = fs.readFileSync(path.join(dir, 'draft.md'), 'utf8')
    expect(draft).toContain(`req ${reqBody.length}b`)
  })

  it('persists a console event + reflects it in the draft (TASK-1461)', async () => {
    const svc = makeSvc()
    const withConsole = [
      { type: 'nav', ts: 1, url: 'https://shop.ex/products', title: 'Products' },
      { type: 'console', ts: 2, url: 'https://shop.ex/products', level: 'error', message: 'TypeError: x is undefined', stack: 'at f (app.js:1)' }
    ]
    await make(svc).dispatch(discReq('inbox', { events: withConsole, projectId: 'choda-deck' }))
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const jsonl = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8')
    const conLine = JSON.parse(jsonl.trimEnd().split('\n').find((l) => l.includes('console')) as string)
    expect(conLine).toMatchObject({ type: 'console', level: 'error', message: 'TypeError: x is undefined', stack: 'at f (app.js:1)' })
    const draft = fs.readFileSync(path.join(dir, 'draft.md'), 'utf8')
    expect(draft).toContain('console.error TypeError: x is undefined [stack]')
    expect(draft).toContain('1 console')
  })

  it('drops a malformed event but still saves the session (TASK-1420 AC-3)', async () => {
    const svc = makeSvc()
    const mixed = [
      { type: 'nav', ts: 1, url: 'https://shop.ex', title: 'Home' },
      { type: 'click', ts: 2 }, // malformed — no selector (the event[34] bug)
      { type: 'click', ts: 3, url: 'https://shop.ex', selector: '#buy', text: 'Buy' }
    ]
    const res = await make(svc).dispatch(discReq('inbox', { events: mixed, projectId: 'choda-deck' }))
    expect(res).toEqual({ id: 'INBOX-1', destination: 'inbox' })
    const capturesDir = path.join(ARTIFACTS, 'captures')
    const dir = path.join(capturesDir, fs.readdirSync(capturesDir).find((d) => d.startsWith('discovery-')) as string)
    const lines = fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8').trimEnd().split('\n')
    expect(lines).toHaveLength(2) // nav + the good click; the bad click dropped
    expect(lines.some((l) => l.includes('#buy'))).toBe(true)
  })

  it('a bundle whose every event is malformed → 400 (AC-4)', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(discReq('inbox', { events: [{ type: 'click', ts: 1 }, { type: 'apicall', ts: 2 }], projectId: 'choda-deck' }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
    expect(svc.createInbox).not.toHaveBeenCalled()
  })

  it('inbox row carries a summary + relative pointer, NOT raw HTML bodies (AC-3)', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(discReq('inbox', { events, snapshots, projectId: 'choda-deck' }))
    const content = (svc.createInbox as ReturnType<typeof vi.fn>).mock.calls[0][0].content as string
    expect(content).toContain('Discovery session')
    expect(content).toContain('timeline.jsonl')
    expect(content).toMatch(/captures\/discovery-[0-9a-f]+/)
    // the secret buried in the snapshot HTML must never reach the synced inbox row
    expect(content).not.toContain(SECRET)
    expect(content).not.toContain('<div')
  })

  it.each(['task', 'conversation', 'knowledge'] as const)(
    'destination %s → guarded 400 (inbox-only, AC-4)',
    async (dest) => {
      const svc = makeSvc()
      await expect(
        make(svc).dispatch(discReq(dest, { events, projectId: 'choda-deck' }))
      ).rejects.toBeInstanceOf(CaptureBadRequestError)
      expect(svc.createInbox).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['empty events', { events: [], projectId: 'choda-deck' }],
    ['missing projectId', { events }],
    ['event missing selector', { events: [{ type: 'click', ts: 1 }], projectId: 'choda-deck' }],
    ['bad event type', { events: [{ type: 'scroll', ts: 1 }], projectId: 'choda-deck' }]
  ])('rejects %s with 400', async (_label, payload) => {
    const svc = makeSvc()
    await expect(make(svc).dispatch(discReq('inbox', payload))).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
  })
})

// TASK-1425 — an unknown projectId must be a clean 404, not an FK SqliteError
// flattened to 500 by the route. Guarded in dispatch() so every kind is covered,
// including discovery-session (which never passes through parseTarget).
describe('CompanionCaptureDispatcher — unknown project guard', () => {
  const events = [{ type: 'nav', ts: 1, url: 'https://shop.ex/products', title: 'Products' }]
  const discReq = (projectId: string): CaptureRequest => ({
    kind: 'discovery-session',
    destination: 'inbox',
    sourceUrl: 'http://shop.ex/products',
    payload: { events, projectId }
  })

  it('text kind → CaptureNotFoundError, nothing written', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch({ ...base, destination: 'inbox', payload: { ...payload, projectId: 'nope' } })
    ).rejects.toBeInstanceOf(CaptureNotFoundError)
    expect(svc.createInbox).not.toHaveBeenCalled()
  })

  it('discovery-session kind → CaptureNotFoundError (parseTarget is bypassed here)', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch(discReq('nope'))
    ).rejects.toBeInstanceOf(CaptureNotFoundError)
    expect(svc.createInbox).not.toHaveBeenCalled()
  })

  it('missing projectId still 400, not 404 — the two error classes stay distinct', async () => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch({ ...base, destination: 'inbox', payload: { text: 'hi' } })
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  it('known projectId passes the guard', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({ ...base, destination: 'inbox', payload })
    expect(res).toEqual({ id: 'INBOX-1', destination: 'inbox' })
    expect(svc.getProject).toHaveBeenCalledWith('choda-deck')
  })
})

// TASK-1554 — design tokens → one .design.json artifact + one local entry holding the
// rendered design.md and a pointer to it.
describe('design capture (TASK-1554)', () => {
  const tokens = {
    elements: 42,
    palette: [{ hex: '#FF7759', alpha: 1, count: 38, usedOn: ['background'], merged: [] }],
    type: [{ tag: 'h1', family: 'Inter', size: 48, weight: '700', lineHeight: '52px', count: 3 }],
    spacing: { grid: 4, steps: [4, 8, 16] },
    radii: [4],
    shadows: [],
    borders: [],
    zIndex: [],
    breakpoints: []
  }
  const designReq = (over: Record<string, unknown> = {}): CaptureRequest => ({
    kind: 'design',
    destination: 'knowledge',
    sourceUrl: 'https://cohere.com/blog/embed-4',
    payload: { tokens, markdown: '# Design tokens\n\n## Limits\n\n- hover states', projectId: 'choda-deck', ...over }
  })

  it('writes the raw tokens to a .design.json artifact and creates a knowledge entry', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(designReq())
    expect(res).toEqual({ id: 'adr-x', destination: 'knowledge' })

    const written = fs.readdirSync(path.join(ARTIFACTS, 'captures'))
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/\.design\.json$/)
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(ARTIFACTS, 'captures', written[0]), 'utf8')
    )
    expect(onDisk.palette[0].hex).toBe('#FF7759')
  })

  it('references the artifact by path instead of inlining the token JSON (AC-7)', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(designReq())
    const body = (svc.createKnowledge as unknown as { mock: { calls: [{ body: string }][] } })
      .mock.calls[0][0].body
    expect(body).toContain('.design.json')
    expect(body).toContain('# Design tokens')
    // The discriminator: the rendered markdown is in the body, the raw token structure
    // is NOT — otherwise "referenced by path" would be satisfied by a body that also
    // carries the whole payload inline.
    expect(body).not.toContain('"usedOn"')
    expect(body).not.toContain('"merged"')
  })

  it('carries the source url into the entry body', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(designReq())
    const body = (svc.createKnowledge as unknown as { mock: { calls: [{ body: string }][] } })
      .mock.calls[0][0].body
    expect(body).toContain('Source: https://cohere.com/blog/embed-4')
  })

  it.each(['inbox', 'task'] as const)('refuses to target %s — local-only (ADR-036)', async (destination) => {
    const svc = makeSvc()
    await expect(
      make(svc).dispatch({ ...designReq(), destination })
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
    expect(svc.createKnowledge).not.toHaveBeenCalled()
  })

  it('allows conversation as well as knowledge', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch({ ...designReq(), destination: 'conversation' })
    expect(res.destination).toBe('conversation')
  })

  it('rejects a payload with no markdown', async () => {
    await expect(make(makeSvc()).dispatch(designReq({ markdown: '' }))).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
  })

  it('rejects a payload with no tokens object', async () => {
    await expect(make(makeSvc()).dispatch(designReq({ tokens: undefined }))).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
  })

  it('404s on an unknown projectId rather than a raw FK error', async () => {
    await expect(
      make(makeSvc()).dispatch(designReq({ projectId: 'nope' }))
    ).rejects.toBeInstanceOf(CaptureNotFoundError)
  })
})

// TASK-1555 — a picked element → one local entry with selector/styles/HTML/note, plus a
// cropped screenshot artifact when one was captured.
describe('element capture (TASK-1555)', () => {
  const pick = {
    selector: '[data-testid="submit-order"]',
    label: 'button.btn--primary',
    rect: { x: 10, y: 20, width: 84, height: 28 },
    styles: { display: 'inline-flex', padding: '6px 10px' },
    parentStyles: { display: 'flex', gap: '32px' },
    ancestors: ['div.actions'],
    outerHTML: '<button data-testid="submit-order">Submit order</button>',
    sourceUrl: 'https://app.example.com/orders/new'
  }
  const elReq = (over: Record<string, unknown> = {}): CaptureRequest => ({
    kind: 'element',
    destination: 'conversation',
    sourceUrl: 'https://app.example.com/orders/new',
    payload: {
      pick,
      markdown: '**Selector:** `[data-testid="submit-order"]`\n\ntext is clipped',
      projectId: 'choda-deck',
      ...over
    }
  })

  it('creates a local entry carrying the selector and the note', async () => {
    const svc = makeSvc()
    const res = await make(svc).dispatch(elReq())
    expect(res.destination).toBe('conversation')
    const content = (svc.openConversation as unknown as { mock: { calls: [{ initialMessage: { content: string } }][] } })
      .mock.calls[0][0].initialMessage.content
    expect(content).toContain('[data-testid="submit-order"]')
    expect(content).toContain('text is clipped')
  })

  it('writes the cropped screenshot as an artifact and references it', async () => {
    const svc = makeSvc()
    await make(svc).dispatch(elReq({ dataUrl: PNG_DATA_URL }))
    const written = fs.readdirSync(path.join(ARTIFACTS, 'captures'))
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/\.png$/)
    const content = (svc.openConversation as unknown as { mock: { calls: [{ initialMessage: { content: string } }][] } })
      .mock.calls[0][0].initialMessage.content
    expect(content).toContain(written[0])
  })

  it('succeeds with NO screenshot — the crop is corroboration, not the payload', async () => {
    // A pick whose element scrolled out of the viewport has no pixels; the selector and
    // styles are still the load-bearing half and must not be lost with it.
    const svc = makeSvc()
    await expect(make(svc).dispatch(elReq())).resolves.toBeTruthy()
    expect(fs.existsSync(path.join(ARTIFACTS, 'captures'))).toBe(false)
  })

  it.each(['inbox', 'task'] as const)('refuses to target %s — local-only (ADR-036)', async (destination) => {
    const svc = makeSvc()
    await expect(make(svc).dispatch({ ...elReq(), destination })).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
    expect(svc.createInbox).not.toHaveBeenCalled()
  })

  it('rejects a pick with no selector — the whole point of the capture', async () => {
    await expect(
      make(makeSvc()).dispatch(elReq({ pick: { ...pick, selector: '' } }))
    ).rejects.toBeInstanceOf(CaptureBadRequestError)
  })

  it('rejects a payload with no pick object', async () => {
    await expect(make(makeSvc()).dispatch(elReq({ pick: undefined }))).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
  })

  it('rejects a payload with no markdown', async () => {
    await expect(make(makeSvc()).dispatch(elReq({ markdown: '' }))).rejects.toBeInstanceOf(
      CaptureBadRequestError
    )
  })

  it('404s on an unknown projectId', async () => {
    await expect(
      make(makeSvc()).dispatch(elReq({ projectId: 'nope' }))
    ).rejects.toBeInstanceOf(CaptureNotFoundError)
  })
})

// TASK-1567 — entry bodies must carry an artifacts-RELATIVE path, never the
// absolute one. An absolute `C:\...\captures\x.png` is unresolvable from the
// companion's http origin and non-portable across machines; `GET /artifacts/<rel>`
// (TASK-1566) is what resolves these.
describe('artifact paths in entry bodies are artifacts-relative', () => {
  // The knowledge destination is the one that renders markdown, so assert there.
  function bodyOf(svc: BackendTaskService): string {
    const call = (svc.createKnowledge as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]
    return (call[0] as { body: string }).body
  }

  function expectRelative(body: string, pattern: RegExp): void {
    expect(body).toMatch(pattern)
    // The discriminating half: a regression re-embedding the absolute path still
    // matches a loose `captures/...` check, because the absolute path CONTAINS
    // that substring. Assert the absolute prefix is absent explicitly.
    //
    // Scoped to the markdown LINK TARGET — a bare drive-letter regex would also
    // match the `http://` in the "Source:" line every body carries.
    expect(body).not.toMatch(/\]\(\s*[A-Za-z]:[\\/]/)
    expect(body).not.toContain(ARTIFACTS)
  }

  it('image → ![capture](captures/<hex>.png)', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'image',
      sourceUrl: 'http://ex.com/p',
      destination: 'knowledge',
      payload: { dataUrl: PNG_DATA_URL, projectId: 'choda-deck' }
    } as unknown as CaptureRequest)
    expectRelative(bodyOf(svc), /!\[capture\]\(captures\/[0-9a-f]{16}\.png\)/)
  })

  it('element → ![element](captures/<hex>.png)', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'element',
      sourceUrl: 'http://ex.com/p',
      destination: 'knowledge',
      payload: {
        projectId: 'choda-deck',
        markdown: '# picked',
        pick: { selector: '#main > .btn' },
        dataUrl: PNG_DATA_URL
      }
    } as unknown as CaptureRequest)
    expectRelative(bodyOf(svc), /!\[element\]\(captures\/[0-9a-f]{16}\.png\)/)
  })

  it('design → tokens link is captures/<hex>.design.json', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'design',
      sourceUrl: 'http://ex.com/p',
      destination: 'knowledge',
      payload: { projectId: 'choda-deck', markdown: '# tokens', tokens: { color: { fg: '#000' } } }
    } as unknown as CaptureRequest)
    expectRelative(bodyOf(svc), /\]\(captures\/[0-9a-f]{16}\.design\.json\)/)
  })

  it('network-bundle → HAR link is captures/<hex>.har', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'network-bundle',
      sourceUrl: 'http://ex.com/p',
      destination: 'knowledge',
      payload: {
        projectId: 'choda-deck',
        entries: [{ method: 'GET', url: 'http://api/x', status: 200 }]
      }
    } as unknown as CaptureRequest)
    expectRelative(bodyOf(svc), /\]\(captures\/[0-9a-f]{16}\.har\)/)
  })

  it('the file still lands on disk under <artifactsDir>/captures/', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'image',
      sourceUrl: 'http://ex.com/p',
      destination: 'knowledge',
      payload: { dataUrl: PNG_DATA_URL, projectId: 'choda-deck' }
    } as unknown as CaptureRequest)
    const rel = /!\[capture\]\((captures\/[0-9a-f]{16}\.png)\)/.exec(bodyOf(svc))?.[1]
    expect(rel).toBeTruthy()
    // relPath resolves against the artifacts root — the contract TASK-1566's
    // route depends on.
    expect(fs.existsSync(path.join(ARTIFACTS, rel as string))).toBe(true)
  })

  it('discovery-session pointer is unchanged (already relative)', async () => {
    const svc = makeSvc()
    await make(svc).dispatch({
      kind: 'discovery-session',
      sourceUrl: 'http://ex.com/p',
      destination: 'inbox',
      payload: {
        projectId: 'choda-deck',
        events: [{ type: 'nav', ts: 1, url: 'http://ex.com/p' }]
      }
    } as unknown as CaptureRequest)
    const content = (svc.createInbox as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as {
      content: string
    }
    expect(content.content).toMatch(/captures\/discovery-[0-9a-f]{16}\/timeline\.jsonl/)
    // The pointer is inside backticks here, not a markdown link.
    expect(content.content).not.toMatch(/`\s*[A-Za-z]:[\\/]/)
    expect(content.content).not.toContain(ARTIFACTS)
  })
})
