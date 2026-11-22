---
type: learning
title: An acceptance criterion that pins a count on live data must name the population, not the table
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-11-12
lastVerifiedAt: 2026-11-12
---

**Trigger:** you write an acceptance criterion such as "the count of vectors under the new provider equals the `knowledge_index` row count" — a whole-table count on data the task does not fully control.

**Context:** TASK-3203 (q8 embedding variant, goal TASK-3258, 2026-11-12) had exactly that criterion. A sibling task, TASK-3261, then found 59 index rows whose files no longer exist. Cleanup repaired 3 and deleted 28, and deliberately kept 28: 12 whose file lives on an unmerged branch and 16 that carry graph edges. From that decision on, rows and vectors can never be equal, so the criterion could not pass however correct the code was. `ac_check` refused a `manual` tick on the `— command` criterion (`METHOD_MISMATCH`), as it should: the command proved 931 of 959, not equality. The task closed only by an explicit human override with the box left unticked.

**Rule:** a count criterion names the population the task is responsible for — "every row whose file exists has a vector (928 of 928)", as TASK-3261 wrote it — not a raw table count. A table holds rows other tasks and other decisions own; the criterion must still be provable after they act.

**Resolution:** when drafting, ask "can a later, legitimate decision change this number?". If yes, scope the count to the rows this task produces or processes, and state the expected number with its snapshot date. Fix the wording before the task reaches IN-PROGRESS; the body locks after that, and the only exit is an override.
