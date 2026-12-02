// TASK-3596 — "Needs your decision": pending automated inbox items, conversation
// threads awaiting Butter, and the task/conversation detail side panel (with the
// task page's translate button) that opens from it.

import type { CompanionModule, RouteContext } from '../../shared/types'
import { claimed } from '../../shared/route-match'
import { handleInboxDecideRoute } from './inbox-decide'
import { handleConversationDetailRoute } from './conversation-detail'
import { handleConversationDecideRoute } from './conversation-decide'
import { handleConversationSignoffRoute } from './conversation-signoff'
import { handleTaskDetailRoute } from './task-detail'
import { handleTaskTranslateRoute } from './task-translate'

const SMALL_BODY = 64 * 1024

// TASK-2380 — pending automated inbox items + convert/archive.
const inbox = (ctx: RouteContext): Promise<void> =>
  claimed(
    ctx,
    handleInboxDecideRoute(ctx.req, ctx.res, {
      svc: ctx.svc,
      bridgeToken: ctx.deps.services.bridgeToken
    })
  )

const threadOpts = (ctx: RouteContext): { bridgeToken: string; svc: RouteContext['svc'] } => ({
  bridgeToken: ctx.deps.services.bridgeToken,
  svc: ctx.svc
})

export const decideModule: CompanionModule = {
  id: 'decide',
  routes: [
    {
      id: 'decide.pending',
      method: 'GET',
      pattern: '/inbox/pending',
      access: 'read',
      handler: inbox
    },
    {
      id: 'decide.convert',
      method: 'POST',
      pattern: '/inbox/:id/convert',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: inbox
    },
    {
      id: 'decide.archive',
      method: 'POST',
      pattern: '/inbox/:id/archive',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: inbox
    },
    {
      // TASK-1568 — one thread with its turns.
      id: 'decide.conversation',
      method: 'GET',
      pattern: '/conversations/:id',
      access: 'read',
      handler: async (ctx) => claimed(ctx, handleConversationDetailRoute(ctx.req, ctx.res, ctx.svc))
    },
    {
      // TASK-2541 — close a thread from the companion.
      id: 'decide.conversationDecide',
      method: 'POST',
      pattern: '/conversations/:id/decide',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: async (ctx) =>
        claimed(ctx, handleConversationDecideRoute(ctx.req, ctx.res, threadOpts(ctx)))
    },
    {
      // TASK-2549 — sign off as one named participant, so a thread can close.
      id: 'decide.conversationSignoff',
      method: 'POST',
      pattern: '/conversations/:id/signoff',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: async (ctx) =>
        claimed(ctx, handleConversationSignoffRoute(ctx.req, ctx.res, threadOpts(ctx)))
    },
    {
      // Task detail for the side panel; token-gated inside (TASK-1748 AC-9).
      id: 'decide.task',
      method: 'GET',
      pattern: '/tasks/:id',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleTaskDetailRoute(ctx.req, ctx.res, ctx.svc, ctx.deps.services.bridgeToken)
        )
    },
    {
      // TASK-2536 — the task page's translate button; one task, one explicit click.
      id: 'decide.taskTranslate',
      method: 'POST',
      pattern: '/tasks/translate',
      access: 'write',
      maxBody: SMALL_BODY,
      handler: async (ctx) =>
        claimed(
          ctx,
          handleTaskTranslateRoute(ctx.req, ctx.res, {
            bridgeToken: ctx.deps.services.bridgeToken,
            svc: ctx.svc,
            dataDir: ctx.deps.services.dataDir,
            fetchImpl: ctx.deps.services.fetchImpl as typeof fetch | undefined
          })
        )
    }
  ]
}
