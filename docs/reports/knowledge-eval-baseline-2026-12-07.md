# knowledge_search eval baseline — 2026-12-07 (TASK-3905, goal TASK-3904)

Baseline for the company-brain goal: later phases (SUPERSEDES in TASK-3906, graph
context in TASK-3907) are judged against these numbers.

- **Date:** 2026-12-07
- **Code:** run branch `autopilot/TASK-3904-2026-12-07`, based on `origin/main` `dee0a19`;
  the fixture and harness are the TASK-3905 commit that adds this file.
- **Store:** a copy of the live choda-tasks DB taken 2026-12-07 22:12 (better-sqlite3
  `backup`), never the live file. Knowledge files read from their real paths (read-only).
- **Command:** `CHODA_DATA_DIR=<copy> node dist/cli.cjs knowledge eval`
- **Fixture:** `docs/knowledge-eval/live-queries.json` — 53 queries. The new classes use
  only personal-project knowledge (choda-deck, mavue-studio, algorithms, ba-nghiep,
  english-companion).

## New classes

- `multihop` (12): the query names a feature and asks something only its linked gotcha
  (an `ABOUT` edge) answers. `expect` = both slugs. MRR@10 is taken at the rank where the
  LAST expected note appears (`completeReciprocalRank`), so finding only the feature scores 0
  for the second hop.
- `update` (11): a decision later replaced. `expect` = the current note, `stale` = the
  notes it replaced. The report also prints the share of queries where a stale note
  ranks above the current one.

## Baseline (perturb none)

| class | n | recall@1 | recall@5 | MRR@10 |
|---|---|---|---|---|
| identifier | 12 | 0.833 | 0.833 | 0.833 |
| paraphrase | 12 | 0.417 | 0.833 | 0.588 |
| nonsense | 6 | - | - | - (top1 distance min/med/max 1.146/1.199/1.259) |
| multihop | 12 | 0.417 | 0.917 | 0.353 |
| update | 11 | 0.545 | 0.818 | 0.644 |

`update`: a stale note ranked above the current one in **0.273** of queries (3/11:
update-04 ADR-017 over the model-call ADR, update-11 ADR-021 over ADR-010 (both misses below), and
one more where the current note is found but a stale one outranks it).

Harness can fail: with `--perturb reverse` every scored class drops (multihop MRR 0.103,
update MRR 0.108, update stale-first 0.727).

## Raw output

```
knowledge_search eval — depth 10, perturb none
class        n   recall@1  recall@5  MRR@10   top1 dist min/med/max   spread
(multihop MRR@10 is taken at the rank where the LAST expected note appears)
identifier  12   0.833     0.833     0.833    0.961/1.058/1.154   0.073
paraphrase  12   0.417     0.833     0.588    0.921/1.010/1.099   0.091
nonsense     6       -         -         -    1.146/1.199/1.259   0.053
multihop    12   0.417     0.917     0.353    0.671/0.888/1.063   0.204
update      11   0.545     0.818     0.644    0.810/1.000/1.108   0.153
update: stale note ranked above the current one in 0.273 of queries

misses at recall@5 (8):
  ident-01 "assertNoSymbolBleed" expected gotcha-projection-guards-rendered-not-fields; got a-callback-fired-assertion-proves-the-button-is-wired-and-nothing-more, an-absence-assertion-proves-nothing-until-something-would-have-filled-the-gap, a-measurement-test-must-itself-be-proven-to-measure, a-helper-named-assert-in-an-xunit-assembly-breaks-every-bare-assert-call-in-the-, an-injection-that-reddens-nothing-is-a-finding-about-the-test-not-proof-of-the-c
  ident-10 "withSrcdocBase" expected a-srcdoc-frame-inherits-its-parent-s-base-url-so-anchors-and-relative-urls-resol; got work-project-f-api-v1-discovery, be-review-2026-09-29-contentful-versioning-concurrency-nfr, work-project-f-api-v2-architecture-proposal, ADR-007-choda-deck-replaces-obsidian, contacts-and-enrichment
  para-04 "vietnamese characters appear garbled because backend reads database strings with windows latin encoding" expected jm-api-decodes-non-ascii-db-text-as-cp1252-so-clean-utf-8-in-mysql-renders-as-mo; got 0005-vietnamese-ui-and-design-tokens, json-written-on-windows-carries-a-utf-8-bom-json-parse-rejects-it-and-the-mcp-to, algo-tier23-laws, vietnamese-does-not-decompose-under-nfd-a-strip-the-marks-slug-silently-deletes-, work-project-e-adr-002-delivery-api-follows-contentful-cda
  para-10 "server error responses should carry no friendly explanations" expected a-500-body-is-not-the-place-to-be-helpful; got adr-natural-language-tool-responses-via-mcp-serverinstructions-pbi-309214, work-project-f-v2-mcp-gateway-response-transformation-howto, a-database-exception-envelope-must-not-invent-4xx-semantics-from-a-sqlstate, a-node-signals-failure-by-setting-errormessage-success-alone-is-not-the-switch, an-error-branch-must-terminate-a-failed-read-must-not-fall-through-to-the-empty-
  multi-02 "family video studio: why the narration voice cannot connect" expected family-video-studio, text-to-speech-needs-a-regional-azure-speech-endpoint; got family-cartoon-episodes, chatgpt-connector, family-video-studio, voice-dictation-continuous-record-no-auto-submit, a-provider-s-no-content-answer-must-not-fail-the-whole-batch
  multi-10 "self-hosted OAuth for the claude.ai connector: what to set in the identity server for each new client" expected feature-oauth-dcr, every-new-oauth-connector-client-needs-its-callback-in-keycloak-valid-redirect-u; got feature-oauth-dcr, adr-027-minimal-self-hosted-oauth-2-0-dcr-for-claude-ai-connector-registration, ADR-034-keycloak-backed-http-auth-via-on-origin-proxy, a-claude-ai-connector-binds-to-an-account-never-to-a-machine, ADR-007-authentication-architecture
  update-04 "may the server spawn a model subprocess on its own" expected adr-when-this-project-may-call-a-model; got ADR-017-headless-spawn-strategy, ADR-019-autonomous-queue-runner, ADR-001-single-dotnet-process, work-project-c-local-dapr-run, ADR-014-harness-engine-architecture
  update-11 "how conversation events are routed between projects" expected ADR-010-conversation-protocol; got ADR-021-cross-project-event-routing, ADR-013-session-rules-injection, feature-conversation-protocol, sad-multi-channel-chat-software-architecture-document-4-1-c4-confluence-mcc-00-0, feature-inbox-pipeline
```
