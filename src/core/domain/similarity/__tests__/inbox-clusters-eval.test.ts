// TASK-3637 — the 2026-12-03 duplicate fixture clustered with the real MiniLM
// model at SIMILARITY_THRESHOLD. Gated like text-similarity-eval.test.ts:
//   CHODA_EMBEDDING_EVAL=1 pnpm test src/core/domain/similarity
// Prints the clusters it gets, and the cosine between group leaders.

import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from 'vitest'
import { LocalEmbeddingProvider } from '../../embedding/local-embedding-provider'
import type { InboxItem } from '../../task-types'
import { clusterInboxItems } from '../inbox-clusters'
import { cosineSimilarity, EmbeddingCache } from '../text-similarity'

interface DuplicateGroupsFixture {
  groups: { members: { id: string; createdAt: string; content: string }[] }[]
}

const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'open-duplicate-groups-2026-12-03.json'), 'utf8')
) as DuplicateGroupsFixture

const EVAL = process.env.CHODA_EMBEDDING_EVAL === '1'

describe.skipIf(!EVAL)('TASK-3637 leader clusters of the duplicate fixture, real model', () => {
  it('keeps every exact-duplicate group inside a single cluster (prints the result)', async () => {
    const cache = new EmbeddingCache(async () => new LocalEmbeddingProvider())
    const items: InboxItem[] = fixture.groups.flatMap((g) =>
      g.members.map((m) => ({
        id: m.id,
        projectId: 'p',
        workspaceId: null,
        content: m.content,
        status: 'raw' as const,
        linkedTaskId: null,
        createdBy: null,
        createdAt: m.createdAt,
        updatedAt: m.createdAt
      }))
    )
    const clusters = await clusterInboxItems(items, cache)
    console.log(
      `clusters: ${clusters.length}\n` +
        clusters.map((c) => `${c.leaderId}: ${c.members.map((m) => m.id).join(' ')}`).join('\n')
    )
    const leaders = fixture.groups.map((g) => g.members[0].content)
    const vectors = (await cache.embedAll(leaders))!
    const cosines: number[] = []
    for (let i = 0; i < vectors.length; i++)
      for (let j = i + 1; j < vectors.length; j++)
        cosines.push(cosineSimilarity(vectors[i], vectors[j]))
    console.log(
      `leader-pair cosine min ${Math.min(...cosines).toFixed(3)} max ${Math.max(...cosines).toFixed(3)}`
    )
    for (const g of fixture.groups) {
      const homes = new Set(
        g.members.map((m) => clusters.findIndex((c) => c.members.some((x) => x.id === m.id)))
      )
      expect(homes.size).toBe(1)
    }
  }, 120_000)
})
