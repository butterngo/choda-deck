---
type: gotcha
title: A gotcha without frontmatter refs never surfaces at edit time — the hook reads refs, not GUARDS edges
projectId: choda-deck
scope: project
refs:
  - path: scripts/hooks/file-edit-event.mjs
    commitSha: 49b8eca0ba8a983c933271c90fe2d2ab436c0c63
createdAt: 2026-10-25
lastVerifiedAt: 2026-11-30
affectedFeatureId: feature-knowledge-graph
---

**Trigger:** you write a gotcha and expect the agent to see it when it edits the file the gotcha is about. Or you add a GUARDS edge and expect that edge to make the gotcha surface.

## Context

The PostToolUse hook `scripts/hooks/file-edit-event.mjs` (TASK-2722) surfaces gotchas right after the agent edits a file. It does **not** use the knowledge graph:

- It lists `knowledge_index` rows of type `gotcha` under the workspace's own `docs/knowledge/`.
- It reads each file's frontmatter `refs[].path`.
- It surfaces a gotcha when a ref equals the edited file's repo-relative path. The match is exact, by file, never by directory prefix.

It surfaces each slug once per session and records a `gotcha_surfaced` observation.

GUARDS edges are not consulted. When this was built, 0 of 122 gotchas had one, while 88 of 122 already carried `refs`.

## Business rule

- A gotcha reaches the agent at edit time only if its `refs` name the exact file(s) it guards, as repo-relative paths with forward slashes.
- A gotcha filed under another workspace's `docs/knowledge/` never surfaces for this workspace, even when the path matches.
- The text arrives through PostToolUse `additionalContext`, so it lands on the model's next turn, after the first edit of the file. PreToolUse was not used because only the PostToolUse path is documented to reach the model.

## Resolution

When writing a gotcha, pass `refs` with every file it guards (`knowledge_create({ refs: [{ path }] })`). Whether this is worth keeping is evaluated on 2026-11-07 (INBOX-2353), by counting `gotcha_surfaced` events per session and per slug.
