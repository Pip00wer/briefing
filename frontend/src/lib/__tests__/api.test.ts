import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, clonePublicTopic } from '../api'

const originalFetch = globalThis.fetch

describe('clonePublicTopic', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('posts to /api/public/:slug/clone and returns the cloned topic detail', async () => {
    const mockTopic = {
      id: 42,
      name: 'Veille IA (copie)',
      slug: 'veille-ia-copie',
      is_public: false,
      source_count: 1,
      created_at: '2026-12-21T12:00:00Z',
      sources: [
        {
          id: 7,
          url: 'https://example.com/feed.xml',
          type: 'rss',
          title: 'Flux public',
          is_private: false,
          etag: null,
          last_modified: null,
          last_fetched_at: null,
        },
      ],
    }

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(mockTopic), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await clonePublicTopic('veille/ia')

    expect(result).toEqual(mockTopic)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/public/veille%2Fia/clone')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{}')
  })

  it('throws ApiError with HTTP status on 401 or 404 responses', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch

    await expect(clonePublicTopic('veille-ia')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    })

    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Public topic not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ) as unknown as typeof fetch

    await expect(clonePublicTopic('inconnu')).rejects.toBeInstanceOf(ApiError)
  })
})
