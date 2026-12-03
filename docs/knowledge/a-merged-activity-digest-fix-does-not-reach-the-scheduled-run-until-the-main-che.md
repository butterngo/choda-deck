---
type: gotcha
title: A merged activity-digest fix does not reach the scheduled run until the main checkout is rebuilt
projectId: choda-deck
scope: project
refs:
  - path: src/core/domain/activity/activity-digest.ts
    commitSha: 49b8eca0ba8a983c933271c90fe2d2ab436c0c63
createdAt: 2026-11-27
lastVerifiedAt: 2026-11-30
affectedFeatureId: feature-daily-activity-digest
---

## Trigger

You have just merged a change under `src/core/domain/activity/` (digest metrics, attribution, counting). You expect the next scheduled digest, or the Monday weekly item, to use the change.

## Context

The `\ChodaActivityDigest` scheduled task runs `C:\dev\choda-deck\dist\cli.cjs activity digest --catch-up`. That bundle is built from whatever branch the main checkout has checked out, which is often a feature branch with uncommitted work. It is not built from `main`. A fix merged through a worktree PR therefore changes nothing on the scheduler until someone rebuilds that checkout.

`--catch-up` also fills only *missing* days and never rewrites an existing file. Days already digested by the old code keep their wrong numbers. The weekly item reads those numbers.

Seen in TASK-3494 (2026-11-27). The wait-metric fix was merged as PR #389, but the main checkout was on `feat/task-3343-sync-backfill`, so the scheduler kept running the old code.

## Business rule

A digest change is live only when (1) the main checkout's `dist/cli.cjs` has been rebuilt from code that contains it, and (2) every day already digested under the old code has been recomputed explicitly.

## Resolution

- After merging, bring the main checkout up to date with `main` (merge `origin/main` into its branch, or check out `main`). Then run `pnpm run build:cli`.
- Recompute each affected day with `activity digest --date YYYY-MM-DD`. Back up the old JSON first.
- When comparing before and after, expect `sessionsCompleted` / `mergesToDefault` (shipped) to move as well. They are read from the database at recompute time, and sessions or merges recorded late raise them: 2026-11-23 went from 10 to 21 with no code change to shipped. Do not attribute that change to your fix.
