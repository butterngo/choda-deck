# Companion slim-down: five daily screens, one module per feature — run summary

Goal TASK-3591, run branch `autopilot/TASK-3591-2026-12-02` in both repos.
PRs: butterngo/choda-deck#391 (adapter) and butterngo/choda-deck-companion#223 (web, Electron, packaging). Merge them together.

## What was finished

- **The decision is written down** (TASK-3592; choda-deck ff72913, companion 537176f): ADR-037 records that the companion keeps Today, Decide, Runs, Capture and Meetings, with Secrets and Improve under Settings. The system design lives in the companion at `docs/design/system-design.md`. Three tasks about removed screens were cancelled (TASK-3210, TASK-1888, TASK-1604).
- **The app shows only the screens in use** (TASK-3593, 61a98b3): fourteen screens were removed (Knowledge, Graph, Search, Vault, Docker, Workspace and its docs/setup, Projects, Assistant, Activity, Sync, Conversations, Task detail). Meetings has its own screen, Improve and Secrets moved to Settings, and a task or conversation opens in a side panel instead of a separate page. The web API file went from 2,970 to 1,441 lines.
- **The adapter carries only what those screens call** (TASK-3594, 30626a7): the matching adapter modules, the assistant child and its build step were removed. Adapter source went from 15,575 to 9,604 lines (counted with `find … | wc -l`), and the bundle from about 10.4 MB to 684 KB. Two routes stay on Butter's decision because Runs and Meetings use them: reading a workspace document, and listing models.
- **The adapter has a structure** (TASK-3596, a40e708): a 124-line `server.ts` routes requests to eight modules through a registry (45 route ids). The router alone checks loopback, the write token and body size; a test fails if one module imports another.
- **An older adapter is named, not guessed** (TASK-3201; choda-deck 2de4c67, companion 74d6266): `GET /healthz` lists the route ids, the bundle path and the process id. The web reads that list and says exactly which route is missing.
- **The installer is half the size** (TASK-3595, d6b99f5): the embedding model, its runtime, the assistant bundle and node-pty are no longer packaged. The installer went from 211 MB (0.22.9) to 103,301,684 bytes.
- **The web is organised by feature** (TASK-3597, f39b991): seven feature folders plus `shared/`; a test fails if one feature imports another.
- **Navigation matches the mockup** (TASK-3598, a5b937f): Today, Decide, Runs, Capture, Meetings, then Settings with Secrets and Improve. Decide shows how many items wait, Runs how many runs halted. When the adapter lacks a route a screen needs, a banner names it and that screen says what is missing.
- **The improve loop measures screens that exist** (TASK-3599; choda-deck 47258ab, companion df5a6b3): it now measures Today, Decide and Runs with one flow (approve an item in Decide), allows at most 3 criteria per page, and the Improve screen says "UI changed since last run" when the installed app is newer than the last scored run. A measure run on the new build passed: 698/698 tests, load times Today 1,788 ms, Decide 476 ms, Runs 2,516 ms.
- **A stale adapter can no longer ship** (TASK-3207, d07b863): packaging refuses an adapter with uncommitted source or a build older than its source, and writes `PROVENANCE.json` (commit, branch, build time, hash) into the installer. The packaged build carries commit 47258ab.

## Not finished

- **TASK-3595 AC-4 (Butter):** install `release/choda-companion-setup-0.22.19.exe` from the companion run worktree, open it, and check that Today, Decide and Runs show data with no error banner.
- **TASK-3598 AC-5 (Butter):** look at the rail, side panel and status bar at 1280 px and 390 px wide.
- **Smoke checks 1–6 (Butter):** they need the installed build, the Chrome extension and a microphone. Only the route list and the installer size were checked by the run.
- **TASK-3593 AC-5 and AC-6 stay open by decision:** Decide has no conversation entry point, and the two kept routes still appear in the web's API file.
- **TASK-3592 AC-0:** ticks once the companion PR is merged.
- **After merge:** register ADR-037 in the knowledge index (`knowledge_register_existing`) and re-pin its ref from `http-server.ts` to `server.ts`; rebuild choda-deck (`pnpm run build:mcp`) and restart the `ChodaCompanionServer` scheduled task so the Chrome extension's adapter on port 7338 is current.

## How to use it

- **Seven screens:** open the companion; the rail lists Today, Decide, Runs, Capture, Meetings, and Settings → Secrets, Improve (Shell.test.tsx, router.test.tsx). An old link such as `#/knowledge` lands on Today (router.test.tsx). (not tried in the installed app)
- **Task and conversation detail:** click a task id on a Runs card; the task opens on the right and the list stays (detail-panel.test.tsx). Close it with the panel's close button. (not tried in the installed app)
- **Meetings:** open Meetings from the rail; recording, the list and saving a note are the same as before, now on their own screen (meetings-view.test.tsx). (not tried in the installed app)
- **Adapter version check:** `GET /healthz` on the adapter returns `routes`, `bundle` and `pid` (smoke check 7 on the run's build: 45 ids, none from removed modules). If the installed app is newer than the adapter, a banner names the missing route (rail-manifest.test.tsx).
- **Improve:** Settings → Improve, pick the workspace; press Run now after a release when the screen says "UI changed since last run" (improve-tab.test.tsx). `choda-deck improve measure choda-deck-companion` measures Today, Decide and Runs (run on a scratch copy of the data).
- **Packaging:** `pnpm run dist` in the companion refuses a dirty or stale choda-deck build and names the fix (`commit or stash`, `pnpm run build:companion`); the installed adapter folder holds `PROVENANCE.json` (vendor-adapter.test.mjs, and the real dist run).
