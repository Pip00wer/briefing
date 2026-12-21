import { streamBriefingRefresh, type RefreshStreamHandlers } from './sse'
import type {
  SseCardEvent,
  SseDoneEvent,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  TopicRead,
} from '../types/api'

export interface BatchRefreshProgress {
  current: number
  total: number
  currentTopicId: number
  currentTopicName: string
  updatedCount: number
  skippedCount: number
  errorCount: number
}

export interface BatchRefreshResult {
  total: number
  processed: number
  updatedCount: number
  skippedCount: number
  errorCount: number
  aborted: boolean
  errors: string[]
}

export type StreamTopicFn = (
  topicId: number,
  handlers: RefreshStreamHandlers,
  signal?: AbortSignal,
) => Promise<void>

export interface RunSequentialTopicRefreshOptions {
  signal?: AbortSignal
  streamTopic?: StreamTopicFn
  onProgress?: (progress: BatchRefreshProgress) => void
  onTopicStart?: (topic: TopicRead, index: number, total: number) => void
  onStatus?: (topicId: number, payload: SseStatusEvent) => void
  onSourceDone?: (topicId: number, payload: SseSourceDoneEvent) => void
  onCard?: (topicId: number, payload: SseCardEvent) => void
  onDone?: (topicId: number, payload: SseDoneEvent) => void
  onError?: (topicId: number, payload: SseErrorEvent) => void
  onTopicFinish?: (topic: TopicRead) => void | Promise<void>
}

export function getRefreshableTopics(topics: TopicRead[]): TopicRead[] {
  return topics.filter((topic) => topic.source_count > 0)
}

export async function runSequentialTopicRefresh(
  topics: TopicRead[],
  options: RunSequentialTopicRefreshOptions = {},
): Promise<BatchRefreshResult> {
  const queue = getRefreshableTopics(topics)
  const streamTopic = options.streamTopic ?? streamBriefingRefresh
  const { signal } = options

  let processed = 0
  let updatedCount = 0
  let skippedCount = 0
  let errorCount = 0
  let aborted = false
  const errors: string[] = []

  for (let i = 0; i < queue.length; i += 1) {
    if (signal?.aborted) {
      aborted = true
      break
    }

    const topic = queue[i]
    options.onTopicStart?.(topic, i, queue.length)
    options.onProgress?.({
      current: i + 1,
      total: queue.length,
      currentTopicId: topic.id,
      currentTopicName: topic.name,
      updatedCount,
      skippedCount,
      errorCount,
    })

    let topicHadError = false
    let topicSkipped = false
    let topicDoneReceived = false

    try {
      await streamTopic(
        topic.id,
        {
          onStatus: (payload) => options.onStatus?.(topic.id, payload),
          onSourceDone: (payload) => options.onSourceDone?.(topic.id, payload),
          onCard: (payload) => options.onCard?.(topic.id, payload),
          onDone: (payload) => {
            topicDoneReceived = true
            topicSkipped = payload.skipped
            options.onDone?.(topic.id, payload)
          },
          onError: (payload) => {
            topicHadError = true
            errors.push(`${topic.name} : ${payload.message}`)
            options.onError?.(topic.id, payload)
          },
        },
        signal,
      )
    } catch (err) {
      if (signal?.aborted) {
        aborted = true
        break
      }
      topicHadError = true
      const message = err instanceof Error ? err.message : 'Erreur réseau durant le streaming SSE.'
      errors.push(`${topic.name} : ${message}`)
    }

    if (signal?.aborted) {
      aborted = true
      break
    }

    processed += 1
    if (topicHadError) {
      errorCount += 1
    } else if (!topicDoneReceived || topicSkipped) {
      skippedCount += 1
    } else {
      updatedCount += 1
    }

    await options.onTopicFinish?.(topic)
  }

  return {
    total: queue.length,
    processed,
    updatedCount,
    skippedCount,
    errorCount,
    aborted,
    errors,
  }
}
