---
type: feature
title: "Personal operating rules: fewer projects, finish before starting, time for work AI cannot do"
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-11-06
lastVerifiedAt: 2026-11-06
realizesTasks: ["TASK-3126"]
inWorkspaces: ["main","claude-skills"]
effortBand: M
status: planned
---

## Why this exists

Butter works across many projects at once and switches between them all day. More hours went in during the week of 2026-11-02, yet less was shipped. Agents make it cheap to start something new in every project, so the work spreads thin, finished work waits for him to check it, and the parts only he can do — customers, the business domain, architecture — get pushed aside. He wrote five rules for himself. This feature makes the system remember them for him: it tells him how many projects are waiting on him, stops an agent run that would break a rule unless he says otherwise, and asks him the questions the rules call for once a week.

## The five rules

1. Agents may run in any number of projects at once. At most **4** projects may be **waiting on Butter** at the same time — a green pull request to merge, or a task waiting for his human check. While 4 are waiting, no new work opens in a fifth project; clear one first.
2. Do not open new work in a project while it still has a green pull request waiting to be merged or a finished task waiting for his human check.
3. Every day, spend one hour on work AI cannot do for him — customers, the business, architecture, decision records — before opening the terminal.
4. Every project must answer "what does it give me": income, reputation or fun. A project that cannot answer is archived.
5. Every week, stop for 30 minutes and ask: where am I heading, where did I get better this week, what am I worried about.

## History of rule 1

- 2026-11-06: "each week, own at most 3 projects; the rest are frozen, no agent runs on them". Raised to 4 the same day.
- 2026-11-27: rewritten to limit projects waiting on Butter, not projects worked on. He routinely starts ~10 agents in ~10 projects at once, so a weekly project count counted agent time as his time (W46–W48 digests all reported 7+ active projects), and the Monday pick was made mid-week after the fact (W47 picked on Thursday, W48 on Wednesday). The cost the rule protects against is his attention — decisions and reviews piling up across projects — and that is what the rule now counts.

## How each rule is held

| Rule | Held by |
|---|---|
| 1 | count of projects waiting on Butter (rule-2 evidence across projects); agent runs blocked and sessions warned when opening a new project would exceed 4 |
| 2 | agent runs blocked while a green pull request or a task awaiting his check exists |
| 3 | a question in the Monday digest |
| 4 | every project carries its purpose; the Monday digest lists those without one |
| 5 | a question in the Monday digest |

Source: INBOX-R-002 (2026-11-06); rule 1 rewrite 2026-11-27 (chat).
