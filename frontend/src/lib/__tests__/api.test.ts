import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, clonePublicTopic, updateSource } from '../api'
import type { SourceRead } from '../../types/api'

describe('api client helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('sends PATCH /api/topics/:id/sources/:sourceId with JSON body and returns updated SourceRead', async () => {
    const updatedSource: SourceRead = {
      id: 42,
      url: 'https://example.com/rss.xml',
      type: 'rss',
      title: 'Flux renommé',
      is_private: true,
      etag: null,
      last_modified: null,
      last_fetched_at: null,
      last_error: 'HTTP 502',
      last_error_at: '2026-12-21T10:00:00Z',
    }

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(updatedSource), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await updateSource(7, 42, { title: 'Flux renommé', is_private: true })

    expect(result).toEqual(updatedSource)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/topics/7/sources/42',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ title: 'Flux renommé', is_private: true }),
      }),
    )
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
          last_error: null,
          last_error_at: null,
        },
      ],
    }

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(mockTopic), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await clonePublicTopic('veille/ia')

    expect(result).toEqual(mockTopic)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/public/veille%2Fia/clone')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{}')
  })

  it('throws ApiError with HTTP status on 401 or 404 responses when cloning', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })),
    )

    await expect(clonePublicTopic('veille-ia')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    })

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Public topic not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    await expect(clonePublicTopic('inconnu')).rejects.toBeInstanceOf(ApiError)
  })
})
