---
type: gotcha
title: A meeting note reaches the assistant only after a reviewed save — drafting writes nothing
projectId: choda-deck
scope: project
refs:
  - path: src/adapters/companion/meeting-files.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
  - path: src/adapters/companion/assistant-read-services.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
  - path: src/adapters/companion/meeting-note.ts
    commitSha: 85b52a3e5355a9f6a1f5b5ae3f6b8aeaddb1eae3
createdAt: 2026-10-25
lastVerifiedAt: 2026-10-26
affectedFeatureId: companion-assistant
---

**Trigger:** you change the meeting note draft or save flow, or the assistant's `get_meeting` answers from the transcript when you expected the note's decisions.

## Context

The chat assistant's `get_meeting` tool reads `<artifactsDir>/meetings/<id>/note.json` when it exists, and falls back to the transcript otherwise (`src/adapters/companion/assistant-read-services.ts`). There are two ways a note could reach that file, and only one is allowed.

## Business rule

- **Drafting writes nothing.** `POST /meetings/:id/note/draft` returns the draft and leaves every file in the meeting directory unchanged. This is TASK-1992 AC-10, and a sha256 test guards it (`meeting-note.test.ts`, "AC-10 — drafting writes nothing"). An unreviewed draft can contain decisions nobody agreed to, and the assistant would report them as fact.
- **Only a reviewed save stores the note.** `PUT /meetings/:id/files` takes an optional `note` (an object with a `decisions` array). After the vault and repo files are written, the adapter keeps it as `note.json` beside `meta.json` (`meeting-files.ts`, `NOTE_FILE`). A refused save (409) stores nothing.
- The web sends `note` only with a **Save note** whose draft has `decisions` (`MeetingSave.tsx`).

## Resolution

Decided 2026-10-24 during goal TASK-2731 (TASK-2734, decision option 2; Butter delegated the choice). The other options were rejected: persisting every draft breaks TASK-1992 AC-10, and reading only the transcript loses the reviewed decisions. A meeting saved before 0.22.13 has no `note.json` until its note is saved again.
