# Why the knowledge_context pack did not help coding agents in the A/B replay (TASK-3910 follow-up)

- **Date:** 2026-12-08. Branch `feat/task-3910-ab-replay`, worktree
  `C:\dev\choda-deck.worktrees\task-3910-ab-replay`.
- **Question (Butter, 2026-12-08):** the partial replay (5 full pairs) shows brain off 5/5 pass,
  brain on 4/5, on ~5-15% more tokens. The offline eval said the pack held the right gotcha in
  8/10 tasks. Why does the pack not help, and why do the two measurements disagree?
- **No new agent runs were made.** Only `knowledge_context` builds (no model) and the hidden
  tests of the existing TASK-3142 replay worktree were run.
- **Data:** a copy of the replay DB the harness used (`C:\tmp\replay3910\data\database\choda-deck.db`,
  copied again to a scratch folder; the live DB was never opened). That copy is the live DB of
  2026-12-07 with the 11 replay tasks' title and body replaced by the "before-the-lesson" prompts
  (`C:\tmp\replay3910\prompts\TASK-*.md`, written by `C:\tmp\replay3910\work\prep.sh`). Note
  bodies are read from their real files (read-only). As-of filtering is inside
  `knowledge_context` (`asOf` = task creation, a note dated the same day is excluded).

## Short answer

1. **The replay could not show a benefit.** Each replay prompt carries an "Acceptance (what the
   tests will check)" section written from the real fix, so the task is fully specified; brain off
   passes 5/5. A pack can then only add tokens.
2. **In 9 of the 10 replay tasks, no note written before the fix states what the fix needed.**
   The right pack was "nothing". In 2 of those 9, a note even states the behaviour the task
   overturns.
3. **The pack never abstains.** Search alone scored by rank, not by distance. The top ~6 hits of
   every task passed the 0.6 gate whatever their distance. The result was 47 notes served on the 10
   tasks, 1 of them useful, and 28 of the 47 general ADRs.
4. **The offline eval measured only recall** ("is the expected gotcha somewhere in the pack"). It
   ran on a task set where a helpful note exists by construction. It never measured noise or
   abstention, so it could not predict this.

## 1. The five pairs

Pass, tool uses and tokens come from `docs/knowledge-eval/replay-results.json`. Score, search rank
and distance come from the new explain trace, run on the DB copy with the code the replay used.

| task | real fix (diff) | note before the fix that would help | pack served (score · search rank · distance) | off | on |
|---|---|---|---|---|---|
| TASK-736 | `resolveRef`: `git log -1` instead of `<ref>^{commit}`, because cmd.exe strips `^` under `shell:true` on Windows | **none**: no earlier note mentions caret, cmd.exe or shell quoting | ADR-019 0.75·0·0.927, ADR-023-auto-safe 0.72·1·0.955, ADR-014 0.66·3·0.952, ADR-016 0.60·5·1.046: all queue/harness ADRs. ADR-014 was already superseded (2026-04-23) before the task, in prose only | pass, 6 tools, 63.8k | pass, 11 tools, 71.5k |
| TASK-3140 | close linked conversations through a decision turn + signoffs, then refold | **yes**: `writing-conversation-header-columns-directly-is-silently-erased-by-the-fold` (2026-08-10) | that gotcha 0.75·0·0.798 (**rank 1, correct**), then ADR-011, ADR-010, 2 unrelated gotchas, ADR-030 | pass, 19, 83.8k | pass, 18, 80.2k |
| TASK-3142 | reject an explicit `workspaceId` that is not a registered, non-archived workspace (MCP resolver + companion route) | **none**: the cwd/`.worktrees` gotcha is about cwd matching, not explicit ids | ADR-022 0.75·0·0.867, cwd gotcha 0.72·1·0.906, ADR-009, ac_check sessionId gotcha, adapter-route gotcha, ADR-013 | pass, 17, 76.6k | **fail 21/22**, 23, 89.2k |
| TASK-1913 | a criterion the model omitted becomes `unanswered`, no longer `ok` | **none**, and one note **misleads**: `a-grader-s-verdict-must-map-back-…` says *"the default for an unmentioned criterion is `ok`, chosen as the lesser evil"*, the exact rule the task overturns | that learning 0.65·0·0.665, a pronunciation ADR from another project 0.63·4·0.993, `the-ac-grader-is-discriminating…` 0.62·1·0.739, ADR-024 | pass, 10, 67.0k | pass, 9, 71.5k |
| TASK-1425 | unknown `projectId` on capture: FK `SqliteError` surfaced as 500; add `CaptureNotFoundError` → 404 | **none** | 4 companion gotchas (writable routes, secret capture kinds, confirm write actions, one API base) 0.75-0.66, ADR-021, ADR-026 | pass, 10, 73.4k | pass, 10, 77.1k |

Means over the 5 pairs: off 12.4 tool uses / 72.9k tokens; on 14.2 / 77.9k (+7% tokens).

**How a note got its score.** In the replay, `useTouches: false` and no `files` are given (the files
are known only after the fix), and `excludeCitations` strips cited slugs. So **every candidate came
from `search`**. Its score was `0.65 − 0.03 × rank + 0.1` for a gotcha or decision. Distance only
had to be under the no-match cut 1.14, and every hit on a task-length query is under it (observed
0.665-1.09). Ranks 0-5 of a gotcha/decision therefore score 0.75 down to 0.60. The gate is 0.6 and
the budget 1,500 tokens never binds (packs are 250-770 tokens). In effect the gate was "serve the top
six gotcha/decision search hits". ADRs win those slots because they describe a whole subsystem: they
are topically close to every task in it, and they get the same +0.1 bonus as gotchas. Learnings,
which are the other lesson type, got no bonus.

**How the pack reached the agent.** The replay puts it in the prompt, under the task and its
acceptance section, as "## Knowledge from the team brain". Bodies are given until 6,000 characters
are used (the first ADR usually takes all of them), then excerpts. The on prompts are 8.4-10.0k
characters against 1.2-2.0k off. That placement is *more* visible than live use, where
`session_start` returns the pack as one JSON field with 280-character excerpts among memories,
rules and project state. So "the agent never saw it" is not the cause. The agents saw ~2k tokens of
mostly unrelated ADR text.

### TASK-3142: did a served note mislead?

The harness kept no transcript, so the agent's reasoning cannot be read. The working trees still
exist and show the cause of the failure:

- The failing hidden test is `workflow.test.ts › serves the focus feed and completes an action
  round-trip`: `expected 500 to be 200`.
- For the companion route, the **on** agent checked the id with `svc.findWorkspaces(projectId)`,
  the list API, mirroring the resolver. The **off** agent and the real fix used
  `svc.getWorkspace(id)`.
- The hidden test's hand-written fake service implements `getWorkspace` but not `findWorkspaces`.
  The on version therefore throws a TypeError and answers 500.
- The on change is functionally correct. This is a **grader false negative** caused by the test
  fake, not wrong behaviour.
- No served note mentions `findWorkspaces`, `getWorkspace` or archived workspaces. The prompt
  itself says "an archived workspace (absent from the non-archived list)", which points both runs
  toward a list.

There is no evidence that a note misled this run, and with one run per mode it cannot be told apart
from run-to-run variance. The served notes were still pure noise for this task.

## 2. Root causes, ranked by impact

| # | cause | evidence | impact |
|---|---|---|---|
| 1 | **Replay prompts are fully specified (ceiling).** The acceptance section, written from the fix, names the API, error class and messages. | Off passes 5/5. The TASK-3140 prompt contains the gotcha's lesson ("a message of kind `decision` … one `signoff` per registered participant"). The TASK-1913 prompt states the new `'unanswered'` verdict. | Even a perfect pack cannot raise pass rate here; at best it saves steps. The experiment could only find "no help" or "harm". |
| 2 | **No useful note existed for 9 of 10 tasks.** | `docs/knowledge-eval/replay-judged.json`: hand judgement from each fix diff plus a keyword search of all notes created before the task (same org). Only TASK-3140 has one. The set was picked by "a test-bearing fix commit + some earlier note mentions a touched file" (`C:\tmp\replay3910\work\match.js`), and the notes that matched that way were mostly ADRs. | The correct pack was "nothing" in 9/10. Whatever was served was noise. |
| 3 | **The gate never abstains: search alone ranks by position, not by confidence.** | Before the fix: 47 notes served on 10 tasks, 1 useful (precision 1/47), correct abstain **0/9**. Every served note entered by `search` only. Distance of served noise reaches 1.046 (TASK-736 ADR-016). | ~500-770 tokens of unrelated notes on every task, which costs tokens and attention and can mislead. |
| 4 | **ADRs crowd out lessons.** Decisions get the same +0.1 bonus as gotchas, and a subsystem ADR is near every task in its subsystem. | 28 of the 47 served notes are ADRs. For TASK-1421, all 6 served are ADRs. In the offline set, TASK-1750's pack is 6 ADRs. | The pack reads as architecture background, not "the trap you are about to hit". |
| 5 | **Notes describe today's behaviour, and some tasks change it.** | TASK-1913: the served learning says unmentioned criteria default to `ok`. TASK-3139 (unrun): ADR-018's tool table says `knowledge_update` "auto-bumps `lastVerifiedAt` and re-pins refs to HEAD", the behaviour that task removes. | A relevant-looking note can push the agent toward the old rule. The prompt's acceptance section outweighed it here, but live tasks have no such section. |
| 6 | **Replay leakage / staleness in what is shown.** | Excerpts are read from today's file: the TASK-736 pack (as of 2026-05-14) shows ADR-023's "SUPERSEDED 2026-05-29" banner. Supersession in prose (ADR-014, ADR-016) is not an edge, so those notes still enter. | Small; it adds confusion more than errors. |
| 7 | **The grader is brittle (hidden tests with hand-written fakes).** | TASK-3142 on: a correct change fails because the fake has no `findWorkspaces`. | One false "brain on is worse" result in 5 pairs. With n=1 per mode this decides the headline. |

Things that are **not** the cause:

- The token budget: packs were ≤ 771 tokens of a 1,500 budget.
- The distance cut being too strict: it never rejected anything.
- The injection point: the replay pack is more prominent than in live use.

## 3. Why the offline eval (8/10) and the replay disagree

- **Different questions.** The offline eval asks: *is the expected gotcha anywhere in the pack?*
  That is recall only. The replay asks: *does an agent do better with the pack?* That needs the
  note to be useful, few enough not to drown it, and a task where knowledge can change the result.
  Neither precision nor abstention was scored offline. The fixture's `nothing` class was empty.
- **Different task sets.** The offline set was picked as tasks *whose body cites a gotcha*, so a
  helpful note exists by construction. The replay set was picked for a test-bearing fix. Only
  TASK-3140 is in both, and there the pack did hold the gotcha at rank 1. Offline and replay
  agree on that task: the pack was right, but the prompt already contained the lesson.
- **Tuned on the test set.** Phase 3 went from 6/10 to 8/10 after changes made while looking at
  the same 10 tasks. On today's code it is **7/10**: TASK-1590's gotcha is dated the same day as
  the task and is now (correctly) excluded as possibly that task's own lesson.
- **Recall was cheap because the pack was big.** With 2-6 notes always served, "the gotcha is
  somewhere in it" is easy. Offline precision on the old code was **7/46**.

## 4. Fixes

### Implemented (offline only, committed locally)

**F1 — search alone serves only the single best hit, and only if it is a lesson**
(`src/core/domain/knowledge-context.ts`).

- A note can enter on search alone only if it is the rank-0 hybrid-search hit and its type is
  `gotcha` or `learning`. It then scores 0.75.
- Every other confident search hit only corroborates a note that a structural source (cited, refs,
  guards, feature) already found, with the old rank score.
- Nothing else changed: no new constant was tuned, and the gate (0.6), the distance cut (1.14) and
  the budget are as before.
- Why "top-1 lesson": on both sets the helpful note, when one existed and was found, was always
  rank 0, and ranks 1-5 were the noise.

**F2 — explain trace + judged replay eval.**

- `knowledge_context({ explain: true })` returns every candidate and search hit with score, reasons,
  search rank, distance and outcome (`packed`, `below-threshold`, `over-budget`, `search-only`,
  `far`).
- `knowledge context-eval --fixture F [--explain]` accepts a `judged` list: per task, the notes that
  would help (empty = the right pack is nothing) and the notes that mislead.
- It reports these verdicts per task: help, help-buried, miss, noise, abstain-ok. It also reports
  precision and how many misleading notes were served.
- The fixture `docs/knowledge-eval/replay-judged.json` covers the 10 replay tasks.

Offline before/after. Same DB copy, same day. "Before" = the code the replay ran with (commit
`bf7f767`).

| set | metric | before | after F1 |
|---|---|---|---|
| replay set (10, `replay-judged.json`) | helpful note served first | 1/1 | 1/1 |
| | correct abstain (no useful note existed) | **0/9** | **6/9** |
| | pure-noise packs | 9/9 | 3/9 |
| | precision (useful / served) | **1/47** | **1/4** |
| | misleading notes served | 2 (TASK-1913, TASK-3139) | 1 (TASK-1913) |
| | pack tokens per task | 251-771 | 0-136 |
| offline set (10, `context-tasks.json` as judged) | helpful note served first | 7/10 | **7/10** (unchanged) |
| | precision | 7/46 | **7/11** |

The 3 noise packs left on the replay set are each a single rank-0 gotcha or learning on the same
subsystem:

- TASK-1913: the misleading grader learning;
- TASK-1425: the companion writable-routes gotcha;
- TASK-1567: the secret-capture-kinds gotcha.

**Caveat:** F1 was chosen after seeing both sets, so these numbers are optimistic. They show the pack
is now smaller and abstains. They do not show that agents get better: only a replay can show that.

Tests:

- `knowledge-context.test.ts`: 2 new tests (search alone: top hit only, lesson only, with the trace
  outcome; a top learning is served).
- `knowledge-context-eval-command.test.ts`: judge / runJudgedEval / formatJudged.
- 23/23 in the touched suites plus `session-start-served-knowledge` 1/1.
- Typecheck and eslint are clean.

### Proposed (not done)

| fix | what | how to measure offline |
|---|---|---|
| F3 — redesign the replay | Pick tasks where a pre-fix lesson exists (judged `helpful` non-empty), and give the agent the original problem statement (title + the inbox item), not an acceptance section written from the fix. Keep only names the hidden tests need (file, export, error class). Pilot each task brain-off once and keep tasks the off-run fails or struggles on (> median tool uses). Use 2 runs per mode. | Before any run: `replay-judged.json` must show `help` for every chosen task, and each prompt must be checked by a script to contain no sentence of the matching gotcha. |
| F4 — "this task overturns the note" | When the task text negates a note's stated rule, or the note describes behaviour the task changes, mark it `context, may be outdated` rather than a lesson. The cheap version is a type rule: decisions and learnings served on search alone are labelled background. | `misleading` column in the judged eval (now 1: TASK-1913). Grow the judged set with tasks that change documented behaviour. |
| F5 — file paths in the task text as scope | Paths the task author wrote (e.g. `src/adapters/companion/ac-review.ts`) are known before the fix. Feed them as `files` so `refs`/`guards` can fire. Include `learning` in the refs query. | Judged eval: does any `help` appear via `refs` without adding noise? On today's 10 it would mostly add the same subsystem notes, so it needs the larger judged set. |
| F6 — honour prose supersession and show as-of text | Treat a `SUPERSEDED` banner as an edge (or have knowledge_lint propose the edge). In a replay, read excerpts from the note as of the base commit, as the prompt body already does. | Count superseded notes served on the judged set (before F1: ADR-014 on TASK-736). |
| F7 — grade on behaviour, not on one fake | Before counting a fail, rerun the hidden tests on the real fix with the agent's other files. Or flag failures whose error is `TypeError: … is not a function` inside a test fake as "grader-fragile". | Re-score existing worktrees: TASK-3142-on would be flagged, not failed. |
| F8 — make the judged eval the gate | Grow `replay-judged.json` to ~20 personal tasks: 10 with a known helpful note, 10 where the right answer is nothing. Report precision, help@1 and abstain together, and stop reporting recall alone. Hold out half before tuning. | It is the measurement. |

## 5. Recommendation

- **Do not rerun the same 10 tasks.** With F1, 6 of them now get an empty pack (on ≡ off), and the
  other 4 are fully specified by their prompts. A rerun would cost ~20 agent runs and could at best
  show "no difference".
- **Keep F1.** It makes the pack ~5× smaller in tokens, it abstains on most tasks with nothing
  useful, and it keeps every offline hit. Treat it as "less harm". It is not proof of help.
- **Next:**
  1. Build the judged set to ~20 tasks (F8). This is offline, with no model cost.
  2. Pick 5-6 replay tasks with a real pre-fix lesson and an un-leaked prompt (F3).
  3. Pilot them brain-off.
  4. Only then run on/off × 2.
- **A replay is worth it only after step 3** shows the off-run actually struggles. Without that,
  there is no headroom for the brain to show anything.

## Files

- `src/core/domain/knowledge-context.ts`: F1 and the explain trace.
- `src/adapters/cli/knowledge-context-eval-command.ts`: the judged eval, `--explain`.
- `docs/knowledge-eval/replay-judged.json`: the 10 replay tasks, judged.
- `docs/knowledge-eval/replay-results.json`: the partial replay results (11 runs), unchanged.
- Command:
  `CHODA_DB_PATH=<copy of the replay DB> node dist/cli.cjs knowledge context-eval --fixture docs/knowledge-eval/replay-judged.json --explain`
