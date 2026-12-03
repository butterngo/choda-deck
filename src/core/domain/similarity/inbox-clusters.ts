// TASK-3637 — inbox_list({ groupBy: 'cluster' }) groups open items into leader
// clusters so /research-inbox reads one investigation per cluster.
//
// Leader clustering, not single-linkage: items are walked in created_at order and
// an item joins the FIRST cluster whose leader (its oldest item) it matches —
// same normalized content, or embedding cosine >= SIMILARITY_THRESHOLD (TASK-3636).
// It is compared to the leader only, never to the other members, so a chain
// A~B~C cannot pull C into A's cluster when C is not like A. Union-find over all
// similar pairs chained 1,129 inbox items into one cluster (algo-tier7-laws, law 6).
// Items of different projects never share a cluster.

import type { InboxItem } from '../task-types'
import {
  cosineSimilarity,
  normalizeContent,
  SIMILARITY_THRESHOLD,
  type EmbeddingCache
} from './text-similarity'

export interface InboxCluster {
  leaderId: string
  members: InboxItem[]
}

/** Oldest first; the id breaks a created_at tie so the order is total. */
export function byCreatedAt(a: InboxItem, b: InboxItem): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}

/**
 * Leader clusters of `items`, in leader created_at order; members oldest first,
 * the leader being members[0]. Without a cache, or when embedding is unavailable
 * (noop provider), only exact normalized content groups items.
 */
export async function clusterInboxItems(
  items: InboxItem[],
  cache: EmbeddingCache | null,
  threshold: number = SIMILARITY_THRESHOLD
): Promise<InboxCluster[]> {
  const ordered = [...items].sort(byCreatedAt)
  const keys = ordered.map((item) => normalizeContent(item.content))
  const vectors =
    cache && ordered.length > 1 ? await cache.embedAll(ordered.map((i) => i.content)) : null

  const clusters: InboxCluster[] = []
  const leaderIndex: number[] = []
  ordered.forEach((item, i) => {
    const c = leaderIndex.findIndex((l) => {
      if (ordered[l].projectId !== item.projectId) return false
      if (keys[l] === keys[i]) return true
      return vectors !== null && cosineSimilarity(vectors[l], vectors[i]) >= threshold
    })
    if (c === -1) {
      leaderIndex.push(i)
      clusters.push({ leaderId: item.id, members: [item] })
    } else {
      clusters[c].members.push(item)
    }
  })
  return clusters
}
