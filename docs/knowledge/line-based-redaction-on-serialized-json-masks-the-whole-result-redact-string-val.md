---
type: gotcha
title: Line-based redaction on serialized JSON masks the whole result — redact string values before stringifying
projectId: choda-deck
scope: project
refs:
  - path: src/adapters/companion/assistant-redact.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
  - path: src/adapters/companion/assistant-tools.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
createdAt: 2026-10-25
lastVerifiedAt: 2026-10-26
affectedFeatureId: companion-assistant
---

**Trigger:** you add or change a redaction, mask or filter that runs over tool output, an API response or any structured value before it leaves the machine.

## Context

The chat assistant redacts every tool result before it reaches Azure: IPv4 addresses become `[ip]`, and lines naming a password, token, secret, API key or connection string become `[line redacted]` (`src/adapters/companion/assistant-redact.ts`).

The first version (TASK-2734) ran that line-based `redact()` over `JSON.stringify(result)`. JSON is **one line**, so a single secret-naming word anywhere in the result replaced the entire result. The real case: a task whose body mentioned `x-choda-bridge-token`. `get_task` returned `[line redacted]`, gpt-5.6-luna answered "UNKNOWN", and gpt-4.1-mini invented "TODO" for a task that was IMPLEMENTED.

Unit tests passed because no fixture contained a secret word. The local smoke against real data and a real model caught it (TASK-2731 smoke, row 1).

## Business rule

- Redact each **string value** line by line while walking the structure (`redactDeep`), then serialize. Keys are not redacted: a key such as `tokenBudget` names no secret.
- A plain string result, such as a vault note, keeps line-level redaction.
- Apply the length cap to the final text.

## Resolution

Fixed in TASK-2743 (`assistant-tools.ts` `finish()`). Any redaction test needs a fixture that contains a secret word next to data that must survive, or a test cannot tell "masked one line" from "masked everything".
