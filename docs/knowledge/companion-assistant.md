---
type: feature
title: "Companion assistant: ask questions about your own work data"
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-10-24
lastVerifiedAt: 2026-10-24
anchorTaskId: TASK-2731
realizesTasks: ["TASK-2731"]
inWorkspaces: ["main","choda-deck-companion"]
effortBand: L
status: planned
---

## Why this exists

Butter keeps their work spread across tasks, inbox items, meetings, run reports, conversations and personal notes. Answering a plain question — what servers a client project uses, what a meeting decided, how far the current goal has got — means opening several screens or starting a full coding session. The assistant answers those questions in one place: Butter picks a model, asks in their own words, and gets an answer that names where it came from, how many lookups it took and what it cost. It only reads; it never changes anything. Without it, every such question costs minutes of manual searching, and summaries are not written because asking for one is too much effort.

## Scope (v1)

- Read-only lookups across all projects; chat history kept on this machine only.
- Sensitive infrastructure details are masked before anything leaves the machine.
- Each answer shows its steps and token use; each chat has a token budget.
- Not in v1: streaming answers, deleting chats, making changes, predicting dates.

Discovery: docs/reports/companion-chat-assistant-discovery.md
