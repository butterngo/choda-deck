# Brain phase 5 — served-knowledge log and A/B replay harness, 1-task trial (TASK-3910)

- **Date:** 2026-12-07, run branch `autopilot/TASK-3904-2026-12-07`.
- **Scope of this run (hub brief):** build the served-knowledge log and the replay harness,
  and test the harness on **one** task only. The full replay of ~10 tasks with the brain on
  and off was **not** run: it is ~20 agent runs of token cost and is Butter's call (estimate
  below).
- **Status:** AC-2 and AC-3 stay open until that run, and AC-4 is human.

## AC-1 — served-knowledge log

- Table `knowledge_served`: session, task, slug, rank, score, reasons, via and time. A build
  that served nothing writes one row with slug NULL and the reason.
- What writes to it:
  - `session_start` logs the pack it returns (`via: session_start`).
  - `knowledge_context` logs when given a `sessionId`.
  - A replay (`asOf`) never logs.
- MCP tool `knowledge_served(sessionId)` reads it back.
- Tests:
  - `session-start-served-knowledge.test.ts`: one entry per session, read back by session id.
  - `knowledge-context.test.ts`: every served note is logged in order with its reasons, and a
    replay logs nothing.

## The harness — `choda-deck knowledge replay prep | score | report | clean`

- **prep:**
  - checks out a detached worktree at the commit before the real fix, under
    `<repo>.worktrees/`, with `node_modules` linked;
  - writes one prompt per mode. The task title and body are given with the notes they cite
    removed. The **on** prompt adds only the `knowledge_context` pack as of the task's
    creation (bodies cut to ~1.5k tokens), and is otherwise identical to the **off** prompt.
- **The run:**
  - An agent works in the worktree from the prompt. It is started by the caller (here, an
    Agent subagent), never headless.
  - Its rules: stay in the directory, no git history past HEAD, no choda-tasks tools, no
    commits.
- **score:**
  - It grades the run SWE-bench style: it copies in the test files that the real fix added or
    changed, runs them, and records pass, tests, tool uses, tokens and time.
  - Rows go to a results JSON.
- **report:**
  - It prints the per-task off/on table and applies the TASK-3910 rule: *keep only if not worse
    on pass rate, and better on pass rate or steps.*
- **clean:** it unlinks `node_modules` first, then removes the worktree. Verified: the real
  `node_modules` was untouched and both trial worktrees are gone.

## Trial — TASK-3140, real fix `2c86191`, base `e1a732b`

Hidden test: `src/core/domain/lifecycle/inbox-lifecycle-service.test.ts` (17 tests in the real
fix).

| task | commit | mode | pass | tests | tool uses | tokens | time | served |
|---|---|---|---|---|---|---|---|---|
| TASK-3140 | 2c86191 | off | yes | 17/17 | 15 | 75546 | 69 s | - |
| TASK-3140 | 2c86191 | on | yes | 17/17 | 16 | 80630 | 68 s | writing-conversation-header-columns-directly-is-silently-erased-by-the-fold, ADR-030-dual-backend-sync, ADR-010-conversation-protocol, a-session-scoped-summary-must-never-be-written-as-a-per-entity-summary, ADR-015-lifecycle-service-pattern |

- Both runs pass the real tests. With the brain on the run took 1 more tool use and +5k tokens
  (the pack itself). By the rule, the trial alone says *turn off / change*. One task, one run
  each, proves nothing; it only proves the harness works end to end.
- **What the trial taught about the design:**
  1. **The task text leaks the lesson.** TASK-3140's body was written after the gotcha existed
     and already spells out the fix ("append a decision turn, then recomputeHeader"). The brain
     can then only add tokens. The full replay must give the agent the text a person would
     have had *before* knowing the lesson. Options: the title plus the original inbox item; or
     the title only; or only tasks whose body does not restate the gotcha.
  2. **Only some candidate tasks can be graded.** Of the 10 TASK-3907 context tasks, only 4
     have a choda-deck commit with tests: 3140, 3154, 1750 and 1841. The others are in other
     repos, docs-only, or inside a large PR. The full set has to be picked again: 10 or more
     personal tasks with a known prior gotcha **and** a test-bearing fix commit.
  3. **One run per mode is noise:** 15 vs 16 tool uses is within run-to-run variance. Two runs
     per mode are recommended.

## 🟡 Decision for Butter — the full replay

| option | runs | tokens (est.) | wall time (est., 3 agents in parallel) |
|---|---|---|---|
| A. 10 tasks × on/off × 1 run | 20 | 1.6M – 4M | 15 – 45 min |
| B. 10 tasks × on/off × 2 runs (recommended) | 40 | 3.2M – 8M | 30 – 90 min |

- **Basis:** the trial cost ~78k tokens and ~70 s per run on a 1-file, 2-file-diff task.
  The candidate tasks run up to 10 files and 1,100 lines (TASK-1750), so 2–5× per run is
  assumed for the larger ones.
- **Prep cost:** picking the 10 tasks and writing the "before-the-lesson" prompts is about 1
  hour of agent work. It runs no models.
- After the run, `knowledge replay report` gives the table and the keep / turn-off decision
  for AC-2 and AC-3.
