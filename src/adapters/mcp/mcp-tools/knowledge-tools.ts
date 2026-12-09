import type { InstrumentedServer } from '../instrumented-server'
import { KnowledgeDuplicateError } from '../../../core/domain/knowledge-service'
import { z } from 'zod'
import { textResponse } from './types'
import type { KnowledgeOperations } from '../../../core/domain/interfaces/knowledge-operations.interface'
import type { KnowledgeScope, KnowledgeType } from '../../../core/domain/knowledge-types'
import type { KnowledgeContextOperations } from '../../../core/domain/knowledge-context'
import type { KnowledgeLintOperations } from '../../../core/domain/knowledge-lint'

// TASK-3908 — note types are ontology data (ontology_types), so the schema takes
// any well-formed name and the service refuses an unknown one, listing the known.
const TYPE_FIELD = z
  .string()
  .regex(/^[a-z][a-z_]{1,30}$/)
  .describe(
    'Entry kind — an ontology note type: spike, decision, postmortem, learning, evaluation, feature, code_ref, gotcha, tech, service, concept (or one added to ontology_types)'
  )
const SCOPE_ENUM = ['project', 'cross'] as const
const EFFORT_BAND_ENUM = ['S', 'M', 'L', 'XL'] as const
const FEATURE_STATUS_ENUM = ['planned', 'in-progress', 'shipped', 'blocked'] as const

export const register = (
  server: InstrumentedServer,
  svc: KnowledgeOperations & Partial<KnowledgeContextOperations> & Partial<KnowledgeLintOperations>
): void => {
  server.registerTool(
    'knowledge_create',
    {
      description:
        'Create a knowledge entry. Original types (spike/decision/postmortem/learning/evaluation) capture findings/ADRs. First-class graph types (TASK-988): feature (a user-perceivable outcome — set structured.anchorTaskId/realizesTasks/inWorkspaces/effortBand/status), code_ref (a code anchor note — pair with the code_ref_upsert tool for the queryable identity row), gotcha (a concern — set structured.affectedFeatureId pointing at an existing feature slug). Entity types (TASK-3908): tech, service, concept. Types, the edges allowed between them and the required fields of each type (title and body for prose notes) are ontology data. Project-scope writes to <projectCwd>/docs/knowledge/<slug>.md and tracks staleness against refs[]. When workspaceId is provided, the file is written to <workspaceCwd>/docs/knowledge/<slug>.md instead (workspace must belong to projectId). Cross-scope writes to vault/30-Knowledge/<slug>.md (no staleness).',
      inputSchema: {
        projectId: z.string().describe('Project ID'),
        workspaceId: z
          .string()
          .optional()
          .describe(
            'Workspace ID — when set, file is written to <workspaceCwd>/docs/knowledge/. Workspace must belong to projectId.'
          ),
        type: TYPE_FIELD,
        scope: z.enum(SCOPE_ENUM).describe('project = code-coupled, cross = abstract concept'),
        title: z.string().describe('Human-readable title'),
        body: z.string().describe('Markdown body (no frontmatter — service adds it)'),
        refs: z
          .array(
            z.object({
              path: z.string().describe('Repo-relative file path'),
              commitSha: z
                .string()
                .optional()
                .describe(
                  'Pin SHA. Omit to auto-capture current HEAD (the call fails if git cannot resolve HEAD — it never writes an empty SHA).'
                )
            })
          )
          .optional()
          .describe('Code references for staleness tracking. Empty/omitted = no tracking.'),
        slug: z.string().optional().describe('Override auto-derived slug'),
        structured: z
          .object({
            anchorTaskId: z
              .string()
              .optional()
              .describe('feature: epic-shape task it was promoted from'),
            realizesTasks: z
              .array(z.string())
              .optional()
              .describe('feature: task ids that implement/modify it'),
            inWorkspaces: z.array(z.string()).optional().describe('feature: workspaces it touches'),
            effortBand: z
              .enum(EFFORT_BAND_ENUM)
              .optional()
              .describe('feature: S|M|L|XL band (NOT a day count)'),
            status: z
              .enum(FEATURE_STATUS_ENUM)
              .optional()
              .describe('feature: planned|in-progress|shipped|blocked'),
            affectedFeatureId: z
              .string()
              .optional()
              .describe('gotcha: slug of the feature this concern is about (must exist)'),
            guardsCodeRefs: z
              .array(z.string())
              .optional()
              .describe('gotcha: code_ref slugs it guards — session_start surfaces it (TASK-2341)'),
            rejectedOptions: z
              .array(z.string())
              .optional()
              .describe(
                'decision (MADR): options considered and rejected, one line each (TASK-3906)'
              )
          })
          .optional()
          .describe('Structured fields for feature / gotcha first-class types (TASK-988).'),
        allowDuplicate: z
          .boolean()
          .optional()
          .describe(
            'TASK-3909 — write even when a near-duplicate exists. Default false: a note that repeats an existing one is not written; the result names the existing slug to update or supersede instead.'
          )
      }
    },
    async ({
      projectId,
      workspaceId,
      type,
      scope,
      title,
      body,
      refs,
      slug,
      structured,
      allowDuplicate
    }) => {
      try {
        return textResponse(
          await svc.createKnowledge({
            projectId,
            workspaceId,
            type: type as KnowledgeType,
            scope: scope as KnowledgeScope,
            title,
            body,
            refs: refs ?? [],
            slug,
            structured,
            allowDuplicate
          })
        )
      } catch (err) {
        if (!(err instanceof KnowledgeDuplicateError)) throw err
        return textResponse({
          created: false,
          duplicateOf: err.existingSlug,
          match: err.match,
          proposal: err.message
        })
      }
    }
  )

  server.registerTool(
    'knowledge_register_existing',
    {
      description:
        'Register a pre-existing knowledge MD file into the index (does NOT create or modify the file). The file must already have valid frontmatter — type, title, projectId, scope, createdAt, lastVerifiedAt. Use this to ingest ADRs that live in a repo before choda-deck started indexing it (e.g. backfilling work-project-a-engine ADRs into an work-project-a workspace). Upserts on slug — re-running with the same file is a no-op.',
      inputSchema: {
        filePath: z.string().describe('Absolute path to the existing .md file'),
        projectId: z
          .string()
          .describe('Project ID — must match the frontmatter projectId on the file'),
        workspaceId: z
          .string()
          .optional()
          .describe(
            'Workspace ID — required when the file lives under a workspace cwd rather than the project cwd. Workspace must belong to projectId.'
          )
      }
    },
    async ({ filePath, projectId, workspaceId }) =>
      textResponse(await svc.registerExistingKnowledge({ filePath, projectId, workspaceId }))
  )

  server.registerTool(
    'knowledge_get',
    {
      description:
        'Read a knowledge entry by slug. Returns frontmatter + body + per-ref staleness (commits since pinned SHA). isStale=true if any ref has drifted; stalenessUnknown=true if the drift of some ref could not be counted (commitsSince -1 — unpinned ref or git unavailable), so isStale=false is not proof of fresh.',
      inputSchema: {
        slug: z.string().describe('Slug of the entry')
      }
    },
    async ({ slug }) => {
      const entry = await svc.getKnowledge(slug)
      if (!entry) return textResponse(`Knowledge ${slug} not found`)
      return textResponse(entry)
    }
  )

  server.registerTool(
    'knowledge_list',
    {
      description:
        'List knowledge entries from the index. Body not loaded — use knowledge_get for content. workspaceId="" filters to project-level entries only (workspace_id IS NULL).',
      inputSchema: {
        projectId: z.string().optional().describe('Filter by project'),
        workspaceId: z
          .string()
          .optional()
          .describe(
            'Filter by workspace. Pass empty string to match project-level only (workspace_id IS NULL); omit to return rows across all workspaces.'
          ),
        scope: z.enum(SCOPE_ENUM).optional().describe('Filter by scope'),
        type: TYPE_FIELD.optional()
      }
    },
    async ({ projectId, workspaceId, scope, type }) =>
      textResponse(
        await svc.listKnowledge({
          projectId,
          workspaceId: workspaceId === '' ? null : workspaceId,
          scope: scope as KnowledgeScope | undefined,
          type: type as KnowledgeType | undefined
        })
      )
  )

  server.registerTool(
    'knowledge_update',
    {
      description:
        'Edit a knowledge entry — replace body and/or refs. A body-only edit keeps the existing ref pins and lastVerifiedAt — an edit is not a verification. Only knowledge_verify, or passing refs here, moves pins and lastVerifiedAt. At least one of body/refs must be provided. Frontmatter fields (title, type, scope) are immutable — delete + re-create to change them.',
      inputSchema: {
        slug: z.string().describe('Slug of the entry to update'),
        body: z
          .string()
          .optional()
          .describe('New markdown body (no frontmatter). Omit to keep existing.'),
        refs: z
          .array(
            z.object({
              path: z.string().describe('Repo-relative file path'),
              commitSha: z
                .string()
                .optional()
                .describe(
                  'Pin SHA. Omit to auto-capture current HEAD (the call fails if git cannot resolve HEAD — it never writes an empty SHA).'
                )
            })
          )
          .optional()
          .describe('Replace refs[]. Omit to re-pin existing refs to HEAD.')
      }
    },
    async ({ slug, body, refs }) => textResponse(await svc.updateKnowledge({ slug, body, refs }))
  )

  server.registerTool(
    'knowledge_verify',
    {
      description:
        'Mark a knowledge entry as verified. Re-pins each ref to current HEAD SHA, updates lastVerifiedAt, regenerates INDEX.md. Use after manually re-reading the note against current code.',
      inputSchema: {
        slug: z.string().describe('Slug of the entry')
      }
    },
    async ({ slug }) => textResponse(await svc.verifyKnowledge(slug))
  )

  server.registerTool(
    'knowledge_delete',
    {
      description:
        'Delete a knowledge entry — removes the MD file, the index row, and regenerates INDEX.md. Throws if slug not found.',
      inputSchema: {
        slug: z.string().describe('Slug of the entry to delete')
      }
    },
    async ({ slug }) => textResponse(await svc.deleteKnowledge(slug))
  )

  server.registerTool(
    'knowledge_search',
    {
      description:
        'Semantic search over knowledge entries. Embeds the query with the active provider and ranks rows by vector distance. projectId/type/scope narrow the search before the top-K cut. Returns enabled=false (with reason) when sqlite-vec or embedding deps are not installed; entries created since the last embed pass may be missing from results.',
      inputSchema: {
        query: z.string().describe('Natural-language query'),
        topK: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Max results (default 5, max 50)'),
        projectId: z.string().optional().describe('Only entries of this project'),
        type: TYPE_FIELD.optional(),
        scope: z.enum(SCOPE_ENUM).optional().describe('Only entries of this scope'),
        includeHistory: z
          .boolean()
          .optional()
          .describe(
            'Also return notes replaced by a newer one (SUPERSEDES). Default false: a superseded note never takes one of the first 5 places (TASK-3906).'
          )
      }
    },
    async ({ query, topK, projectId, type, scope, includeHistory }) =>
      textResponse(
        await svc.searchKnowledge(query, topK ?? 5, {
          projectId,
          type: type as KnowledgeType | undefined,
          scope,
          includeHistory
        })
      )
  )

  server.registerTool(
    'knowledge_supersede',
    {
      description:
        'Record that one knowledge entry replaces another (TASK-3906). Supersede, never delete: writes a SUPERSEDES edge newSlug → oldSlug stamped with valid_from and source, ends the other outgoing edges of the old entry (valid_to), and sets status: superseded + supersededBy on the old file, keeping its text. knowledge_search then never ranks the old entry in the first 5 places unless includeHistory is true.',
      inputSchema: {
        newSlug: z.string().describe('The current entry'),
        oldSlug: z.string().describe('The entry it replaces'),
        source: z
          .enum(['session', 'task', 'user'])
          .optional()
          .describe('Who/what decided it (default user)')
      }
    },
    async ({ newSlug, oldSlug, source }) =>
      textResponse(await svc.supersedeKnowledge({ newSlug, oldSlug, source: source ?? 'user' }))
  )

  const lintSvc = svc.lintKnowledge?.bind(svc)
  if (lintSvc) {
    server.registerTool(
      'knowledge_lint',
      {
        description:
          'Report what in the knowledge store needs a human (TASK-3909). Report only: never edits, deletes or writes. Lists stale notes (a ref has commits since its pin), orphans (no edges), notes missing a field the ontology requires or whose file is gone, dangling edges, near-duplicate pairs, and same-subject decision pairs that may contradict (judge.candidates; verdict unjudged when no model judge is configured: read both and decide). Runs only when called.',
        inputSchema: {
          projectId: z.string().optional().describe('One project (default: all)'),
          skipStale: z
            .boolean()
            .optional()
            .describe('Skip the staleness check, which runs git once per ref'),
          listLimit: z
            .number()
            .int()
            .min(1)
            .max(1000)
            .optional()
            .describe('Cap each list (default 200)')
        }
      },
      async ({ projectId, skipStale, listLimit }) =>
        textResponse(await lintSvc({ projectId, skipStale, listLimit }))
    )
  }

  const contextSvc = svc.getKnowledgeContext?.bind(svc)
  if (contextSvc) {
    server.registerTool(
      'knowledge_context',
      {
        description:
          'The few knowledge notes that matter for a task or a set of files (TASK-3907): notes the task cites, gotchas guarding or citing the files in scope, gotchas about the feature the task realizes, and confident search matches on the task text. Ranked, gated by a relevance threshold and cut to a ~1.5k-token budget. Returns items: [] with a reason when nothing is relevant — then do not go looking for knowledge. Superseded notes never appear.',
        inputSchema: {
          taskId: z.string().optional().describe('Task the agent is starting'),
          files: z
            .array(z.string())
            .optional()
            .describe('Repo-relative files in scope (with or without a task)'),
          projectId: z.string().optional().describe('Project (default: the task project)'),
          sessionId: z
            .string()
            .optional()
            .describe('Active session: what is served is logged to it (TASK-3910)')
        }
      },
      async ({ taskId, files, projectId, sessionId }) => {
        if (!taskId && (!files || files.length === 0)) {
          return textResponse('knowledge_context needs a taskId or files')
        }
        return textResponse(await contextSvc({ taskId, files, projectId, sessionId }))
      }
    )
  }

  const servedSvc = svc.getServedKnowledge?.bind(svc)
  if (servedSvc) {
    server.registerTool(
      'knowledge_served',
      {
        description:
          'What knowledge_context (and session_start) served to a session, in order, with score and reasons (TASK-3910). A row with slug null means nothing was relevant; note says why.',
        inputSchema: { sessionId: z.string().describe('Session ID') }
      },
      async ({ sessionId }) => textResponse(await servedSvc(sessionId))
    )
  }
}
