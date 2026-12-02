// TASK-3596 — capture from the extension and the app into inbox/conversation, and
// the read-back of what a capture (or a meeting recording) wrote to artifacts.

import type { CompanionModule } from '../../shared/types'
import { claimed } from '../../shared/route-match'
import { CAPTURE_MAX_IMAGE_BYTES } from '../../shared/capture/capture-contract'
import { handleCapture } from './capture-route'
import { handleArtifactsRoute } from './artifacts'

export const captureModule: CompanionModule = {
  id: 'capture',
  routes: [
    {
      id: 'capture.submit',
      method: 'POST',
      pattern: '/capture',
      access: 'write',
      maxBody: CAPTURE_MAX_IMAGE_BYTES,
      handler: handleCapture
    },
    {
      // TASK-1566 — artifact bytes. Matched on the RAW url: `new URL()` would
      // collapse a traversal attempt. Token-gated inside: these files carry
      // cookies, auth headers and screenshots.
      id: 'capture.artifact',
      method: 'GET',
      pattern: '/artifacts/:path*',
      access: 'read',
      handler: async (ctx) =>
        claimed(
          ctx,
          handleArtifactsRoute(ctx.req, ctx.res, {
            artifactsDir: ctx.deps.services.artifactsDir,
            bridgeToken: ctx.deps.services.bridgeToken
          })
        )
    }
  ]
}
