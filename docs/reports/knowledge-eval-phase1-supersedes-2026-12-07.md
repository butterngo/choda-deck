# Brain phase 1 — SUPERSEDES edges: before/after on knowledge-eval (TASK-3906)

- **Date:** 2026-12-07, run branch `autopilot/TASK-3904-2026-12-07` (the TASK-3906 commit).
- **Baseline:** `docs/reports/knowledge-eval-baseline-2026-12-07.md` (TASK-3905, base `dee0a19`).
- **Store:** the same copy of the live DB (scratchpad), never the live file.

## Migration check on the copy (AC-1)

Opening the copy with the new code ran `migrateRelationshipValidity`:

| | before | after |
|---|---|---|
| columns | from_id, to_id, type | + valid_from, valid_to, source, confidence |
| rows | 2651 | 2651 |
| sha256 of (from_id, to_id, type) rows | `0f8f87fa…edb0f` | `0f8f87fa…edb0f` (identical) |
| rows with source = legacy and valid_from set | — | 2651 / 2651 |

## What was recorded on the copy

`knowledge_supersede` would also rewrite the old notes' frontmatter in the real repos, so it
was NOT run. Instead the 15 SUPERSEDES edges (current → replaced) that the notes themselves
state ("superseded by", "supersedes") were inserted into the copy's `relationships` with
source `system` — the edges search reads. They are the same pairs the `update` class names,
so this measures the mechanism, not how well supersessions get recorded in practice. On the
live store nothing changes until someone records them (`knowledge_supersede`).

## Before / after (perturb none)

| class | MRR@10 before | MRR@10 after | recall@5 before | recall@5 after |
|---|---|---|---|---|
| identifier | 0.833 | 0.694 | 0.833 | 0.667 |
| paraphrase | 0.588 | 0.585 | 0.833 | 0.833 |
| multihop | 0.353 | 0.364 | 0.917 | 0.917 |
| **update** | **0.644** | **0.667** | **0.818** | **0.909** |

`update`: stale note ranked above the current one: **0.273 → 0.091** (the one left is
update-04, whose current note is not in the top 10 at all; the stale one now sits at rank 6+).

## Trade-off found

Two `identifier` queries look up identifiers that exist only in superseded ADRs
(ident-02 `QUEUE_AC_FINAL_VERIFY_NUDGE` → ADR-023-auto-safe, ident-03 `checkpointSession` →
ADR-024, both replaced when the queue runner was removed). A superseded note never takes one
of the first 5 places, so these fall from rank 1 to rank 6+ — identifier MRR 0.833 → 0.694.
That is the rule working as written (AC-2), and `includeHistory: true` restores them; but it
means a search for a historical identifier must ask for history. Hiding outright (first
version) scored identifier MRR 0.667; demoting to rank 6+ keeps them reachable in a top-10.

## Raw output (after)

```
knowledge_search eval — depth 10, perturb none
class        n   recall@1  recall@5  MRR@10   top1 dist min/med/max   spread
(multihop MRR@10 is taken at the rank where the LAST expected note appears)
identifier  12   0.667     0.667     0.694    0.961/1.045/1.154   0.083
paraphrase  12   0.417     0.833     0.585    0.921/1.010/1.099   0.074
nonsense     6       -         -         -    1.146/1.199/1.259   0.055
multihop    12   0.458     0.917     0.364    0.671/0.888/1.068   0.229
update      11   0.545     0.909     0.667    0.810/1.012/1.108   0.139
update: stale note ranked above the current one in 0.091 of queries

misses at recall@5 (9):
  ident-01 "assertNoSymbolBleed" expected gotcha-projection-guards-rendered-not-fields; got a-callback-fired-assertion-proves-the-button-is-wired-and-nothing-more, an-absence-assertion-proves-nothing-until-something-would-have-filled-the-gap, a-measurement-test-must-itself-be-proven-to-measure, a-helper-named-assert-in-an-xunit-assembly-breaks-every-bare-assert-call-in-the-, an-injection-that-reddens-nothing-is-a-finding-about-the-test-not-proof-of-the-c
  ident-02 "QUEUE_AC_FINAL_VERIFY_NUDGE" expected ADR-023-auto-safe-v2-hardening; got the-ac-grader-is-discriminating-but-not-exhaustive-ok-is-not-a-pass, three-ways-an-acceptance-criterion-is-broken-and-only-the-third-survives-review, notification-service-email-verification, an-overload-alert-is-sent-only-after-the-new-load-status-has-held-for-5-minutes-, a-criterion-can-be-sound-in-itself-and-still-be-wrong-because-the-fix-it-assumes
  ident-03 "checkpointSession" expected ADR-024-review-status-and-session-checkpoint; got saving-mission-progress-deletes-and-recreates-every-progress-node-and-setnull-de, a-sign-off-history-becomes-unreadable-the-moment-the-move-it-gated-is-made, auto-safe-label-spec, a-load-test-that-caches-tokens-up-front-dies-on-the-15-minute-access-token, the-gate-state-save-s-duplicate-key-catch-must-accept-any-unique-violation-not-o
  ident-10 "withSrcdocBase" expected a-srcdoc-frame-inherits-its-parent-s-base-url-so-anchors-and-relative-urls-resol; got work-project-f-api-v1-discovery, be-review-2026-09-29-contentful-versioning-concurrency-nfr, work-project-f-api-v2-architecture-proposal, ADR-007-choda-deck-replaces-obsidian, contacts-and-enrichment
  para-04 "vietnamese characters appear garbled because backend reads database strings with windows latin encoding" expected jm-api-decodes-non-ascii-db-text-as-cp1252-so-clean-utf-8-in-mysql-renders-as-mo; got 0005-vietnamese-ui-and-design-tokens, json-written-on-windows-carries-a-utf-8-bom-json-parse-rejects-it-and-the-mcp-to, algo-tier23-laws, vietnamese-does-not-decompose-under-nfd-a-strip-the-marks-slug-silently-deletes-, work-project-e-adr-002-delivery-api-follows-contentful-cda
  para-10 "server error responses should carry no friendly explanations" expected a-500-body-is-not-the-place-to-be-helpful; got adr-natural-language-tool-responses-via-mcp-serverinstructions-pbi-309214, work-project-f-v2-mcp-gateway-response-transformation-howto, a-database-exception-envelope-must-not-invent-4xx-semantics-from-a-sqlstate, a-node-signals-failure-by-setting-errormessage-success-alone-is-not-the-switch, an-error-branch-must-terminate-a-failed-read-must-not-fall-through-to-the-empty-
  multi-02 "family video studio: why the narration voice cannot connect" expected family-video-studio, text-to-speech-needs-a-regional-azure-speech-endpoint; got family-cartoon-episodes, chatgpt-connector, family-video-studio, voice-dictation-continuous-record-no-auto-submit, a-provider-s-no-content-answer-must-not-fail-the-whole-batch
  multi-10 "self-hosted OAuth for the claude.ai connector: what to set in the identity server for each new client" expected feature-oauth-dcr, every-new-oauth-connector-client-needs-its-callback-in-keycloak-valid-redirect-u; got feature-oauth-dcr, ADR-034-keycloak-backed-http-auth-via-on-origin-proxy, a-claude-ai-connector-binds-to-an-account-never-to-a-machine, ADR-007-authentication-architecture, 0004-accounts-use-aspnet-identity-with-a-session-cookie
  update-04 "may the server spawn a model subprocess on its own" expected adr-when-this-project-may-call-a-model; got ADR-001-single-dotnet-process, work-project-c-local-dapr-run, playwright-executor-pilot-runbook, ADR-013-mock-server-standalone, algo-tier49-laws
```
