---
type: decision
title: "ADR-037: Companion slim-down — five daily screens plus two settings screens, one adapter module per feature"
projectId: choda-deck
scope: project
refs:
  - path: src/adapters/companion/http-server.ts
    commitSha: 31792ad67fe6387b46f188a3e11f8098482b628d
createdAt: 2026-12-02
lastVerifiedAt: 2026-12-02
---

# ADR-037: Companion slim-down — five daily screens plus two settings screens, one adapter module per feature

> AI-Context: the companion is Butter's desktop cockpit (Electron shell + React web app in
> choda-deck-companion, served by the companion adapter in `src/adapters/companion/`). This ADR
> narrows what it is for and fixes how it is structured. The full design is
> `choda-deck-companion/docs/design/system-design.md`.

## Status

Accepted, 2026-12-02 (Butter). Narrows the three-pillar scope of
[[feature-companion-cockpit]] (sync observatory, workflow cockpit, knowledgebase).
Implemented by goal TASK-3591.

## Context

The companion grew from three pillars (June 2026) into 26 web views and a 15.6k-line adapter
whose `http-server.ts` tries about 40 handlers in a row, with no architecture document. Two
shipped bugs came from a vendored adapter that did not match the app (a route invisible to the
shipped app; an old adapter wiping knowledge vectors on boot, INBOX-2665). The installer is
211 MB, 109 MB of it an embedding model that only knowledge search used.

Asked on 2026-12-02 which screens he uses, Butter named five: Today, Runs, Need your decision,
Capture, and meeting recording. He has not found value in the knowledge screens.

## Decision

1. **Keep seven screens.** Five primary: **Today, Decide, Runs, Capture, Meetings**. Two in a
   Settings group: **Secrets, Improve**. Task and conversation detail open in a side panel from
   any screen instead of having routes of their own.
2. **Remove** Knowledge, Graph, Search, Vault, Docker, Workspace (docs tree, setup, symbols,
   terminal), Assistant, Activity and the Sync screen. The sync status stays as a dot in the
   status bar (`GET /sync/health`). The knowledge layer itself (MCP tools, `docs/knowledge/`)
   is not affected.
3. **One adapter module per feature.** `src/adapters/companion/modules/<feature>/` declares its
   routes (`RouteDef { id, method, pattern, access, maxBody?, handler }`); a registry is the only
   importer of modules; a small router enforces loopback, the bridge token on write routes and
   body caps. Modules never import each other.
4. **The adapter publishes its routes.** `GET /healthz` returns the registry's route ids; the
   web app compares them with what each feature needs and names what is missing, instead of
   guessing from 404 bodies.
5. **Packaging drops what removed screens needed**: the embedding model and its runtime,
   the assistant bundle and node-pty. `better-sqlite3` and `sqlite-vec` stay.
6. **Improve runs on Butter's Run now**, measures Today, Decide and Runs, and prompts when the
   installed app is newer than the last scored run. No scheduled task.

## Consequences

- Tasks whose subject is removed are cancelled: TASK-3210 (workspace docs tree), TASK-1888
  (node-pty packaging), TASK-1604 (knowledge search route test).
- The Chrome extension keeps using the Task Scheduler adapter on port 7338; it is unchanged.
- A new screen now means a new module plus one registry line, and a version mismatch between
  app and adapter shows by name.

## Related

- System design: `choda-deck-companion/docs/design/system-design.md`
- Proposal and navigation mockup: https://claude.ai/artifact/4HGRdY7Ww8iXrihnxWgbPB
- [[feature-companion-cockpit]], [[ADR-036-companion-capture-bridge]] (unchanged)
- Goal TASK-3591
