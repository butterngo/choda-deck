---
type: decision
title: "ADR-006: Project vs Workspace — tách task ownership khỏi codebase"
projectId: choda-deck
scope: project
refs: []
createdAt: 2026-04-13
lastVerifiedAt: 2026-05-18
---

# ADR-006: Project vs Workspace — tách task ownership khỏi codebase

## Context

Hiện tại `projects.json` flat — mỗi entry = 1 terminal session + 1 task board. Nhưng thực tế:

- `work-project-a` là 1 project có tasks trong vault
- `work-project-a-be` (BE) và `work-project-a-fe` (FE) là 2 codebases thuộc project đó
- Tasks sống ở `work-project-a`, code sống ở `work-project-a-be` / `work-project-a-fe`

Flat structure không thể hiện được relationship này.

## Decision

Tách 2 concepts:

```mermaid
erDiagram
    Project ||--o{ Workspace : contains
    Project ||--o{ Task : owns

    Project {
        string id "work-project-a"
        string name "Automation Rule"
    }

    Workspace {
        string id "work-project-a-be"
        string label "BE"
        string cwd "code directory"
        string shell "claude.cmd"
    }

    Task {
        string id "TASK-130"
        string projectId "work-project-a"
    }
```

### Config schema (`projects.json`)

```json
{
  "contentRoot": "C:\\Users\\<user>\\vault",
  "projects": [
    {
      "id": "work-project-a",
      "name": "Automation Rule",
      "workspaces": [
        { "id": "work-project-a-be", "label": "BE", "cwd": "C:\\dev\\test\\work-project-a-be" },
        { "id": "work-project-a-fe", "label": "FE", "cwd": "C:\\dev\\test\\work-project-a-fe" }
      ]
    },
    {
      "id": "choda-deck",
      "name": "Choda Deck",
      "workspaces": [
        { "id": "choda-deck", "label": "Main", "cwd": "C:\\dev\\choda-deck" }
      ]
    }
  ]
}
```

### Content path derivation

All content paths derived from `contentRoot + projectId`:
- Tasks: `{contentRoot}/10-Projects/{projectId}/tasks/`
- Phases: `{contentRoot}/10-Projects/{projectId}/phases/`
- Docs: `{contentRoot}/10-Projects/{projectId}/docs/`
- Archive: `{contentRoot}/90-Archive/{projectId}/`

No per-project `taskPath` — PARA folder structure is convention, not config.

### Sidebar layout

```mermaid
flowchart TD
    subgraph Sidebar
        AR["work-project-a"]
        BE["  1  BE (work-project-a-be)"]
        FE["  2  FE (work-project-a-fe)"]
        CD["choda-deck"]
        CDM["  3  Main"]
    end

    AR --> BE
    AR --> FE
    CD --> CDM

    subgraph "Main Pane (khi chọn BE)"
        Tabs["[Terminal] [Tasks] [Roadmap] [Focus]"]
        Term["Terminal → cwd: work-project-a-be"]
        Board["Tasks → board: work-project-a tasks"]
    end

    BE --> Tabs
    Tabs --> Term
    Tabs --> Board
```

### Key rule: Tasks belong to Project, Terminal belongs to Workspace

| Concept | Tasks tab shows | Terminal opens at |
|---|---|---|
| Click "BE" under work-project-a | work-project-a tasks | `C:\dev\test\work-project-a-be` |
| Click "FE" under work-project-a | work-project-a tasks (same!) | `C:\dev\test\work-project-a-fe` |
| Click "Main" under choda-deck | choda-deck tasks | `C:\dev\choda-deck` |

Multiple workspaces share the same task board — vì tasks thuộc project, không thuộc workspace.

### Import flow

```mermaid
flowchart LR
    subgraph "work-project-a project"
        TaskPath["vault/.../work-project-a/tasks/*.md"]
        Board1["Board (shared)"]
    end

    subgraph "Workspaces"
        WE["BE terminal"]
        RW["FE terminal"]
    end

    TaskPath -->|import| Board1
    Board1 ---|"same board"| WE
    Board1 ---|"same board"| RW
```

Import dùng `contentRoot + projectId`, không phải `cwd` của workspace.

## Impact on existing code

| Component | Change |
|---|---|
| `projects.json` | New schema: project → workspaces[] |
| `src/main/index.ts` | Load new schema, map workspace → project for task queries |
| `Sidebar.tsx` | Tree view: project headers → workspace items |
| `KanbanBoard.tsx` | Query by `projectId` (từ workspace's parent project) |
| `TerminalView.tsx` | Spawn pty at workspace `cwd` (no change in logic) |
| `vault-importer.ts` | Import from `contentRoot + projectId`, not workspace `cwd` |
| `ViewRouter.tsx` | Pass both `project` and `workspace` to views |

## Trade-offs

- **More complex config** — nhưng phản ánh đúng reality
- **Shared board** — 2 workspaces cùng project nhìn cùng board. Nếu sau cần per-workspace filter → add filter, không redesign
- **Breaking change** — `projects.json` schema thay đổi, cần migrate existing config

## Alternatives considered

| Option | Rejected because |
|---|---|
| Flat with naming convention (`work-project-a/work-project-a-be`) | Không link được tasks → workspace |
| Tags/groups | Không thể hiện ownership (tasks thuộc group nào?) |
| Separate task-projects.json + workspace.json | Over-engineering cho 1 file config |

## Related

- [[ADR-002-multi-project-sidebar]]
- [[ADR-004-sqlite-task-management]]
- [[ADR-005-vault-import-sync]]
