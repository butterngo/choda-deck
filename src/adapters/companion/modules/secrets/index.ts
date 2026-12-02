// TASK-3596 — copy a deploy-checklist secret to the clipboard without the page
// ever holding it (TASK-2607). No log sink: nothing about the request is written.

import type { CompanionModule } from '../../shared/types'
import { claimed } from '../../shared/route-match'
import { handleSecretsCopyRoute } from './secrets-copy'

export const secretsModule: CompanionModule = {
  id: 'secrets',
  routes: [
    {
      id: 'secrets.copy',
      method: 'POST',
      pattern: '/secrets/copy',
      access: 'write',
      maxBody: 16 * 1024,
      handler: async (ctx) =>
        claimed(
          ctx,
          handleSecretsCopyRoute(ctx.req, ctx.res, {
            svc: ctx.svc,
            bridgeToken: ctx.deps.services.bridgeToken
          })
        )
    }
  ]
}
