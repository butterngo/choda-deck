// TASK-3636 — the two checks that need the real MiniLM model. Gated like the
// knowledge eval (an explicit run, not the default suite): the default run must
// not depend on a ~23 MB model download. Run with
//   CHODA_EMBEDDING_EVAL=1 pnpm test src/core/domain/similarity
// It also prints the threshold sweep recorded in SIMILARITY_THRESHOLD's comment.

import * as fs from 'fs'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LocalEmbeddingProvider } from '../../embedding/local-embedding-provider'
import { SqliteTaskService } from '../../sqlite-task-service'
import { addInboxWithDedupe, type InboxAddedResult } from '../inbox-dedupe'
import {
  cosineSimilarity,
  EmbeddingCache,
  SIMILARITY_THRESHOLD,
  sweepSimilarity,
  type LabelledSimilarity
} from '../text-similarity'

interface PairsFixture {
  nonDuplicates: [string, string][]
  paraphrases: [string, string][]
}

const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'similarity-pairs.json'), 'utf8')
) as PairsFixture

const EVAL = process.env.CHODA_EMBEDDING_EVAL === '1'
const provider = new LocalEmbeddingProvider()
const cache = new EmbeddingCache(async () => provider)

async function similarityOf(a: string, b: string): Promise<number> {
  const [va, vb] = (await cache.embedAll([a, b]))!
  return cosineSimilarity(va, vb)
}

describe.skipIf(!EVAL)('TASK-3636 similarity on the real MiniLM model', () => {
  let svc: SqliteTaskService
  beforeAll(() => {
    svc = new SqliteTaskService(':memory:')
  })
  afterAll(() => svc.close())

  it('the fixture holds at least 30 labelled non-duplicate pairs', () => {
    expect(fixture.nonDuplicates.length).toBeGreaterThanOrEqual(30)
  })

  it('at most 1 labelled non-duplicate pair reaches the threshold (prints the sweep)', async () => {
    const labelled: (LabelledSimilarity & { a: string; b: string })[] = []
    for (const [a, b] of fixture.nonDuplicates) {
      labelled.push({ a, b, duplicate: false, similarity: await similarityOf(a, b) })
    }
    for (const [a, b] of fixture.paraphrases) {
      labelled.push({ a, b, duplicate: true, similarity: await similarityOf(a, b) })
    }
    const cuts = [0.5, 0.55, 0.6, 0.65, 0.7, 0.72, 0.75, 0.78, 0.8]
    const lines = sweepSimilarity(labelled, cuts)
    const sorted = [...labelled].sort((x, y) => y.similarity - x.similarity)
    console.log(
      sorted
        .map((p) => `${p.duplicate ? 'PARA' : 'NON '} ${p.similarity.toFixed(3)}  ${p.a} | ${p.b}`)
        .join('\n')
    )
    console.log(
      lines
        .map((l) => `cut ${l.cut.toFixed(2)}  FP ${l.falsePositives}  FN ${l.falseNegatives}`)
        .join('\n')
    )
    const falsePositives = labelled.filter(
      (p) => !p.duplicate && p.similarity >= SIMILARITY_THRESHOLD
    )
    expect(falsePositives.length).toBeLessThanOrEqual(1)
  }, 120_000)

  it("inbox_add with a paraphrase of an open task's title lists that task with kind 'task'", async () => {
    const task = await svc.createTask({
      projectId: 'p',
      title: 'Tasks filtered by label come back unfiltered'
    })
    const unrelated = await svc.createTask({
      projectId: 'p',
      title: 'Show the database file size on the settings page'
    })
    const result = (await addInboxWithDedupe(
      { projectId: 'p', content: 'task_list ignores the labels filter and returns every task' },
      { svc, cache }
    )) as InboxAddedResult
    const ids = result.similar.map((s) => s.id)
    expect(result.similar).toContainEqual(expect.objectContaining({ id: task.id, kind: 'task' }))
    expect(ids).not.toContain(unrelated.id)
  }, 120_000)
})
