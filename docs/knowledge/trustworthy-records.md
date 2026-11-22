---
type: feature
title: "Trustworthy records: the system only says what actually happened"
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-11-07
lastVerifiedAt: 2026-11-07
anchorTaskId: TASK-3138
realizesTasks: ["TASK-3138"]
inWorkspaces: ["main"]
effortBand: S
status: planned
---

## Why this exists

Butter reads the system's records to decide what to trust: whether a note was checked recently, whether a discussion was really settled, which piece of work a session belongs to. Those records are only useful if they never claim something nobody did. Today several of them do — editing a note makes it look freshly reviewed, cancelling or tidying work quietly marks unrelated discussions as settled, and a work session can be opened against a place that does not exist and then fails every later check.

Each false record costs more than a missing one: it is believed, acted on, and the real state underneath is lost. This feature makes every automatic record either true or absent, so the dashboards, the autopilot and Butter can rely on what they read.
