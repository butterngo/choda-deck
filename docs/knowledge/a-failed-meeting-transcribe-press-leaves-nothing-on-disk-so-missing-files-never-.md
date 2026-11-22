---
type: learning
title: A failed meeting-transcribe press leaves nothing on disk, so missing files never prove it did not run
projectId: choda-deck
scope: project
refs:
  - path: src/adapters/companion/meeting-transcribe.ts
    commitSha: 5eb9f191f52a7b2e291b0a1e022a6de9c7476ca1
createdAt: 2026-11-05
lastVerifiedAt: 2026-11-16
---

## Trigger

Butter reports a meeting transcript "taking forever", and the meeting folder
(`data/artifacts/meetings/<id>/`) holds only the audio and `meta.json` — no
`transcript.json`, no `clean-*.json`, no `rejected-*.json`.

## Context

`POST /meetings/:id/transcribe` (`src/adapters/companion/meeting-transcribe.ts`)
writes to disk only on success (`clean-<track>.json`, `transcript.json`) or on a
physics-check rejection (`rejected-*.json`). Any Azure HTTP error becomes a 502
with nothing written, so a failed press looks exactly like a press that never
happened.

The two servers are easy to confuse:

- The **Choda Companion** app that the UI calls listens on the port in
  `data/companion-port.txt` (PID is in the same file) and does not log to a file.
- `data/logs/companion-server.log` belongs to a separate `dist/companion-server.cjs`
  on port 7338. Its silence says nothing about the app.

Observed 2026-11-05 on m-mw2zn1hr-4fza13: the folder stayed empty for 47 minutes
after the press. Re-running the same call returned 200 in 59 s for 37 minutes of
audio, which is normal (a comparable meeting on 2026-11-03 took about 3 minutes
end to end).

## Business rule

An empty meeting folder is not evidence of a slow job. Before calling
transcription "slow", prove that a request is actually in flight.

## Resolution

1. Read the PID from `data/companion-port.txt`. Check its established :443
   connections (`Get-NetTCPConnection -OwningProcess <pid> -State Established`).
   If there are none, no Azure request is in flight.
2. Reproduce with
   `curl -X POST -H "x-choda-bridge-token: $(cat data/bridge-token.txt)" http://127.0.0.1:<port>/meetings/<id>/transcribe`.
   The response body names the real failure, for example
   `{error:'transcription failed', detail:'mic: HTTP 401 …'}`.
3. If it recurs from the UI, capture the `/transcribe` request's status in
   DevTools → Network. The app keeps no log that would show it afterwards.
