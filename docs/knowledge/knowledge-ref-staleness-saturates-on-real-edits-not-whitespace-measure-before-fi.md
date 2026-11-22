---
type: gotcha
title: Knowledge ref staleness saturates on real edits, not whitespace — measure before filtering
projectId: choda-deck
scope: project
refs:
  - path: src/core/domain/knowledge-service.ts
    commitSha: d3806bcf964ad66ccf58b55adabbdfb9ec479a44
  - path: src/core/domain/knowledge-git.ts
    commitSha: d3806bcf964ad66ccf58b55adabbdfb9ec479a44
  - path: src/core/domain/knowledge-types.ts
    commitSha: d3806bcf964ad66ccf58b55adabbdfb9ec479a44
createdAt: 2026-11-22
lastVerifiedAt: 2026-11-22
affectedFeatureId: feature-knowledge-layer
---

## Trigger

You are about to build a noise filter for stale knowledge entries: ignoring whitespace, weighting by diff size, or comparing SimHash. Or you see a high stale count and assume most of the flags are false alarms.

## Context

`computeStaleness` (knowledge-service.ts) marks an entry stale when any commit has touched a ref path since the pinned SHA (`git log sha..HEAD -- path`, in knowledge-git.ts). `KnowledgeRef` (knowledge-types.ts) stores only `path` and `commitSha`, with no line range or symbol.

## Business rule

Stale means "some commit changed a referenced file since the pin". Because refs have no line range, a change cannot be limited to the referenced region, so per-range matching cannot be done without changing the schema.

## Resolution

Measured on 2026-11-22 (HEAD a0c30df):
- 147 entries, 95 of them with refs; 78 of the 95 (82%) are flagged stale.
- 189 stale refs: 165 changed even under `git diff -w --ignore-blank-lines`, 21 point at files deleted at HEAD, 0 are whitespace-only.
- 3 refs are noise: 1 has a net-zero diff, and 2 changed only the `lastVerifiedAt:` frontmatter of another knowledge entry. All 3 sit in entries that also have real stale refs, so filtering them flips 0 entries.

The problem is saturation, not false alarms: a flag on 82% of entries carries little signal. The fix is a re-verification flow (`knowledge_verify` or an update per entry), plus line-range or symbol refs if precision is needed. Re-measure before building any filter. Tracked in INBOX-2639.
