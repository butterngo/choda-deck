---
type: gotcha
title: "Anything that maps a cwd to a workspace must accept the <cwd>.worktrees/<name> sibling, or autopilot runs are invisible"
projectId: choda-deck
scope: project
refs:
  - path: src/adapters/mcp/mcp-tools/workspace-resolver.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
  - path: scripts/hooks/file-edit-event.mjs
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
createdAt: 2026-10-25
lastVerifiedAt: 2026-10-26
affectedFeatureId: feature-session-lifecycle
---

**Trigger:** you write or change code that turns a working directory into a registered workspace: a hook, an MCP tool's `cwd` argument, or a CLI command. Or an autopilot run reports `WORKSPACE_RESOLUTION_FAILED` / `no-workspace-match`.

## Context

`/choda-autopilot` works in `<workspaceCwd>.worktrees/autopilot-<goal>`, for example `C:\dev\choda-deck.worktrees\autopilot-TASK-2731`. That path is a **sibling** of `C:\dev\choda-deck`, not a descendant, so a plain "cwd starts with workspace.cwd" check misses it. This went wrong twice in the same week:

- The edit hook (`scripts/hooks/file-edit-event.mjs`, fixed in TASK-2722) wrote no `file_modified` events for any autopilot run.
- The MCP resolver (`src/adapters/mcp/mcp-tools/workspace-resolver.ts`, fixed in TASK-2726) made `ac_check` and `session_start` fail from the run's worktree.

## Business rule

- A cwd equal to or under `<workspaceCwd>.worktrees/<name>` belongs to that workspace. Its checkout root, for repo-relative paths, is `<workspaceCwd>.worktrees/<name>`.
- The longest matching root wins, so `C:\dev\choda-deck-companion` (and its worktrees) never resolves to `main` at `C:\dev\choda-deck`.
- The bare `<workspaceCwd>.worktrees` folder is not a checkout and does not resolve.
- Compare case-insensitively, with `\` and `/` treated alike (Windows).

## Resolution

Reuse the existing helpers (`worktreeRootFor` / `matchedRootLength` in both files) rather than writing a third matcher. A rebuilt MCP server only takes effect after Claude Code restarts or `/mcp` reconnects.
