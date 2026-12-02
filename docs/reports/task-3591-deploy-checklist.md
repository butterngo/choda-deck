---
goal: "TASK-3591"
items: [{"key":"manual:1","phase":"deploy","kind":"manual","title":"release through the normal companion draft → flip flow (decision `publish-as-a-draft-then-flip-it-only-after-github-confirms-the-release`)","why":"From the goal's ## Deploy","workspaceId":null},{"key":"manual:2","phase":"after","kind":"manual","title":"rebuild choda-deck `dist/companion-server.cjs` and restart the `ChodaCompanionServer` scheduled task, so the extension's adapter on 7338 matches","why":"From the goal's ## Deploy","workspaceId":null},{"key":"manual:3","phase":"after","kind":"manual","title":"uninstall check: the installed app's `resources/adapter/` has no `models/` folder","why":"From the goal's ## Deploy","workspaceId":null}]
---

# Deploy checklist — TASK-3591

## Deploy

| Item | Why | File / copy |
|---|---|---|
| release through the normal companion draft → flip flow (decision `publish-as-a-draft-then-flip-it-only-after-github-confirms-the-release`) | From the goal's ## Deploy | — |

## After deploy

| Item | Why | File / copy |
|---|---|---|
| rebuild choda-deck `dist/companion-server.cjs` and restart the `ChodaCompanionServer` scheduled task, so the extension's adapter on 7338 matches | From the goal's ## Deploy | — |
| uninstall check: the installed app's `resources/adapter/` has no `models/` folder | From the goal's ## Deploy | — |
