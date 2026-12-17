# choda-tasks MCP tool usage audit — 2026-12-08

Read-only audit. Nothing was removed or changed; this is a recommendation list for Butter to pick from. Removal happens later in a task.

## Summary

- **78 tools** are registered on the stdio server (`node dist/cli.cjs mcp serve`, `tools/list` on the build of 2026-12-08). The estimate of about 120 was high.
- Verdicts: **55 KEEP · 9 REMOVE · 4 MERGE · 10 UNSURE**.
- All 78 schemas together come to **71,402 characters** (about 18k tokens) when a client loads them in full. The 9 REMOVE tools account for 6,400 characters, the 4 MERGE tools for 3,568, and the 10 UNSURE tools for 6,588.
- Claude Code already defers choda-tasks schemas (tool search), so there the steady cost is the 78 names. The full cost is paid by clients that load schemas eagerly: Claude Desktop/Cowork scheduled tasks, and any session with tool search off.

## Method and sources

| Source | What it gives | Caveat |
|---|---|---|
| `tool_invocations` table in `C:\dev\choda-deck\data\database\choda-deck.db` (opened read-only) | Every call through the stdio server, from every client: Claude Code in all 3 hubs (Butter, Ichiba and Mantu all set `CHODA_DATA_DIR=C:\dev\choda-deck\data`), Desktop scheduled tasks and Cowork. 61,010 rows, 2026-05-09 → today. | **Primary source.** Calls to the remote HTTP server (mcp.choda.dev) are not in it; transcripts show only 2 remote calls. |
| Claude Code transcripts `~/.claude/projects/**/*.jsonl` (tool_use entries, de-duplicated by id) | Calls from Claude Code sessions | Files go back only to **2026-09-30** (about 70 days), so the "90d" transcript column covers about 70 days. `~/.claude-ichiba/projects` is a junction to `~/.claude/projects` (same files, not counted twice). `~/.claude-mantu/projects` holds 6 transcripts with only common tools in them. |
| Desktop Cowork transcripts (`AppData/Roaming/Claude/local-agent-mode-sessions`) | Explains server calls that have no Claude Code transcript | Kept only until 2026-09-22. Server timestamps show the scheduled runs still happen: `backup_*` daily at 04:06 UTC, and `knowledge_get` / `knowledge_verify` in bulk on Mondays. |
| Reference scan | Whole-word name matches in `~/.claude/skills/**` (also reached through `~/.claude-ichiba/skills`, a junction), `~/.claude/commands`, `~/.claude/agents`, `~/.claude/CLAUDE.md`, `C:\dev\*\CLAUDE.md` and `.claude/` in every repo, the vault, `~/Documents/Claude/Scheduled/*/SKILL.md` (Desktop scheduled tasks), choda-deck-companion (git files), and choda-deck src, tests, scripts, docs and ADRs | choda-deck-companion talks to choda-deck through HTTP routes (`src/adapters/companion`), not through MCP tool names. Its only mentions of tool names are in `docs/reports`, so removing an MCP tool does not break the companion. |

The 3 tools that were already removed still show up in `tool_invocations` (`conversation_close`, `task_approve`, `task_reject`), which confirms the table records real traffic.

## Per-family tables

Notes on the columns:
- **Server calls** come from `tool_invocations`: 30d = since 2026-11-08, 90d = since 2026-09-09.
- **Transcript calls** count only Claude Code sessions.
- **Schema chars** is the JSON length of the tool's `tools/list` entry: name, description and inputSchema.
- In **Referenced by**, "deck src" means non-MCP choda-deck source that mentions the name, usually a comment or a domain service.

### ac_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `ac_check` | 2821 / 8931 | 2684 / 3243 | 2026-12-08 | 2339 | skills: choda-autopilot, choda-burn-backlog, choda-plan, choda-verify-ac, session-checkpoint, session-end; deck src x10 | **KEEP** | Most-called tool (8.9k/90d); core of verify-ac, autopilot, session-end. |
| `ac_review` | 141 / 602 | 126 / 219 | 2026-12-08 | 1082 | skills: choda-plan, choda-verify-ac; deck src x2 | **KEEP** | 602/90d; choda-plan, choda-verify-ac; also used by companion runs module domain code. |

### backup_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `backup_create` | 28 / 89 | 4 / 4 | 2026-12-08 | 374 | Desktop scheduled: daily-db-backup | **KEEP** | Daily Desktop scheduled task daily-db-backup (calls at 04:06 UTC every day). |
| `backup_list` | 48 / 167 | 0 / 0 | 2026-12-08 | 327 | none (docs/tests only) | **KEEP** | Same daily scheduled task; 0 calls from Claude Code, all from the scheduled run. |
| `backup_restore` | 0 / 0 | 0 / 0 | never | 598 | Desktop scheduled: daily-db-backup (only as "Do NOT attempt backup_restore") | **REMOVE** | 0 calls ever (since 2026-05-09). Dangerous: overwrites the live DB and exits the server. Make it a CLI command if still wanted. |

### cleanup_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `cleanup_artifacts` | 0 / 0 | 0 / 0 | never | 714 | none (docs/tests only) | **REMOVE** | 0 calls ever. Prunes queue-runner artifact dirs; the queue runner was removed (TASK-982, ADR-024 superseded). |
| `cleanup_worktree_orphans` | 0 / 0 | 0 / 0 | 2026-05-17 | 988 | deck src x1 | **REMOVE** | 4 calls ever, last 2026-05-17. One-off maintenance; better as a CLI command. |

### code_ref_* / touches_* / task_touches

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `code_ref_prefix` | 0 / 30 | 0 / 4 | 2026-10-11 | 696 | skills: session-checkpoint, session-end | **MERGE INTO touches_add** | 0 in 30d, last 2026-10-11 (one backfill burst). Only used as a lookup before code_ref_upsert in the optional reference-edge path of session-end/session-checkpoint. |
| `code_ref_upsert` | 0 / 53 | 0 / 4 | 2026-10-11 | 1240 | skills: session-checkpoint, session-end | **MERGE INTO touches_add** | 0 in 30d, last 2026-10-11. session_end now auto-derives modifies edges; only the optional reference-edge path uses it. Let touches_add take a path and upsert the code_ref itself. |
| `task_touches` | 6 / 175 | 6 / 24 | 2026-12-03 | 448 | skills: choda-task-focus, choda-verify-ac, session-start | **KEEP** | 175/90d (6 in 30d); choda-task-focus, choda-verify-ac, session-start. |
| `touches_add` | 0 / 68 | 0 / 4 | 2026-10-11 | 723 | skills: session-checkpoint, session-end, session-start | **KEEP (absorb code_ref_*)** | 0 in 30d, last 2026-10-11, but it is the one write for reference edges named by session-end/session-checkpoint/session-start. Keep one tool, drop the two-step. |

### conversation_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `conversation_add` | 129 / 545 | 127 / 221 | 2026-12-07 | 589 | skills: requirement-analysis; CLAUDE.md/commands: .claude; HTTP remote allowlist; deck src x1 | **KEEP** | 545/90d; remote-allowlisted (HTTP). |
| `conversation_decide` | 21 / 36 | 22 / 22 | 2026-11-27 | 1036 | CLAUDE.md/commands: .claude | **KEEP** | 36/90d; discovery loops. |
| `conversation_list` | 6 / 90 | 6 / 13 | 2026-11-27 | 542 | HTTP remote allowlist; deck src x2 | **KEEP** | 90/90d; remote-allowlisted. |
| `conversation_mark_read` | 0 / 0 | 0 / 0 | 2026-08-14 | 500 | none (docs/tests only) | **REMOVE** | 0 in 90d (12 ever, last 2026-08-14). conversation_read with `as` already marks every returned message read. |
| `conversation_open` | 32 / 99 | 31 / 41 | 2026-12-07 | 1273 | skills: requirement-analysis, research-inbox; CLAUDE.md/commands: .claude; HTTP remote allowlist; deck src x2 | **KEEP** | 99/90d; requirement-analysis, research-inbox; remote-allowlisted. |
| `conversation_poll` | 138 / 152 | 138 / 138 | 2026-11-27 | 520 | none (docs/tests only) | **UNSURE** | 152/90d but 136 of them on one day (2026-11-27, one loop); no skill names it. Keep unless the discovery loop stops using it. |
| `conversation_read` | 127 / 554 | 129 / 221 | 2026-12-07 | 561 | skills: choda-verify-ac, requirement-analysis; HTTP remote allowlist; deck src x2 | **KEEP** | 554/90d; remote-allowlisted. |
| `conversation_reopen` | 0 / 1 | 0 / 0 | 2026-11-07 | 750 | none (docs/tests only) | **REMOVE** | 1 call in 90d (19 ever, last 2026-11-07). One-shot repair for the pre-TASK-1621 sweep; the script annotate-1621-swept-conversations.mjs covers the history. |
| `conversation_signoff` | 31 / 35 | 33 / 33 | 2026-11-27 | 571 | none (docs/tests only) | **KEEP** | 35/90d; part of the decide protocol. |

### deploy_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `deploy_check` | 2 / 10 | 2 / 2 | 2026-11-29 | 964 | skills: ichiba-deploy | **KEEP** | 10/90d; ichiba-deploy skill (17 skill invocations). |
| `deploy_checks_list` | 0 / 9 | 0 / 0 | 2026-11-02 | 520 | skills: ichiba-deploy | **KEEP** | 9/90d; ichiba-deploy skill reads ticked items before starting. |

### feature_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `feature_link` | 48 / 108 | 49 / 54 | 2026-12-07 | 855 | skills: choda-plan | **KEEP** | 108/90d; choda-plan. |
| `feature_projection` | 0 / 2 | 0 / 0 | 2026-10-21 | 1040 | none (docs/tests only) | **REMOVE** | 2 calls in 90d (13 ever, last 2026-10-21); no skill, hook or command calls it; only a pilot doc and choda-deck CLAUDE.md mention it. |

### focus_board

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `focus_board` | 34 / 53 | 23 / 25 | 2026-12-08 | 582 | skills: choda-task-focus, next; CLAUDE.md/commands: choda-hub, choda-hub-ichiba; deck src x3 | **KEEP** | 53/90d; choda-task-focus, next, hub CLAUDE.md. |

### graph_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `graph_edges` | 47 / 106 | 46 / 49 | 2026-12-08 | 1227 | skills: choda-autopilot, session-end; deck src x1 | **KEEP** | 106/90d; choda-autopilot, session-end. |
| `graph_neighborhood` | 5 / 5 | 5 / 5 | 2026-12-08 | 1019 | deck src x1 | **UNSURE** | Added 2026-12-07 (5 calls). Overlaps graph_edges (depth 1 == graph_edges direction both). Re-check in 30 days; merge one into the other then. |

### inbox_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `inbox_add` | 294 / 739 | 284 / 309 | 2026-12-08 | 962 | skills: choda-autopilot, choda-burn-backlog, choda-knowledge-search, choda-task-focus, choda-watch, daily-digest, ichiba-deploy, ichiba-investigate, improve-loop; HTTP remote allowlist; deck src x12 | **KEEP** | 739/90d; 11 skills; remote-allowlisted. |
| `inbox_archive` | 81 / 280 | 81 / 118 | 2026-12-08 | 390 | skills: research-inbox; Desktop scheduled: 7 tasks (automation-rule-daily-inbox-triage, ...); deck src x1 | **KEEP** | 280/90d; research-inbox + Desktop triage tasks. |
| `inbox_convert` | 33 / 106 | 33 / 41 | 2026-12-07 | 796 | skills: choda-autopilot, choda-task-focus, requirement-analysis, research-inbox; Desktop scheduled: daily-inbox-triage; deck src x4 | **KEEP** | 106/90d; 5 skills. |
| `inbox_get` | 59 / 131 | 57 / 63 | 2026-12-08 | 328 | skills: requirement-analysis, research-inbox; HTTP remote allowlist; deck src x2 | **KEEP** | 131/90d; remote-allowlisted. |
| `inbox_list` | 309 / 1856 | 124 / 162 | 2026-12-08 | 966 | skills: choda-autopilot, choda-burn-backlog, choda-task-focus, improve-loop, research-inbox; Desktop scheduled: 6 tasks (automation-rule-daily-inbox-triage, ...); CLAUDE.md/commands: choda-hub, choda-hub-ichiba; HTTP remote allowlist; deck src x5 | **KEEP** | 1856/90d; remote-allowlisted. |
| `inbox_ready` | 0 / 0 | 0 / 0 | 2026-06-11 | 554 | Desktop scheduled: daily-inbox-triage; deck src x1 | **REMOVE** | 0 in 90d (7 ever, last 2026-06-11). Only the dormant Desktop scheduled task daily-inbox-triage names it. |
| `inbox_research` | 0 / 0 | 0 / 0 | 2026-06-10 | 541 | Desktop scheduled: 7 tasks (automation-rule-daily-inbox-triage, ...) | **REMOVE** | 0 in 90d (23 ever, last 2026-06-10). Named by 7 Desktop *-inbox-triage scheduled tasks that have not called it since June; research-inbox skill uses conversation_open instead. |
| `inbox_update` | 24 / 56 | 26 / 31 | 2026-12-08 | 479 | skills: research-inbox; Desktop scheduled: daily-inbox-triage | **KEEP** | 56/90d; research-inbox. |

### investigation_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `investigation_add_evidence` | 0 / 1 | 0 / 0 | 2026-10-29 | 1151 | skills: ichiba-investigate | **UNSURE** | 1 in 90d (last 2026-10-29). Whole family is used only by the ichiba-investigate skill, which had 0 invocations in the transcripts on disk (since 2026-09-30). |
| `investigation_add_hypothesis` | 0 / 0 | 0 / 0 | 2026-06-19 | 529 | skills: ichiba-investigate | **UNSURE** | 0 in 90d (last 2026-06-19); ichiba-investigate skill. |
| `investigation_get` | 0 / 0 | 0 / 0 | 2026-06-09 | 437 | none (docs/tests only) | **UNSURE** | 0 in 90d (1 ever); ichiba-investigate skill names the family. |
| `investigation_resolve` | 0 / 0 | 0 / 0 | 2026-06-19 | 755 | skills: ichiba-investigate | **UNSURE** | 0 in 90d (last 2026-06-19); ichiba-investigate skill. |
| `investigation_set_hypothesis_status` | 0 / 0 | 0 / 0 | 2026-06-19 | 592 | skills: ichiba-investigate | **UNSURE** | 0 in 90d (last 2026-06-19); ichiba-investigate skill. |
| `investigation_start` | 0 / 1 | 0 / 0 | 2026-10-29 | 668 | skills: ichiba-investigate | **UNSURE** | 1 in 90d (last 2026-10-29); ichiba-investigate skill. |

### knowledge_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `knowledge_context` | 1 / 1 | 1 / 1 | 2026-12-08 | 1040 | deck src x6 | **KEEP** | Added 2026-12-07 (TASK-3907); session_start serves it. Too new to judge. |
| `knowledge_create` | 198 / 589 | 194 / 251 | 2026-12-08 | 3929 | skills: choda-knowledge-search, choda-plan, choda-task-focus, harvest-knowledge, requirement-analysis; CLAUDE.md/commands: .claude; deck src x7 | **KEEP** | 589/90d; 6 skills. |
| `knowledge_delete` | 2 / 6 | 2 / 3 | 2026-12-05 | 410 | Desktop scheduled: weekly-knowledge-staleness-check | **KEEP** | 6/90d; weekly-knowledge-staleness-check scheduled task. Partly overlaps knowledge_supersede. |
| `knowledge_get` | 839 / 2178 | 28 / 38 | 2026-12-08 | 587 | skills: choda-knowledge-search, requirement-analysis; Desktop scheduled: weekly-knowledge-staleness-check; CLAUDE.md/commands: .claude, algorithms-lab; deck src x1 | **KEEP** | 2178/90d (mostly the Monday staleness-check scheduled run). |
| `knowledge_lint` | 3 / 3 | 3 / 3 | 2026-12-08 | 941 | deck src x4 | **KEEP** | Added 2026-12-07 (TASK-3909). Too new to judge. |
| `knowledge_list` | 65 / 207 | 50 / 60 | 2026-12-08 | 968 | skills: choda-knowledge-search, choda-plan, harvest-knowledge; CLAUDE.md/commands: .claude | **KEEP** | 207/90d; 3 skills. |
| `knowledge_register_existing` | 2 / 41 | 2 / 8 | 2026-11-12 | 1067 | deck src x1 | **KEEP** | 41/90d; ADR-025 decided to keep it for ADR backfill. |
| `knowledge_search` | 169 / 706 | 149 / 247 | 2026-12-08 | 1369 | skills: choda-knowledge-search, choda-plan, code-review, harvest-knowledge, ichiba-investigate, next, requirement-analysis, research-inbox; CLAUDE.md/commands: .claude; deck src x8 | **KEEP** | 706/90d; 10 skills. |
| `knowledge_served` | 0 / 0 | 0 / 0 | never | 457 | deck src x2 | **UNSURE** | 0 calls, but added 2026-12-07 (TASK-3910). Debug/inspection tool; re-check in 30 days, then hide or remove. |
| `knowledge_supersede` | 1 / 1 | 1 / 1 | 2026-12-08 | 900 | deck src x2 | **KEEP** | Added 2026-12-07 (TASK-3906). Too new to judge. |
| `knowledge_update` | 37 / 90 | 36 / 43 | 2026-12-08 | 1180 | skills: session-end; Desktop scheduled: weekly-knowledge-staleness-check; deck src x1 | **KEEP** | 90/90d; session-end, staleness check. |
| `knowledge_verify` | 66 / 291 | 0 / 0 | 2026-11-30 | 461 | Desktop scheduled: weekly-knowledge-staleness-check; deck src x1 | **KEEP** | 291/90d, all from the weekly-knowledge-staleness-check scheduled task (0 from Claude Code). |

### memory_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `memory_promote_to_knowledge` | 0 / 1 | 0 / 0 | 2026-09-12 | 1172 | skills: harvest-knowledge | **MERGE INTO knowledge_create** | 1 call in 90d (4 ever, last 2026-09-12). harvest-knowledge names it as the rare hop; knowledge_create with a `fromMemoryId` field would do the same. |
| `memory_recall` | 11 / 50 | 10 / 20 | 2026-12-07 | 1187 | deck src x2 | **KEEP** | 50/90d. Overlaps knowledge_search (ADR-023 keeps memory separate). |
| `memory_write` | 52 / 426 | 52 / 105 | 2026-12-03 | 1303 | skills: harvest-knowledge; deck src x3 | **KEEP** | 426/90d; harvest-knowledge. |

### project_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `project_add` | 6 / 28 | 4 / 5 | 2026-12-05 | 1081 | deck src x1 | **KEEP** | 28/90d; admin. |
| `project_context` | 9 / 27 | 9 / 10 | 2026-12-07 | 584 | CLAUDE.md/commands: .claude | **KEEP** | 27/90d; global CLAUDE.md names it. |
| `project_list` | 130 / 455 | 98 / 130 | 2026-12-08 | 561 | skills: choda-autopilot, choda-burn-backlog, choda-task-focus, daily-digest, harvest-knowledge, requirement-analysis, research-inbox, session-checkpoint, session-start; Desktop scheduled: daily-inbox-triage; CLAUDE.md/commands: choda-hub, choda-hub-ichiba; HTTP remote allowlist; deck src x2 | **KEEP** | 455/90d; 10 skills; remote-allowlisted. |
| `project_remove` | 0 / 1 | 0 / 0 | 2026-09-30 | 460 | none (docs/tests only) | **UNSURE** | 1 call in 90d (last 2026-09-30); no references. Rare admin action; hide rather than remove. |
| `project_update` | 4 / 7 | 4 / 4 | 2026-12-05 | 798 | none (docs/tests only) | **KEEP** | 7/90d; admin. |

### session_* (incl. session_event_*)

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `session_cancel` | 22 / 58 | 22 / 23 | 2026-12-08 | 939 | skills: choda-autopilot | **KEEP** | 58/90d; choda-autopilot. |
| `session_checkpoint` | 32 / 122 | 32 / 47 | 2026-12-05 | 987 | skills: requirement-analysis, session-checkpoint, session-start | **KEEP** | 122/90d; 3 skills. |
| `session_end` | 471 / 1353 | 445 / 515 | 2026-12-08 | 5273 | skills: choda-autopilot, choda-burn-backlog, choda-task-focus, harvest-knowledge, next, requirement-analysis, session-checkpoint, session-end; CLAUDE.md/commands: algorithms-lab; deck src x8 | **KEEP** | 1353/90d; biggest schema (5.3k chars) - trim the description instead. |
| `session_event_add` | 2 / 9 | 0 / 0 | 2026-12-03 | 894 | skills: session-checkpoint | **KEEP** | 9/90d; session-checkpoint skill. |
| `session_event_list` | 4 / 109 | 4 / 30 | 2026-11-27 | 693 | skills: harvest-knowledge; deck src x1 | **KEEP** | 109/90d; harvest-knowledge. |
| `session_list` | 209 / 1011 | 177 / 254 | 2026-12-08 | 758 | skills: choda-autopilot, choda-task-focus, harvest-knowledge, next, session-checkpoint, session-end | **KEEP** | 1011/90d; 7 skills. |
| `session_resume` | 0 / 2 | 0 / 0 | 2026-09-27 | 460 | none (docs/tests only) | **MERGE INTO session_list** | 2 calls in 90d (59 ever, last 2026-09-27). session_start already returns the last handoff; session_list(includeHandoff) covers the replay. Update mcp-rules.md + session_checkpoint description. |
| `session_start` | 502 / 1414 | 473 / 546 | 2026-12-08 | 1970 | skills: choda-autopilot, choda-burn-backlog, requirement-analysis, session-start; CLAUDE.md/commands: algorithms-lab; deck src x7 | **KEEP** | 1414/90d. |

### stats_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `stats_report` | 0 / 6 | 0 / 0 | 2026-10-12 | 715 | none (docs/tests only) | **REMOVE** | 6 in 90d, last 2026-10-12; no skill calls it. The data lives in tool_invocations; a CLI command (like `choda-deck activity`) is a better home. |

### task_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `task_context` | 621 / 1463 | 555 / 763 | 2026-12-08 | 567 | skills: choda-autopilot, choda-burn-backlog, choda-plan, choda-task-focus, choda-verify-ac, code-review, requirement-analysis, research-inbox, session-end, session-start; Desktop scheduled: 7 tasks (automation-rule-daily-inbox-triage, ...); CLAUDE.md/commands: .claude, choda-hub, choda-hub-ichiba; HTTP remote allowlist; deck src x4 | **KEEP** | 1463/90d; remote-allowlisted. |
| `task_create` | 776 / 1943 | 685 / 935 | 2026-12-08 | 1234 | skills: choda-burn-backlog, choda-plan, requirement-analysis, session-end; deck src x2 | **KEEP** | 1943/90d. |
| `task_list` | 420 / 1457 | 352 / 559 | 2026-12-08 | 1274 | skills: choda-burn-backlog, choda-plan, choda-task-focus, requirement-analysis, research-inbox; Desktop scheduled: 6 tasks (automation-rule-daily-inbox-triage, ...); CLAUDE.md/commands: .claude, choda-hub, choda-hub-ichiba; HTTP remote allowlist; deck src x2 | **KEEP** | 1457/90d; remote-allowlisted. |
| `task_update` | 1292 / 3916 | 1203 / 1694 | 2026-12-08 | 1488 | skills: choda-autopilot, choda-burn-backlog, choda-plan, choda-task-focus, choda-verify-ac, next, requirement-analysis, session-checkpoint, session-end, session-start; deck src x1 | **KEEP** | 3916/90d. |

### workspace_*

| Tool | Server calls 30d / 90d | Transcript calls 30d / since 09-30 | Last call | Schema chars | Referenced by | Verdict | Reason |
|---|---|---|---|---|---|---|---|
| `workspace_add` | 11 / 29 | 9 / 10 | 2026-12-05 | 681 | none (docs/tests only) | **KEEP** | 29/90d; admin. |
| `workspace_archive` | 1 / 4 | 1 / 1 | 2026-12-05 | 562 | none (docs/tests only) | **KEEP** | 4/90d; admin (hide candidate). |
| `workspace_list` | 9 / 36 | 9 / 11 | 2026-12-08 | 479 | skills: local-tunnel | **KEEP** | 36/90d; local-tunnel skill. |
| `workspace_update` | 1 / 8 | 1 / 1 | 2026-11-12 | 747 | none (docs/tests only) | **KEEP** | 8/90d; admin (hide candidate). |
## Recommendation lists

### Safe to remove now

These had 0 calls in the last 90 days, or one stray call, and nothing that runs depends on them. "Not referenced" means that every reference left is a ban such as "Do NOT call", a README row, a test, or an ADR.

| Tool | Calls 90d (ever) | Last call | Why it is safe |
|---|---|---|---|
| `cleanup_artifacts` | 0 (0) | never | It prunes artifact dirs of the queue runner, which was removed (TASK-982). |
| `backup_restore` | 0 (0) | never | The only reference is the daily-db-backup scheduled task, which says "Do NOT attempt backup_restore". It is the most dangerous tool on the list: it overwrites the live DB and exits the server. If a restore is still wanted, add a CLI command for it. |
| `cleanup_worktree_orphans` | 0 (4) | 2026-05-17 | No references. If still wanted, add a CLI command for it. |
| `conversation_mark_read` | 0 (12) | 2026-08-14 | `conversation_read` with `as` already marks messages read. |
| `inbox_research` | 0 (23) | 2026-06-10 | The 7 Desktop triage tasks only say "Do NOT call". `research-inbox` uses `conversation_open`. |
| `inbox_ready` | 0 (7) | 2026-06-11 | Same as `inbox_research`. |
| `conversation_reopen` | 1 (19) | 2026-11-07 | One-shot repair for the TASK-1621 sweep. |
| `feature_projection` | 2 (13) | 2026-10-21 | No skill, hook or command calls it. |
| `stats_report` | 6 (83) | 2026-10-12 | No skill calls it. The data is in `tool_invocations`, which this audit read directly. |

Together they are 9 tools and 6,400 schema characters.

### Merge candidates

| Merge | Calls 90d | Proposal |
|---|---|---|
| `code_ref_upsert` + `code_ref_prefix` → `touches_add` | 53 + 30 + 68, all before 2026-10-11, 0 in 30d | `session_end` derives `modifies` edges by itself now. The only manual path left is the optional `reference` edge, which takes 3 calls (prefix → upsert → touches_add). Let `touches_add` accept `{ taskId, path, symbol?, relation }` and upsert the code_ref itself. That drops 2 tools and 1,936 characters. |
| `memory_promote_to_knowledge` → `knowledge_create` | 1 (4 ever) | Add a `fromMemoryId` field to `knowledge_create`, which then tags the memory `promoted:<slug>`. Saves 1,172 characters, but `knowledge_create` is already the 2nd-largest schema, so keep the new field's description to 1 line. |
| `session_resume` → `session_list` / `session_start` | 2 (59 ever, last 2026-09-27) | `session_start` already returns the last handoff, and `session_list(includeHandoff=true)` gives the replay. |
| Later, re-check in 30 days: `graph_neighborhood` ↔ `graph_edges` | 5 / 106 | `graph_neighborhood` at depth 1 overlaps `graph_edges direction:"both"`. It is too new to judge (added 2026-12-07). |
| Later: `knowledge_delete` ↔ `knowledge_supersede` | 6 / 1 | `knowledge_supersede` says "supersede, never delete". If that becomes the rule, the staleness check can stop deleting. Keep both for now. |

### Keep, but hide from the default tool list

Current support: the server can filter only on the HTTP transport. `createInstrumentedServer(server, sink, toolAllowlist)` skips names outside the allowlist, but stdio passes `undefined`, so stdio gets every tool. Hiding on stdio needs a small change: an env var such as `CHODA_MCP_TOOLS=core` or `CHODA_MCP_HIDE=…` that feeds the same `toolAllowlist` parameter.

Two client-side options need no server change:
- Claude Desktop has per-tool toggles (`mcp-user-tool-toggles.json`).
- In Claude Code, the tools are deferred already.

Candidates for a "hidden unless asked" set:
- **Rare admin tools:** `project_remove` (1/90d), `project_update` (7), `workspace_archive` (4), `workspace_update` (8), `knowledge_register_existing` (41, kept by ADR-025).
- **Tools only scheduled runs use:** `backup_create`, `backup_list`, `knowledge_verify`. A Claude Code session almost never calls them (0-4 transcript calls).
- **Debug and inspection:** `knowledge_served` (0 calls, new), `conversation_poll`.
- **The `investigation_*` family (6 tools, 4,132 characters),** if Butter keeps it for `ichiba-investigate`. That skill had 0 invocations in the transcripts on disk, and the family made 2 calls in 90 days. Butter has to choose: keep it hidden, cut it to 2 tools (`investigation_write`, `investigation_get`), or remove the family together with that part of the skill.

## What removal would touch

| Tool(s) | choda-deck code | Tests | Skills / scheduled tasks / docs |
|---|---|---|---|
| `cleanup_artifacts` | `src/adapters/mcp/mcp-tools/cleanup-artifacts.ts`, its registration in `server-bootstrap.ts` | `mcp-tools/__tests__/cleanup-artifacts.test.ts` | `README.md` "Ops" row |
| `cleanup_worktree_orphans` | `mcp-tools/cleanup-tools.ts`, plus the comment in `core/domain/knowledge-service.ts` | `__tests__/cleanup-tools.test.ts` | `README.md` "Ops" row |
| `backup_restore` | `mcp-tools/backup-tools.ts` (keep create/list) | `__tests__/backup-tools.test.ts` (restore cases) | `README.md` "Backup" row; the "Do NOT" line in `Documents/Claude/Scheduled/daily-db-backup/SKILL.md` can stay |
| `stats_report` | `mcp-tools/stats-tools.ts` (keep `tool_invocations` and its repository, which the instrumented server writes to) | `__tests__/stats-tools.test.ts` | `README.md` "Ops" row, `CLAUDE.md` stdio-only list, 3 ADRs (history only) |
| `conversation_mark_read`, `conversation_reopen` | `mcp-tools/conversation-tools.ts`; `src/adapters/mcp/rules/mcp-rules.md` mentions reopen | none dedicated | `README.md`, `CLAUDE.md` stdio list, `docs/task-1621-swept-conversations.md`, `scripts/annotate-1621-swept-conversations.mjs` |
| `inbox_research`, `inbox_ready` | `mcp-tools/inbox-tools.ts`; `core/domain/lifecycle/inbox-lifecycle-service.ts` keeps the transitions | none dedicated | `README.md` lifecycle text (raw → researching → ready), 4 ADRs, the "Do NOT call" lines in 7 Desktop scheduled triage tasks |
| `feature_projection` | `mcp-tools/feature-projection-tools.ts`. Keep `feature-projection-builder.ts`: `feature-link.ts` and `core/domain/services/feature-projection.ts` import it. | none (the builder tests stay) | `README.md`, `CLAUDE.md`, `docs/pillar5-pilot-summary.md` |
| `code_ref_upsert`, `code_ref_prefix` (merge) | `mcp-tools/code-ref-tools.ts`; `knowledge-tools.ts` description of `knowledge_create` names `code_ref_upsert` | similarity fixture mentions it | skills `session-end` (§ reference edges, lines ~95-105), `session-checkpoint` (lines ~24, 60-62, 128-129) |
| `memory_promote_to_knowledge` (merge) | `mcp-tools/memory-promote-to-knowledge.ts` | `__tests__/memory-promote-to-knowledge.test.ts` | skill `harvest-knowledge` (§4, lines ~9, 29, 126-177) |
| `session_resume` (merge) | `mcp-tools/session-tools.ts`, `rules/mcp-rules.md` (§ "On session_resume"), `rules/mcp-rules-loader.ts`, and the `session_checkpoint` description, which points to `session_resume` | `rules/mcp-rules-loader.test.ts`, `__tests__/session-tools-rules.test.ts` | `README.md`, 1 ADR |
| `investigation_*` (if removed) | `mcp-tools/investigation-tools.ts`, `server-bootstrap.ts`, `core/domain/lifecycle/investigation-lifecycle-service.ts`, `repositories/investigation-repository.ts`, `investigation-types.ts`, `ontology.ts`, `schema.ts` (table stays) | none dedicated in `mcp-tools/__tests__` | skill `ichiba-investigate`, ADR-035, `README.md` |

No tool on the REMOVE or MERGE list is in the HTTP remote allowlist (`REMOTE_TOOL_SCOPING` in `src/adapters/mcp/remote-scope.ts`), so the remote surface does not change.

## Risks and notes

1. **Transcripts miss most of the scheduled traffic.**
   - `backup_list` (167/90d), `knowledge_verify` (291/90d) and most of `knowledge_get` (2,178/90d against 38 in transcripts) come from Desktop scheduled tasks (`daily-db-backup`, `weekly-knowledge-staleness-check`). Their transcripts are not kept after 2026-09-22.
   - Judging by transcripts alone would have wrongly marked them unused. Use `tool_invocations` as the source of truth.
2. **Transcript retention is about 70 days, not 90.** The "since 09-30" column undercounts. Server counts cover the full window.
3. **Removing `inbox_research` and `inbox_ready` leaves the `researching` and `ready` inbox statuses with no MCP way in.** Before removing them, check whether any rows still hold those statuses and whether the companion sets them over HTTP.
4. **The new knowledge tools were added on 2026-12-07** (TASK-3906..3910): `knowledge_context`, `knowledge_lint`, `knowledge_supersede`, `knowledge_served`, `graph_neighborhood`. One day of data proves nothing; re-run this audit in January before judging them.
5. **Schema weight sits in a few kept tools, not in the unused ones.**
   - The largest schemas are `session_end` (5,273 chars), `knowledge_create` (3,929), `ac_check` (2,339), `session_start` (1,970) and `task_update` (1,488). They make up 21% of all 71k characters.
   - Trimming those 5 descriptions saves about as much as removing all 9 REMOVE tools.
6. **A global instruction is out of date.** `~/.claude/CLAUDE.md` § "Conversation review" tells agents to pass `type/verdict/topConcern/asks/notes` to `conversation_add`. ADR-010 § Dropped says the TASK-920 reviewer fields were superseded by the 1,500-character free-text cap, and the current `conversation_add` description agrees. That section should be updated or removed.
7. **Scope.** Only the stdio server's `tool_invocations` was read. If the remote HTTP deployment (mcp.choda.dev) keeps its own table, its 10 allowlisted tools were not counted there. All 10 are heavily used locally anyway.

How the numbers were made: a Python pass over `tool_invocations` (read-only URI), the transcript JSONL tool_use blocks (names and timestamps only, no message text), and `tools/list` from a throw-away stdio server started with an empty temporary `CHODA_DATA_DIR` and no sync variables.
