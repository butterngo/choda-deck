// TASK-3637 — inbox_list({ groupBy: 'cluster' }) groups open items into leader
// clusters so /research-inbox reads one investigation per cluster.
//
// Exact normalized content only, no embedding similarity. Items are walked in
// created_at order; an item joins the cluster whose leader (its oldest item) has
// the same project and the same normalizeContent key, otherwise it leads a new one.
//
// Why no embeddings here: the 2026-12-03 open duplicates were 18 copies of one
// templated notice ("[monitor:…] run TASK-X waiting on you") that differ only by
// task id; MiniLM at SIMILARITY_THRESHOLD merged all 36 rows into one cluster.
// Per algo-tier7-laws law 7, the noisy notice is fixed at its source rather than
// by tuning a threshold. Embedding similarity stays in inbox_add (TASK-3636).
// Items of different projects never share a cluster.

import type { InboxItem } from '../task-types'
import { normalizeContent } from './text-similarity'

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
 * the leader being members[0]. Two items share a cluster only when they have the
 * same project and the same normalized content.
 */
export function clusterInboxItems(items: InboxItem[]): InboxCluster[] {
  const clusters: InboxCluster[] = []
  const byKey = new Map<string, InboxCluster>()
  for (const item of [...items].sort(byCreatedAt)) {
    const key = `${item.projectId ?? ''}\u0000${normalizeContent(item.content)}`
    const cluster = byKey.get(key)
    if (cluster) {
      cluster.members.push(item)
    } else {
      const created = { leaderId: item.id, members: [item] }
      byKey.set(key, created)
      clusters.push(created)
    }
  }
  return clusters
}
