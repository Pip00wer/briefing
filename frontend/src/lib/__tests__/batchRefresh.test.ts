import { describe, expect, it } from 'vitest'
import {
  getRefreshableTopics,
  runSequentialTopicRefresh,
  type BatchRefreshProgress,
} from '../batchRefresh'
import type { TopicRead } from '../../types/api'

function makeTopic(id: number, name: string, sourceCount: number): TopicRead {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    is_public: false,
    source_count: sourceCount,
    created_at: '2026-12-21T10:00:00Z',
    theme_id: null,
    position: id,
    max_cards: 5,
  }
}

describe('getRefreshableTopics', () => {
  it('keeps only topics with at least one attached source', () => {
    const topics = [
      makeTopic(1, 'Vide', 0),
      makeTopic(2, 'Python', 2),
      makeTopic(3, 'IA', 1),
    ]
    expect(getRefreshableTopics(topics).map((t) => t.id)).toEqual([2, 3])
  })
})

describe('runSequentialTopicRefresh', () => {
  it('runs eligible topics sequentially and reports X/N progress', async () => {
    const topics = [
      makeTopic(1, 'Vide', 0),
      makeTopic(2, 'Python', 3),
      makeTopic(3, 'IA', 2),
    ]

    const timeline: string[] = []
    const progressSnapshots: BatchRefreshProgress[] = []

    const result = await runSequentialTopicRefresh(topics, {
      interTopicDelayMs: 0,
      onProgress: (progress) => progressSnapshots.push(progress),
      streamTopic: async (topicId, handlers) => {
        timeline.push(`start:${topicId}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
        handlers.onDone?.({
          skipped: topicId === 3,
          reason: topicId === 3 ? 'no_new_items' : undefined,
          briefing: null,
        })
        timeline.push(`end:${topicId}`)
      },
    })

    // Strictly sequential: topic 2 ends before topic 3 starts; topic 1 (0 sources) is skipped.
    expect(timeline).toEqual(['start:2', 'end:2', 'start:3', 'end:3'])
    expect(progressSnapshots.map((p) => `${p.current}/${p.total}:${p.currentTopicName}`)).toEqual([
      '1/2:Python',
      '2/2:IA',
    ])
    expect(result).toEqual({
      total: 2,
      processed: 2,
      updatedCount: 1,
      skippedCount: 1,
      errorCount: 0,
      aborted: false,
      errors: [],
    })
  })

  it('cancels cleanly when aborted mid-queue without starting remaining topics', async () => {
    const topics = [makeTopic(1, 'A', 1), makeTopic(2, 'B', 1), makeTopic(3, 'C', 1)]
    const controller = new AbortController()
    const started: number[] = []

    const result = await runSequentialTopicRefresh(topics, {
      signal: controller.signal,
      streamTopic: async (topicId, handlers) => {
        started.push(topicId)
        if (topicId === 1) {
          handlers.onDone?.({ skipped: false, briefing: null })
          controller.abort()
        }
      },
    })

    expect(started).toEqual([1])
    expect(result.aborted).toBe(true)
    expect(result.total).toBe(3)
    expect(result.processed).toBe(0)
  })

  it('aborts in-flight stream error cleanly and isolates per-topic failures', async () => {
    const topics = [makeTopic(1, 'Cassé', 1), makeTopic(2, 'Valide', 1)]
    const started: number[] = []

    const result = await runSequentialTopicRefresh(topics, {
      streamTopic: async (topicId, handlers) => {
        started.push(topicId)
        if (topicId === 1) {
          handlers.onError?.({ code: 'api_error', message: 'Quota dépassé' })
          return
        }
        handlers.onDone?.({ skipped: false, briefing: null })
      },
    })

    expect(started).toEqual([1, 2])
    expect(result).toEqual({
      total: 2,
      processed: 2,
      updatedCount: 1,
      skippedCount: 0,
      errorCount: 1,
      aborted: false,
      errors: ['Cassé : Quota dépassé'],
    })
  })

  it('pauses only after synthesized topics and aborts delay immediately on cancel', async () => {
    const topics = [
      makeTopic(1, 'Synthetise', 1),
      makeTopic(2, 'Inchange', 1),
      makeTopic(3, 'Dernier', 1),
    ]
    const timeline: string[] = []

    const res = await runSequentialTopicRefresh(topics, {
      interTopicDelayMs: 25,
      streamTopic: async (topicId, handlers) => {
        timeline.push(`topic:${topicId}`)
        handlers.onDone?.({
          skipped: topicId === 2,
          briefing: null,
        })
      },
    })
    expect(res.aborted).toBe(false)
    expect(timeline).toEqual(['topic:1', 'topic:2', 'topic:3'])

    const controller = new AbortController()
    const abortedTopics: number[] = []
    const start = Date.now()

    setTimeout(() => controller.abort(), 15)
    const abortedRes = await runSequentialTopicRefresh(
      [makeTopic(1, 'A', 1), makeTopic(2, 'B', 1)],
      {
        signal: controller.signal,
        interTopicDelayMs: 5000,
        streamTopic: async (topicId, handlers) => {
          abortedTopics.push(topicId)
          handlers.onDone?.({ skipped: false, briefing: null })
        },
      },
    )

    expect(abortedTopics).toEqual([1])
    expect(abortedRes.aborted).toBe(true)
    expect(Date.now() - start).toBeLessThan(1000)
  })
})
