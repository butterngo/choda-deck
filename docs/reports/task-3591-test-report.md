---
goal: "TASK-3591"
generatedAt: "2026-12-02T09:08:21.366Z"
suite: {"passed":702,"skipped":0,"failed":0}
testsAdded: 103
unreadableCommits: ["74d6266","537176f","47258ab"]
ac: {"covered":66,"weak":0,"open":3,"human":2,"total":71}
smoke: {"env":"local","base":"adapter built from the choda-deck run worktree (dist/companion-server.cjs, port 7399, scratch copy of the DB); installer from the companion run worktree","build":"47258ab","ranAt":"2026-12-02T09:12:00Z","checks":[{"name":"landing","call":"launch the installed app","expect":"Today renders with today's report, no error banner","got":"not run: needs the installed build (Butter, TASK-3595 AC-4)","ok":false},{"name":"decide","call":"open Decide","expect":"pending items listed; badge equals the list length","got":"not run: needs the installed build (covered by rail-manifest.test.tsx)","ok":false},{"name":"runs","call":"open Runs, click a task id","expect":"DetailPanel opens with the task title; list stays","got":"not run: needs the installed build (covered by detail-panel.test.tsx)","ok":false},{"name":"capture","call":"Chrome extension -> capture a page to inbox","expect":"201; item zz_test_TASK-3591_1 appears in Decide","got":"not run: needs the extension against the :7338 adapter, which only updates after merge + rebuild","ok":false},{"name":"meetings","call":"record 10 s, finalize","expect":"meeting row appears with audio","got":"not run: needs the installed build and a microphone","ok":false},{"name":"removed","call":"open #/knowledge","expect":"lands on Today","got":"not run in the app; adapter GET /knowledge -> 404; router.test.tsx covers the redirect","ok":false},{"name":"manifest","call":"GET /healthz on the run's adapter","expect":"routes lists only kept modules' ids","got":"200; 45 route ids across status,today,decide,runs,capture,meetings,secrets,improve; 0 ids of removed modules","ok":true},{"name":"size","call":"installer file size","expect":"<= 120 MB","got":"103,301,684 bytes (release/choda-companion-setup-0.22.19.exe)","ok":true}],"data":[]}
regression: [{"task":"TASK-1157","title":"Choda Companion v1 — glass cockpit over laptop (Sync Observatory first)"}]
suites: [{"workspaceId":"choda-deck-companion","passed":702,"skipped":0,"failed":0},{"workspaceId":"main","passed":2607,"skipped":59,"failed":0}]
---

# Test report — TASK-3591

Generated 2026-12-02T09:08:21.366Z.

## Unit and integration suite

702 passed, 0 skipped, 0 failed (newest item session with a suite line).

| Workspace | Passed | Skipped | Failed |
|---|---|---|---|
| choda-deck-companion | 702 | 0 | 0 |
| main | 2607 | 59 | 0 |

## Tests added by this run

103 test case(s) added across the run's commits.

Commits not readable here: 74d6266, 537176f, 47258ab.

## Acceptance criteria

66/71 covered · 0 weak · 3 open · 2 waiting on a person.

## Smoke

2/8 passed on local (adapter built from the choda-deck run worktree (dist/companion-server.cjs, port 7399, scratch copy of the DB); installer from the companion run worktree, build 47258ab, ran 2026-12-02T09:12:00Z).

| Check | Call | Expect | Got | Result |
|---|---|---|---|---|
| landing | launch the installed app | Today renders with today's report, no error banner | not run: needs the installed build (Butter, TASK-3595 AC-4) | FAIL |
| decide | open Decide | pending items listed; badge equals the list length | not run: needs the installed build (covered by rail-manifest.test.tsx) | FAIL |
| runs | open Runs, click a task id | DetailPanel opens with the task title; list stays | not run: needs the installed build (covered by detail-panel.test.tsx) | FAIL |
| capture | Chrome extension -> capture a page to inbox | 201; item zz_test_TASK-3591_1 appears in Decide | not run: needs the extension against the :7338 adapter, which only updates after merge + rebuild | FAIL |
| meetings | record 10 s, finalize | meeting row appears with audio | not run: needs the installed build and a microphone | FAIL |
| removed | open #/knowledge | lands on Today | not run in the app; adapter GET /knowledge -> 404; router.test.tsx covers the redirect | FAIL |
| manifest | GET /healthz on the run's adapter | routes lists only kept modules' ids | 200; 45 route ids across status,today,decide,runs,capture,meetings,secrets,improve; 0 ids of removed modules | pass |
| size | installer file size | <= 120 MB | 103,301,684 bytes (release/choda-companion-setup-0.22.19.exe) | pass |

## Regression scope

- TASK-1157 — Choda Companion v1 — glass cockpit over laptop (Sync Observatory first)

## Items

| Task | AC covered | Tests added | Suite line |
|---|---|---|---|
| TASK-3201 /healthz reports the adapter's routes, bundle path and pid so the client stops inferring adapter age from 404 bodies | 6/6 | 2 | full suite: 2607 passed, 59 skipped, 0 failed |
| TASK-3207 vendor-adapter.mjs refuses a stale or dirty adapter bundle and writes PROVENANCE.json beside the vendored copy | 6/6 | 4 | full suite: 702 passed, 0 skipped, 0 failed |
| TASK-3592 ADR-037: record the companion slim-down, commit the system design, cancel tasks for removed screens | 3/4 | 0 | — |
| TASK-3593 Companion web: remove cut screens, give Meetings its own route, move Improve and Secrets to settings, open task and conversation in a DetailPanel | 7/9 | 28 | full suite: 668 passed, 0 skipped, 0 failed |
| TASK-3594 Companion adapter: remove knowledge, docker, workspace, assistant, activity and sync-screen modules and their routes | 8/8 | 24 | full suite: 2586 passed, 59 skipped, 0 failed |
| TASK-3595 Companion packaging: stop vendoring the embedding stack, assistant bundle and node-pty; installer at most 120 MB | 6/7 | 0 | full suite: 673 passed, 0 skipped, 0 failed |
| TASK-3596 Companion adapter: replace the http-server handler chain with a router over a module registry | 10/10 | 19 | full suite: 2605 passed, 59 skipped, 0 failed |
| TASK-3597 Companion web: one folder per feature and api.ts split by feature, with no visible change | 6/6 | 6 | full suite: 679 passed, 0 skipped, 0 failed |
| TASK-3598 Companion web: new rail with a Settings group, Decide and Runs badges, and a banner naming routes the adapter is missing | 7/8 | 12 | full suite: 691 passed, 0 skipped, 0 failed |
| TASK-3599 Improve loop: measure Today, Decide and Runs, cap criteria at 3 per page, and prompt a run when the app version changed | 7/7 | 8 | full suite: 3311 passed, 59 skipped, 0 failed |
