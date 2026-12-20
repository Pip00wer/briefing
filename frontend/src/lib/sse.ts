import { ApiError, buildApiUrl } from './api'
import type {
  SseCardEvent,
  SseDoneEvent,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
} from '../types/api'

export interface RawSseFrame {
  event: string
  data: string
}

export interface RefreshStreamHandlers {
  onStatus?: (payload: SseStatusEvent) => void
  onSourceDone?: (payload: SseSourceDoneEvent) => void
  onCard?: (payload: SseCardEvent) => void
  onDone?: (payload: SseDoneEvent) => void
  onError?: (payload: SseErrorEvent) => void
}

function parseBlock(block: string): RawSseFrame | null {
  const lines = block.split(/\r?\n/)
  let eventName = 'message'
  const dataLines: string[] = []

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue
    }
    const colonIdx = line.indexOf(':')
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }

    if (field === 'event') {
      eventName = value
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }

  if (dataLines.length === 0) {
    return null
  }

  return {
    event: eventName,
    data: dataLines.join('\n'),
  }
}

export async function consumeSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onFrame: (frame: RawSseFrame) => void,
): Promise<void> {
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const flushCompleteBlocks = () => {
    const normalized = buffer.replace(/\r\n/g, '\n')
    const parts = normalized.split('\n\n')
    buffer = parts.pop() ?? ''

    for (const part of parts) {
      if (!part.trim()) {
        continue
      }
      const frame = parseBlock(part)
      if (frame) {
        onFrame(frame)
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    buffer += decoder.decode(value, { stream: true })
    flushCompleteBlocks()
  }

  buffer += decoder.decode()
  flushCompleteBlocks()

  if (buffer.trim()) {
    const trailing = parseBlock(buffer.replace(/\r\n/g, '\n'))
    if (trailing) {
      onFrame(trailing)
    }
  }
}

export async function streamBriefingRefresh(
  topicId: number,
  handlers: RefreshStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(buildApiUrl(`/api/topics/${topicId}/briefing/refresh`), {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
    },
    signal,
  })

  if (!response.ok) {
    let message = `Erreur HTTP ${response.status}`
    try {
      const body = (await response.json()) as { detail?: unknown }
      if (typeof body.detail === 'string' && body.detail.trim()) {
        message = body.detail
      }
    } catch {
      // Ignore parse errors
    }
    throw new ApiError(response.status, message)
  }

  if (!response.body) {
    throw new Error('Flux SSE indisponible dans la réponse du serveur.')
  }

  const reader = response.body.getReader()
  await consumeSseStream(reader, (frame) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(frame.data)
    } catch {
      return
    }

    switch (frame.event) {
      case 'status':
        handlers.onStatus?.(parsed as SseStatusEvent)
        break
      case 'source_done':
        handlers.onSourceDone?.(parsed as SseSourceDoneEvent)
        break
      case 'card':
        handlers.onCard?.(parsed as SseCardEvent)
        break
      case 'done':
        handlers.onDone?.(parsed as SseDoneEvent)
        break
      case 'error':
        handlers.onError?.(parsed as SseErrorEvent)
        break
      default:
        break
    }
  })
}
