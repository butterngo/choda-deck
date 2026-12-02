// TASK-3596 — meeting recording: chunked upload, finalize, transcribe, note draft,
// save to vault/repo, rename, delete; plus the model picker the note draft uses.
// Every /meetings route is token-gated inside handleMeetingsRoute (a recording of
// a client conversation), which still dispatches the sub-path itself.

import type { CompanionModule, HttpMethod, RouteContext, RouteDef } from '../../shared/types'
import { claimed } from '../../shared/route-match'
import { MAX_WRITE_BYTES } from '../../shared/atomic-file'
import { CHUNK_MAX_BYTES, RENAME_MAX_BYTES, handleMeetingsRoute } from './meetings'
import { handleClaudeConfigRoute } from './claude-config'

const SMALL_BODY = 64 * 1024

const meetings = (ctx: RouteContext): Promise<void> => {
  const s = ctx.deps.services
  return claimed(
    ctx,
    handleMeetingsRoute(ctx.req, ctx.res, {
      artifactsDir: s.artifactsDir,
      bridgeToken: s.bridgeToken,
      speechCredentialsFile: s.speechCredentialsFile,
      dataDir: s.dataDir,
      fetchImpl: s.fetchImpl as typeof fetch | undefined,
      vaultDir: s.vaultDir,
      findWorkspace: async (id) => (await ctx.deps.workspaces()).find((w) => w.id === id) ?? null
    })
  )
}

function route(name: string, method: HttpMethod, pattern: string, maxBody?: number): RouteDef {
  const access = method === 'GET' ? 'read' : 'write'
  return { id: `meetings.${name}`, method, pattern, access, maxBody, handler: meetings }
}

export const meetingsModule: CompanionModule = {
  id: 'meetings',
  routes: [
    route('list', 'GET', '/meetings'),
    route('chunk', 'POST', '/meetings/:id/chunk', CHUNK_MAX_BYTES),
    route('finalize', 'POST', '/meetings/:id/finalize', SMALL_BODY),
    route('transcribe', 'POST', '/meetings/:id/transcribe'),
    route('noteDraft', 'POST', '/meetings/:id/note/draft', SMALL_BODY),
    route('files', 'PUT', '/meetings/:id/files', MAX_WRITE_BYTES),
    route('removeAudio', 'DELETE', '/meetings/:id/audio'),
    route('rename', 'PATCH', '/meetings/:id', RENAME_MAX_BYTES),
    route('remove', 'DELETE', '/meetings/:id'),
    {
      // TASK-1856 — the model picker behind AC review and the note draft.
      id: 'meetings.models',
      method: 'GET',
      pattern: '/claude-config/models',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleClaudeConfigRoute(ctx.req, ctx.res, {
            bridgeToken: ctx.deps.services.bridgeToken,
            dataDir: ctx.deps.services.dataDir,
            fetchImpl: ctx.deps.services.fetchImpl
          })
        )
    }
  ]
}
