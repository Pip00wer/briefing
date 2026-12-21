import { afterEach, describe, expect, it, vi } from 'vitest'
import { updateSource } from '../api'
import type { SourceRead } from '../../types/api'

describe('updateSource', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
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
})
