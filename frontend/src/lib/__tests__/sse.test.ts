import { describe, expect, it } from 'vitest'
import { consumeSseStream, type RawSseFrame } from '../sse'

function makeChunkedStream(chunks: string[]): ReadableStreamDefaultReader<Uint8Array> {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return stream.getReader()
}

describe('consumeSseStream', () => {
  it('parses frames split across arbitrary chunk boundaries', async () => {
    const reader = makeChunkedStream([
      'event: status\ndata: {"stage":"col',
      'lecting","message":"Collecte..."}\n\nevent: source_',
      'done\ndata: {"source_id":1,"status":"ok"}\r\n\r\n',
      ': heartbeat comment\n\n',
      'event: done\ndata: {"skipped":false}\n\n',
    ])

    const frames: RawSseFrame[] = []
    await consumeSseStream(reader, (frame) => frames.push(frame))

    expect(frames).toEqual([
      { event: 'status', data: '{"stage":"collecting","message":"Collecte..."}' },
      { event: 'source_done', data: '{"source_id":1,"status":"ok"}' },
      { event: 'done', data: '{"skipped":false}' },
    ])
  })

  it('flushes trailing frame without double newline at EOF', async () => {
    const reader = makeChunkedStream(['event: error\ndata: {"code":"gemini","message":"Oups"}'])
    const frames: RawSseFrame[] = []
    await consumeSseStream(reader, (frame) => frames.push(frame))
    expect(frames).toEqual([{ event: 'error', data: '{"code":"gemini","message":"Oups"}' }])
  })
})
