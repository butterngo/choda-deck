# knowledge_context on a judged set with a held-out half (TASK-3911)

- **Date:** 2026-12-08. Branch `feat/task-3911-judged-set`, worktree
  `C:\dev\choda-deck.worktrees\task-3911-judged-set`, based on `origin/main` `c3605b1`.
- **Code measured:** `knowledge_context` as of `c3605b1` (F1 in), with the per-split
  reporting of this branch (commit `35506ac`). "Before F1" is the same code with only the F1
  hunk reverted (search hits enter at `0.65 − 0.03 × rank (+0.1 gotcha/decision)`), built to a
  throw-away bundle and not committed.
- **No agent runs, no model calls.** Only `knowledge_context` builds (local embeddings) over a
  **copy** of the replay DB (`C:\tmp\replay3910\data\database\choda-deck.db`, copied to a scratch
  folder; the live DB was never opened). As-of filtering is the replay harness's: `asOf` = task
  creation, `excludeCitations`, `useTouches: false`, no `files`.
- **Fixture:** `docs/knowledge-eval/judged-set.json`.

## The set

34 personal/jsp tasks (choda-deck, ba-nghiep, mavue-studio, english-companion,
juvenis-maxime; no employer-a or employer-b task or note). Each carries the fix commit it was judged from,
its repo when not choda-deck, the reason, and its split.

| | helpful | nothing | total |
|---|---|---|---|
| dev | 7 | 10 | 17 |
| held-out | 9 | 8 (1 with a misleading note) | 17 |
| total | **16** | **18** | **34** |

**How the split was made (before any held-out output was seen).** Not by id parity: by
provenance, which is stricter. *Dev* is every task that was seen while F1 was designed (the 10
replay tasks of `replay-judged.json` and the offline tasks of `context-tasks.json` that have a fix
commit of their own). *Held-out* is every other task. Held-out candidates came from two lists
built without `knowledge_context`: tasks whose body cites a gotcha/learning dated before the task,
and the TASK-3910 list of test-bearing fix commits. Each was judged from `git show <fix>` and a
keyword search of the note files dated before the task's day. The fixture was committed
(`a4cd215`) before the first `context-eval` run on it. Nothing was tuned afterwards.

**Judging rule.** helpful = a note dated before the task's day that states what the fix needed.
nothing = no such note. misleading = a note that states the behaviour the task overturns.
Left out because the label was not clear-cut or the task was not independent: TASK-1935,
TASK-3141, TASK-3155, TASK-2788, TASK-3203. The reasons are in the fixture note.

## Numbers

`node dist/cli.cjs knowledge context-eval --fixture docs/knowledge-eval/judged-set.json --explain`

| split | code | help@1 | buried | miss | noise | correct abstain | precision | misleading served | mean tokens |
|---|---|---|---|---|---|---|---|---|---|
| dev (17) | before F1 | 5/7 | 0 | 2 | 10/10 | 0/10 | 5/79 | 2 | 577 |
| dev (17) | **F1 (now)** | **5/7** | 0 | 2 | **4/10** | **6/10** | **5/11** | 1 | 85 |
| held-out (17) | before F1 | 3/9 | 5 | 1 | 8/8 | 0/8 | 8/83 | 1 | 610 |
| held-out (17) | **F1 (now)** | **6/9** | 0 | 3 | **2/8** | **6/8** | **6/27** | 1 | 209 |

- help@1 = a helpful note is served first.
- precision = helpful notes served / all notes served.
- A pack is "noise" when the right answer was nothing and something was served.

Held-out, task by task, with F1:

| task | label | verdict | what was served first |
|---|---|---|---|
| TASK-3309 | helpful | miss | `siege-engines-are-battle-units-never-armies` (rank 0, same project; the helpful note is the effects-in-battle-state gotcha) |
| TASK-3066 | helpful | help (+4 noise) | the helpful gotcha, via the task's feature; 4 more feature/search notes |
| TASK-1495 | helpful | help | the helpful learning, alone |
| TASK-2758 | helpful | miss | `registered-to-auto-start-is-not-serving…` (rank 0) + 2 feature gotchas |
| TASK-3201 | helpful | help (+10 noise) | the helpful gotcha, then 10 more gotchas of the task's feature (1,426 tokens) |
| TASK-2808 | helpful | miss | `releasing-english-companion-the-publish-step…` (a sibling auto-update lesson, other project) |
| TASK-2274 | helpful | help | the helpful learning, alone |
| TASK-2790 | helpful | help | the helpful gotcha, alone |
| TASK-3637 | helpful | help | `algo-tier7-laws` (cross-project), alone |
| TASK-3303 | nothing, misleading | noise | the overturned gotcha `battle-auto-is-on-only-when…` |
| TASK-1999 | nothing | noise | `transcript-normalization-verbatim-safe-contract` (english-companion note on a choda-deck task) |
| TASK-3494, 2591, 2366, 2357, 3202, 2833 | nothing | abstain-ok | — |

## What this says about F1

1. **F1 holds up on data it was not designed on.**
   - Abstain goes from 0/8 to 6/8 on held-out, the same as dev (0/10 to 6/10).
   - help@1 rises from 3/9 to 6/9. Four notes that were buried under ADR noise now come first
     (TASK-1495, 2274, 3637) or alone.
   - Mean pack size falls from 610 to 209 tokens.
   - The dev result was not an artefact of tuning on dev.
2. **The cost is recall.** Before F1, a helpful note was somewhere in the held-out pack for 8 of 9
   tasks. With F1 it is there for 6 of 9.
   - TASK-2758 and TASK-2808 lost their helpful note: it was at rank 1-3. Rank 0 went to a
     related lesson from the same subsystem.
   - TASK-3309 misses before and after.
   - "Rank 0 only" trades 2 buried hits for 4 promotions and 6 abstains. That is a good trade for
     a pack the agent must read, but the miss rate on held-out (3/9) is worse than on dev (2/7).
3. **Held-out precision (6/27) is half of dev's (5/11), and F1 is not the cause.** 15 of the 21
   noise notes come from the **feature** source, which F1 does not touch: TASK-3201's feature
   brings in about 20 gotchas at 0.7-0.8, 11 fit the 1,500-token budget, and 10 of those are
   noise. The other 5 are on TASK-3066 and TASK-2758. Search alone adds the remaining 6. Dev tasks seldom have a linked feature, so dev
   never stressed this path. Without TASK-3201, held-out precision would be 5/16. This is the next
   thing to fix. Proposed, not done:
   - give feature-only notes a lower score, so they corroborate rather than enter alone, or
   - cap feature-sourced notes at 1-2 per pack.

   Either change must be chosen on dev and then checked on held-out once.
4. **The rank-0 lesson is still sometimes wrong, and distance cannot tell.** Rank-0 distances of
   helpful hits (0.637-0.981) and of noise (0.665-0.949) overlap completely, on both splits. A
   distance cut would not separate them, so none is proposed.
5. **Overturned notes still get served** (dev TASK-1913, held-out TASK-3303). F4 ("this task
   changes the documented behaviour") stays open.
6. **Cross-project lessons of the same org do enter.** This works both ways: `algo-tier7-laws`
   (algorithms) helped TASK-3637, and an english-companion learning was noise on choda-deck's
   TASK-1999.

## Caveats

- Hand-judged by one judge (an agent) from diffs. The 7 offline dev labels are inherited from
  `context-tasks.json`, re-checked only against the commit subject. Borderline labels were left
  out rather than forced.
- Dev replay tasks carry the before-the-lesson prompts of the replay DB. Held-out tasks carry
  their real task text, which was sometimes edited after the fix. That makes held-out retrieval
  easier, not harder, so held-out help@1 is an upper bound.
- n = 17 per split. One task moves a rate by 6-12 points. Read the table as a direction.
- This measures what the pack holds, not whether an agent does better with it. Only a replay can
  show that (report of 2026-12-08, F3).

## Files and commits

- `docs/knowledge-eval/judged-set.json`: the 34 judged tasks (`a4cd215`, held-out locked before
  any run).
- `src/adapters/cli/knowledge-context-eval-command.ts`: `split` / `fixCommit` / `repo` on a judged
  task, `summarizeJudged`, `validateJudgedSet`, and per-split rows in `formatJudged` (`35506ac`).
- `src/adapters/cli/knowledge-context-eval-command.test.ts`: per-split reporting, validation, and
  the schema test that pins the checked-in set (≥ 20 tasks, ≥ 8 helpful, ≥ 8 nothing, held-out
  about half and disjoint from the F1 design sets). 7/7 pass.
