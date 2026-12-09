# Brain phase 2 — the ontology as data (TASK-3908)

- **Date:** 2026-12-07, run branch `autopilot/TASK-3904-2026-12-07`.
- **Store:** the copy of the live choda-tasks DB used since TASK-3905. The live file was not
  opened for writing.

## What shipped

- Two tables, seeded once on a DB that has none:
  - `ontology_types (name, kind, required_fields, description)`
  - `ontology_edges (from_type, edge_type, to_type)`
- Node types (12; the cap is enforced by `OntologyRepository.addType`):
  - `task`
  - the eight existing note types
  - the new entity types `tech`, `service` and `concept`
  - `workspace` is an *anchor*, outside the cap: edges may point at it, and nothing is
    written as one.
- Allowed triples (173 in all):
  - DEPENDS_ON: task → task
  - REALIZES: task → feature
  - IMPLEMENTS: task or code_ref → feature
  - ABOUT: prose note → feature, tech, service or concept
  - IN: note → workspace
  - GUARDS: gotcha → code_ref
  - PINS: feature, gotcha or decision → code_ref
  - USES_TECH: task, feature or service → tech
  - DECIDED_BY: task, feature, service or tech → decision
  - INTEGRATES_WITH: feature or service → service
  - SUPERSEDES: note → note
- Required fields: title and body for prose and entity notes, title for code_ref. Any field
  may be added as data, `structured.<key>` included.
- Enforcement:
  - `RelationshipRepository.add` refuses an edge whose endpoint types are not allowed. The
    error names the allowed targets.
  - `knowledge_create` refuses an unknown type or a missing required field.
  - An endpoint found in no table still passes: the write is not the place to refuse it, and
    knowledge_lint (TASK-3909) reports it.
- Migration:
  - It is the last one this needs: the `CHECK (type IN …)` on `knowledge_index` is dropped by
    rebuilding the table from its own definition, keeping every column, rowid and index.
  - On the copy, all 1,093 rows were identical before and after (rowid, slug, type, file,
    embedding hash), and knowledge-eval scores are unchanged (below).
- Interfaces:
  - The MCP `type` field takes any well-formed name; the ontology decides.
  - Frontmatter parsing accepts any `^[a-z][a-z_]{1,30}$` type.

## AC-1..3 — tests

`src/core/domain/embedding/__tests__/ontology.test.ts`:

- AC-1: a REALIZES edge from a task to a gotcha is rejected with "REALIZES from a task (TASK-1)
  must point at feature; trap is a gotcha". USES_TECH from a gotcha is rejected with "cannot
  have a USES_TECH edge at all".
- AC-2: a gotcha with an empty body, and a service missing a `structured.status` made
  required as data, are both rejected; no file is written.
- AC-3:
  - `addType('runbook', …)` plus one allowed triple is enough: a runbook note can then be
    created and linked, and the `knowledge_index` definition is byte-identical before and
    after.
  - The type-CHECK drop is idempotent and keeps rowids and indexes.

## AC-4 — every existing edge on the copy

`node dist/cli.cjs knowledge ontology` (read-only; it names only personal/jsp nodes and
counts the rest per org):

```
edges: 2666 current, 2649 with both endpoints known, 17 with an endpoint in no table
violations: 2
  2x feature IN feature
unresolved endpoints (passed; for knowledge_lint):
  - gotcha-cross-task-projection-signals-use-one-hop-blockedby-not-a-transitive-walk ABOUT feature-readtime-role-projection
  - companion-web-speaks-only-the-laptop-api-no-remote-oauth-in-the-browser ABOUT feature-companion-cockpit
  - companion-status-must-be-honest-never-render-fake-live-when-the-api-loop-is-down ABOUT feature-companion-cockpit
  - an-n-api-native-module-must-not-be-rebuilt-for-electron-only-a-v8-nan-one ABOUT feature-companion-cockpit
not named (orgs outside personal, jsp):
  employer-a: 5 edge(s)
  employer-b: 10 edge(s)
```

- **2 violations**, both `feature IN feature`, in another org's project (not named here).
  They are two sub-features filed under a parent feature with IN. Fixing them means either
  re-filing them under a workspace or adding `feature IN feature` to the ontology (a one-row
  data change). That is the owner's call, so the data was left as it is.
- **17 edges** have an endpoint in no table. They passed, and are handed to knowledge_lint
  (TASK-3909):
  - 4 are personal (listed above): gotchas whose note file was never registered.
  - 13 are other orgs (counted only).

## knowledge-eval after the migration (unchanged)

```
knowledge_search eval — depth 10, perturb none
class        n   recall@1  recall@5  MRR@10   top1 dist min/med/max   spread
(multihop MRR@10 is taken at the rank where the LAST expected note appears)
identifier  12   0.667     0.667     0.694    0.961/1.045/1.154   0.083
paraphrase  12   0.417     0.833     0.585    0.921/1.010/1.099   0.074
nonsense     6       -         -         -    1.146/1.199/1.259   0.055
multihop    12   0.458     0.917     0.364    0.671/0.888/1.068   0.229
update      11   0.545     0.909     0.667    0.810/1.012/1.108   0.139
```
