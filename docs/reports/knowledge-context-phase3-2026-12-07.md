# Brain phase 3 — graph_neighborhood and knowledge_context (TASK-3907)

- **Date:** 2026-12-07, run branch `autopilot/TASK-3904-2026-12-07` (the TASK-3907 commit).
- **Store:** the copy of the live choda-tasks DB used since TASK-3905 (same data and size as
  the live DB; it carries the 15 SUPERSEDES edges of the TASK-3906 report). The live file was
  never opened for writing.
- **Commands:** `node dist/cli.cjs knowledge context-eval --runs 10` and
  `node dist/cli.cjs knowledge eval [--graph-expand]`, with `CHODA_DATA_DIR=<copy>`.

## What shipped

- `graph_neighborhood(nodeId, depth 1..2, edgeTypes?)` — recursive CTE over current edges
  (valid_to IS NULL), both directions, never revisiting a node.
- `knowledge_context({ taskId } | { files })` — candidates from cited slugs, GUARDS gotchas,
  gotcha/decision refs covering files in scope, gotchas ABOUT the feature the task (or its
  parent) realizes, and confident hybrid-search hits on the task text within the task's
  organisation; ranked, gated (score ≥ 0.6, search distance ≤ the existing TASK-1622 no-match
  cut 1.14), packed into ≤ 1,500 tokens; `items: []` + a reason when nothing passes.
  Superseded notes never enter. `session_start` now returns it as `knowledgeContext`.
- `knowledge_search` option `graphExpand`: each of the top 3 hits is followed by its nearest
  linked knowledge note (one current ABOUT / DECIDED_BY / USES_TECH / INTEGRATES_WITH edge).
- Performance fix found on the way: the vector search passed the query as JSON, which
  sqlite-vec re-parses for every chunk it scores. A float32 blob gives identical distances
  (checked on the copy) and cut the 3.5k-chunk scan from ~200 ms to ~28 ms — every
  `knowledge_search` gets faster, not only the context pack.

## AC-1 / AC-2 / AC-4 — 10 historical tasks (`docs/knowledge-eval/context-tasks.json`)

Each task's body cites a gotcha that existed before the task was created. Replay is as of the
task's creation time, with the cited slug and the gotcha's title removed from the task text,
and without the files the task's sessions later touched (those are known only afterwards).

```
task        hit  rank  items  tokens  p95 ms  expected
TASK-1750   no      -      2     239     260  companion-adapter-must-add-zero-mcp-edits
TASK-1841   no      -      1     133     118  companion-write-actions-must-confirm-surface-result-or-error-never-silent
TASK-3154   yes     1      4     500     129  secret-carrying-capture-kinds-are-local-only-never-inbox-task
TASK-2155   yes     1      2     266      87  windows-task-scheduler-as-a-service-host-three-traps-companion-service-installer
TASK-2788   yes     1      2     269      89  packaging-the-companion-adapter-for-electron-needs-electron-run-as-node-a-native
TASK-3203   yes     1      4     533      80  changing-the-embedding-model-variant-silently-degrades-ranking-it-never-fails
TASK-1590   yes     1      2     269      90  registered-to-auto-start-is-not-serving-prove-which-path-owns-the-port
TASK-3140   yes     1      5     614      59  writing-conversation-header-columns-directly-is-silently-erased-by-the-fold
TASK-2972   yes     1      3     385      75  gpt-image-2-blocks-a-child-s-character-prompt-that-lists-face-features
TASK-3304   yes     2      2     231      67  a-river-crossing-battle-has-no-moat-row

pack holds the known gotcha: 8/10
max tokens: 614
latency p95 over 100 builds: 90 ms (of which hybrid search p95: 87 ms)
```

- **Hit rate: 8/10** (target ≥ 8). Misses: TASK-1750 and TASK-1841 — their text does not say
  what the companion-adapter / write-confirmation gotchas are about, and they link no feature.
  With the touched files allowed (`useTouches`), more would be reachable through refs; that was
  left out on purpose.
- **Pack size:** max 614 tokens (budget 1,500).
- **Latency:** p95 90 ms over 100 builds (target < 300 ms), of which hybrid search 87 ms.

**Honesty note:** the first run scored 6/10 (search limited to the task's project, distance
cut 1.0, p95 508 ms). Three changes followed after seeing those results: the cut became the
existing calibrated no-match cut (1.14, not tuned here), search scope became the task's
organisation (two expected gotchas live in another personal project), and the query was cut
to the first 1,000 characters (the model reads ~256 tokens). Because the set was seen before
those changes, 8/10 is an optimistic estimate; TASK-3910's replay is the real test.

## AC-3 — nothing relevant

Unit test `knowledge_context › nothing relevant → empty items with a reason`. The `nonsense`
class of knowledge-eval is unchanged (top-1 distance min/med/max 1.146/1.199/1.259 with and
without `--graph-expand`, all above the no-match cut).

## AC-5 — multihop before/after

| | multihop MRR@10 | multihop recall@5 |
|---|---|---|
| baseline (TASK-3905) | 0.353 | 0.917 |
| after TASK-3906, plain search | 0.364 | 0.917 |
| **after TASK-3907, `graphExpand`** | **0.461** | **1.000** |

Other classes with `graphExpand` against plain search on the same store: identifier 0.694 →
0.694, paraphrase 0.585 → 0.576, update 0.667 → 0.677. `graphExpand` stays opt-in (default
search unchanged); `EXPAND_PER_SEED = 1` was chosen after "every neighbour" scored 0.360 on the
same set (a feature with 20 gotchas floods the list).

### Raw: knowledge eval (plain)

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

### Raw: knowledge eval --graph-expand

```
mode: graph-expand (TASK-3907)
knowledge_search eval — depth 10, perturb none
class        n   recall@1  recall@5  MRR@10   top1 dist min/med/max   spread
(multihop MRR@10 is taken at the rank where the LAST expected note appears)
identifier  12   0.667     0.667     0.694    0.986/1.052/1.154   0.081
paraphrase  12   0.417     0.833     0.576    0.921/1.010/1.099   0.073
nonsense     6       -         -         -    1.146/1.199/1.259   0.055
multihop    12   0.458     1.000     0.461    0.671/0.888/1.068   0.229
update      11   0.545     0.909     0.677    0.810/1.012/1.108   0.136
update: stale note ranked above the current one in 0.091 of queries

misses at recall@5 (7):
  ident-01 "assertNoSymbolBleed" expected gotcha-projection-guards-rendered-not-fields; got a-callback-fired-assertion-proves-the-button-is-wired-and-nothing-more, an-absence-assertion-proves-nothing-until-something-would-have-filled-the-gap, a-measurement-test-must-itself-be-proven-to-measure, a-helper-named-assert-in-an-xunit-assembly-breaks-every-bare-assert-call-in-the-, an-injection-that-reddens-nothing-is-a-finding-about-the-test-not-proof-of-the-c
  ident-02 "QUEUE_AC_FINAL_VERIFY_NUDGE" expected ADR-023-auto-safe-v2-hardening; got the-ac-grader-is-discriminating-but-not-exhaustive-ok-is-not-a-pass, three-ways-an-acceptance-criterion-is-broken-and-only-the-third-survives-review, notification-service-email-verification, an-overload-alert-is-sent-only-after-the-new-load-status-has-held-for-5-minutes-, a-criterion-can-be-sound-in-itself-and-still-be-wrong-because-the-fix-it-assumes
  ident-03 "checkpointSession" expected ADR-024-review-status-and-session-checkpoint; got saving-mission-progress-deletes-and-recreates-every-progress-node-and-setnull-de, a-sign-off-history-becomes-unreadable-the-moment-the-move-it-gated-is-made, auto-safe-label-spec, a-load-test-that-caches-tokens-up-front-dies-on-the-15-minute-access-token, the-gate-state-save-s-duplicate-key-catch-must-accept-any-unique-violation-not-o
  ident-10 "withSrcdocBase" expected a-srcdoc-frame-inherits-its-parent-s-base-url-so-anchors-and-relative-urls-resol; got work-project-f-api-v1-discovery, be-review-2026-09-29-contentful-versioning-concurrency-nfr, work-project-f-api-v2-architecture-proposal, ADR-007-choda-deck-replaces-obsidian, contacts-and-enrichment
  para-04 "vietnamese characters appear garbled because backend reads database strings with windows latin encoding" expected jm-api-decodes-non-ascii-db-text-as-cp1252-so-clean-utf-8-in-mysql-renders-as-mo; got 0005-vietnamese-ui-and-design-tokens, json-written-on-windows-carries-a-utf-8-bom-json-parse-rejects-it-and-the-mcp-to, algo-tier23-laws, vietnamese-does-not-decompose-under-nfd-a-strip-the-marks-slug-silently-deletes-, work-project-e-adr-002-delivery-api-follows-contentful-cda
  para-10 "server error responses should carry no friendly explanations" expected a-500-body-is-not-the-place-to-be-helpful; got adr-natural-language-tool-responses-via-mcp-serverinstructions-pbi-309214, work-project-f-v2-mcp-gateway-response-transformation-howto, a-database-exception-envelope-must-not-invent-4xx-semantics-from-a-sqlstate, a-node-signals-failure-by-setting-errormessage-success-alone-is-not-the-switch, an-error-branch-must-terminate-a-failed-read-must-not-fall-through-to-the-empty-
  update-04 "may the server spawn a model subprocess on its own" expected adr-when-this-project-may-call-a-model; got ADR-001-single-dotnet-process, work-project-c-local-dapr-run, playwright-executor-pilot-runbook, ADR-013-mock-server-standalone, algo-tier49-laws
```
