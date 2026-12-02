// TASK-3596 — the companion's feature modules, in match order. The ONLY file that
// imports from modules/ (registry-imports.test.ts enforces it); adding a feature is
// one folder under modules/ plus one line here.

import type { CompanionModule, RouteDef } from './shared/types'
import { statusModule } from './modules/status'
import { todayModule } from './modules/today'
import { decideModule } from './modules/decide'
import { runsModule } from './modules/runs'
import { captureModule } from './modules/capture'
import { meetingsModule } from './modules/meetings'
import { secretsModule } from './modules/secrets'
import { improveModule } from './modules/improve'

export const COMPANION_MODULES: readonly CompanionModule[] = [
  statusModule,
  todayModule,
  decideModule,
  runsModule,
  captureModule,
  meetingsModule,
  secretsModule,
  improveModule
]

export function routesOf(modules: readonly CompanionModule[]): RouteDef[] {
  return modules.flatMap((m) => m.routes)
}
