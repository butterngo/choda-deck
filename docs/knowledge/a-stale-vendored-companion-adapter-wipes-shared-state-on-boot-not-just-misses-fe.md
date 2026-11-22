---
type: gotcha
title: A stale vendored Companion adapter wipes shared state on boot, not just misses features
projectId: choda-deck
scope: project
refs:
  - path: src/core/domain/embedding/embedding-store.ts
    commitSha: 5eb9f191f52a7b2e291b0a1e022a6de9c7476ca1
  - path: src/core/domain/embedding/local-embedding-provider.ts
    commitSha: 5eb9f191f52a7b2e291b0a1e022a6de9c7476ca1
createdAt: 2026-11-14
lastVerifiedAt: 2026-11-16
affectedFeatureId: feature-embedding-search
---

**Trigger:** a change to anything an adapter reads at boot to decide whether to reset state — the embedding provider id, the `knowledge_vec` / `knowledge_chunk_map` schema, any boot-time migration — is merged and the MCP server rebuilt, while the installed Choda Companion still runs the adapter it vendored at its last release. Both open the same `choda-deck.db`.

**Context.** The Companion app ships its own copy of the adapter (`resources/adapter/companion-server.cjs`, see [[a-new-adapter-route-is-invisible-to-the-shipped-companion-and-the-only-signal-is]]). That gotcha covers the harmless direction: an old adapter lacks a new route and answers 404. The harmful direction is an old adapter that runs a *destructive* boot step against data a newer build wrote.

INBOX-2665 (2026-11-14): TASK-3258/3260 changed the provider id to `local-minilm-l6-v2-q8` and added `knowledge_chunk_map`. Companion 0.22.18 (released 2026-10-29) still vendored the old adapter. On every start its `EmbeddingStore.ensureSchema` saw rows embedded as `…-q8`, read that as a provider change, ran `DROP TABLE knowledge_vec` and nulled `embedding_provider_id` on every row — but left `knowledge_chunk_map`, which it did not know. The current server then saw no previous provider and neither reset nor re-embedded. Result: 931 of 961 entries silently lost their vectors and `knowledge_search` returned the same ~20 recent entries for every query. Each Companion restart repeated the wipe.

**Business rule.** A change that an older adapter's boot logic will read as "reset" ships with a Companion release in the same change window. Merging it without releasing Companion turns every Companion launch into a data-destroying event.

**Resolution.**
- After merging such a change: `pnpm run build:companion` in choda-deck, bump and `pnpm run dist:publish` in choda-deck-companion.
- Verify the *installed* app, not the repo: grep the provider id / new table name in `%LOCALAPPDATA%\Programs\choda-deck-companion\resources\adapter\companion-server.cjs`.
- Install the new release directly rather than waiting for auto-update — the old version boots (and wipes) once more before the updater swaps it.
- Repair: `node dist/cli.cjs knowledge backfill` with `CHODA_DATA_DIR` set. `knowledge check` at MCP boot reports the stale-vector count, which is the signal that a wipe happened.
- PR #386 made the current build tolerate it: lexical-only hits are returned with `distance: null` instead of dropped, and orphan chunk-map rows are removed at boot.
