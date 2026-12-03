---
type: feature
title: "Safe capture: grabbing a page never carries its credentials along"
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-11-07
lastVerifiedAt: 2026-11-07
anchorTaskId: TASK-3154
realizesTasks: ["TASK-3154"]
inWorkspaces: ["main"]
effortBand: M
status: planned
---

## Why this exists

Butter grabs network calls and screenshots from signed-in apps — customer systems, GitHub, cloud consoles — to debug them with Claude. Those pages carry login cookies, access tokens and sometimes a freshly issued secret right on screen. Today a capture keeps all of that word for word, stores it in the clear, and when cross-device sync is on, sends it to the shared server as part of a discussion thread.

A leaked token is someone else's access to a customer system. The person grabbing the page should never have to remember to strip secrets first: the system removes them before anything is written, and refuses to keep a picture of a page whose whole purpose is showing a secret, unless Butter explicitly says so.
