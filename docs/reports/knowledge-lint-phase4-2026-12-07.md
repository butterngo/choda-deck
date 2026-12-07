# Brain phase 4 — capture with dedup, and a report-only knowledge_lint (TASK-3909)

- **Date:** 2026-12-07, run branch `autopilot/TASK-3904-2026-12-07`.
- **Store:** the copy of the live choda-tasks DB. The live file was never opened for writing.

## Capture with dedup

Before `knowledge_create` writes a note, it gathers candidates from the same project:

- the 5 nearest notes by embedding (on the new note's first chunk);
- the 5 best FTS matches.

Each pair is classified by two signals: the embedding distance, and the word overlap
(Jaccard over lowercase words of 3+ letters and numbers).

| verdict | rule | what happens |
|---|---|---|
| duplicate | distance ≤ 0.45 (≈ cos 0.90) and overlap ≥ 0.60 | not written; the result names the existing slug and proposes `knowledge_update` or `knowledge_supersede` |
| ambiguous | distance ≤ 0.65 with overlap ≥ 0.35, distance ≤ 0.45 with overlap ≥ 0.175, or overlap ≥ 0.60 alone | asked to the judge, when one is configured; written otherwise |
| distinct | anything else, or a text under 8 distinct words | written |

- `allowDuplicate: true` writes anyway.
- MCP `knowledge_create` returns `{ created: false, duplicateOf, match, proposal }` instead of
  an error.
- A neighbour whose file does not parse is skipped, so it cannot block a capture. This case
  was found on the real store.

**Calibration on the copy** (read-only), on choda-deck notes:

- **Light re-captures:** 20 existing gotchas and decisions were captured again with the last
  paragraph dropped and one word changed. All **20/20** were refused as duplicates of the
  right note by rule (0 needed the judge); each check took about 112 ms.
- **New text:** the bodies of 30 recent choda-deck tasks were submitted as if they were new
  notes. **0/30** were flagged as duplicates, and 0 were ambiguous.

## knowledge_lint (MCP tool and `choda-deck knowledge lint`)

It is report-only. It runs SELECTs, reads note files and the stored vectors, and embeds
nothing. The unit test asserts the DB file is byte-identical before and after a run.

Problem kinds:

- **stale:** a ref has commits since its pin.
- **orphan:** the note has no current edge.
- **missing fields:** the note's file is gone, or a field required by the TASK-3908 ontology
  is missing.
- **dangling edges:** an endpoint is in no table, or the ontology refuses the edge.
- **near-duplicates:** the same rule as at capture.
- **contradictory:** two current decisions of a project on the same subject (distance ≤ 0.70).

**Model use (Butter's decision: allowed, but bounded):**

- Only the same-subject decision pairs flagged by the rules go to the judge, nearest first, at
  most 20 per run.
- It runs only when lint is invoked, and the report shows `modelCalls`.
- No production judge is wired in this run: the repo has no model client, and calling one
  needs a key and a cost decision. The pairs are therefore reported as `unjudged` for the
  calling agent (or Butter) to read. The judge port and a fake-model test are in place, so
  wiring one in is a small, separate change.

### Run on the copy — choda-deck

```
knowledge lint — choda-deck, 194 notes, 105651 ms (report only, nothing written)
stale 106 · orphan 89 · missing fields 5 · dangling edges 4 · near-duplicates 0 · contradictory 2
judge: not configured, 2 same-subject decision pair(s) flagged, model calls: 0
stale:
  - ADR-018-knowledge-layer
  - ADR-019-adr-numbering-convention
  - ADR-019-autonomous-queue-runner
  - ADR-020-embedding-architecture
  - ADR-022-workspace-scoped-knowledge
  - ADR-023-agent-memory-layer
  - ADR-023-auto-safe-v2-hardening
  - ADR-024-review-status-and-session-checkpoint
  - ADR-025-knowledge-register-existing-keep
  - ADR-026-dual-transport-mcp-server
  … 96 more
orphan:
  - ADR-001-architecture-overview
  - ADR-002-tag-profile-tool-exposure
  - ADR-003-manifest-reload-contract
  - ADR-004-per-upstream-execution-policy
  - ADR-005-tool-naming-as-public-contract
  - ADR-005-vault-import-sync
  - ADR-006-openapi-ingestion-credential-profiles
  - ADR-007-choda-deck-replaces-obsidian
  - ADR-008-ai-workflow-engine-pivot
  - ADR-009-session-lifecycle
  … 79 more
missing fields:
  - a-collapsible-that-sets-hidden-and-a-display-class-on-one-element-never-hides: file missing or unreadable
  - cleanup-does-not-cancel-work-already-scheduled-give-it-a-turn-instead: file missing or unreadable
  - proving-a-companion-auto-update-the-installed-version-number-is-not-evidence: file missing or unreadable
  - publish-as-a-draft-then-flip-it-only-after-github-confirms-the-release: file missing or unreadable
  - sync-import-must-advance-the-id-allocator-or-a-fresh-node-re-mints-pulled-ids: file missing or unreadable
dangling edges:
  - gotcha-cross-task-projection-signals-use-one-hop-blockedby-not-a-transitive-walk ABOUT feature-readtime-role-projection (endpoint in no table)
  - companion-web-speaks-only-the-laptop-api-no-remote-oauth-in-the-browser ABOUT feature-companion-cockpit (endpoint in no table)
  - companion-status-must-be-honest-never-render-fake-live-when-the-api-loop-is-down ABOUT feature-companion-cockpit (endpoint in no table)
  - an-n-api-native-module-must-not-be-rebuilt-for-electron-only-a-v8-nan-one ABOUT feature-companion-cockpit (endpoint in no table)
contradictory:
  - ADR-032-unified-knowledge-graph-v2 vs ADR-033-deprecate-graphify (distance 0.617, unjudged)
  - ADR-011-inbox-pipeline vs ADR-015-lifecycle-service-pattern (distance 0.676, unjudged)
```

- Time: 106 s with the staleness check, which runs `git log` once per ref across 194 notes;
  136 ms with `--skip-stale`.
- Across all projects (`--skip-stale`, counts only; other orgs are not named): 1,093 notes,
  789 orphan, 132 missing fields, 19 dangling edges, 0 near-duplicates, and 15 same-subject
  decision pairs. That took 15 s.
- **Reading:**
  - *Stale (106/194):* mostly ADRs whose refs point at files that have changed since they
    were pinned. It is the existing staleness signal, now in one list.
  - *Orphans:* mostly old ADRs and learnings that link to nothing; this is the gap that the
    TASK-3908 entity types (tech, service, concept) are meant to fill.
  - *Contradictory pairs:* the 2 flagged are related, but one most likely refines the
    other. That is what the judge is for.
