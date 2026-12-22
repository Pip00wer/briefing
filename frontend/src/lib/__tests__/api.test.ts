import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  clonePublicTheme,
  clonePublicTopic,
  createTheme,
  createThemeFromTopics,
  deleteTheme,
  getModelsOverview,
  getPublicThemeBriefing,
  getTheme,
  listThemes,
  moveTopic,
  reorderThemes,
  reorderTopics,
  resetModelSelection,
  updateModelLimits,
  updateModelSelection,
  updateSource,
  updateTheme,
} from '../api'
import type { AIModelsOverviewRead, SourceRead, ThemeRead } from '../../types/api'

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

  it('calls /api/models endpoints for overview, selection, reset, and limits', async () => {
    const overview: AIModelsOverviewRead = {
      primary_model: 'gemini-2.5-flash',
      fallback_model: 'gemini-2.5-flash-lite',
      configured_primary_model: null,
      configured_fallback_model: null,
      env_primary_model: 'gemini-2.5-flash',
      env_fallback_model: 'gemini-2.5-flash-lite',
      list_source: 'api',
      notice: null,
      fetched_at: '2026-12-21T16:00:00Z',
      models: [],
    }

    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(overview), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(getModelsOverview(true)).resolves.toEqual(overview)
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/models?refresh=true', expect.any(Object))

    await updateModelSelection({ primary_model: 'gemini-2.5-pro', fallback_model: null })
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/models/selection',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ primary_model: 'gemini-2.5-pro', fallback_model: null }),
      }),
    )

    await updateModelLimits('gemini-2.5-pro', {
      rpm_limit: 5,
      tpm_limit: 250000,
      rpd_limit: 100,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/api/models/gemini-2.5-pro/limits',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ rpm_limit: 5, tpm_limit: 250000, rpd_limit: 100 }),
      }),
    )

    await resetModelSelection()
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      '/api/models/selection',
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('calls /api/themes, reorder, and public theme endpoints with expected methods and payloads', async () => {
    const sampleTheme: ThemeRead = {
      id: 10,
      name: 'Actualité politique',
      slug: 'actualite-politique',
      is_public: true,
      position: 0,
      created_at: '2026-12-22T10:00:00Z',
      topic_count: 0,
      topics: [],
    }

    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(
        new Response(JSON.stringify(sampleTheme), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await listThemes()
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/themes', expect.any(Object))

    await createTheme({ name: 'Actualité politique', is_public: false })
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/themes',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Actualité politique', is_public: false }),
      }),
    )

    await getTheme(10)
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/themes/10', expect.any(Object))

    await updateTheme(10, { is_public: true, apply_visibility_to_subtopics: true })
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      '/api/themes/10',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ is_public: true, apply_visibility_to_subtopics: true }),
      }),
    )

    await deleteTheme(10, true)
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      '/api/themes/10?delete_subtopics=true',
      expect.objectContaining({ method: 'DELETE' }),
    )

    await reorderThemes({ theme_ids: [2, 1] })
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      '/api/themes/reorder',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ theme_ids: [2, 1] }),
      }),
    )

    await reorderTopics({ theme_id: 10, topic_ids: [3, 4] })
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      '/api/topics/reorder',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ theme_id: 10, topic_ids: [3, 4] }),
      }),
    )

    await getPublicThemeBriefing('actualite/politique')
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      '/api/public/themes/actualite%2Fpolitique',
      expect.any(Object),
    )

    await clonePublicTheme('actualite/politique', { name: 'Ma politique' })
    expect(fetchMock).toHaveBeenNthCalledWith(
      9,
      '/api/public/themes/actualite%2Fpolitique/clone',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Ma politique' }),
      }),
    )

    await moveTopic(3, { theme_id: 10, position: 1 })
    expect(fetchMock).toHaveBeenNthCalledWith(
      10,
      '/api/topics/3/move',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ theme_id: 10, position: 1 }),
      }),
    )

    await createThemeFromTopics({
      name: 'Tech & IA',
      is_public: false,
      target_topic_id: 3,
      moved_topic_id: 4,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      11,
      '/api/themes/from-topics',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          name: 'Tech & IA',
          is_public: false,
          target_topic_id: 3,
          moved_topic_id: 4,
        }),
      }),
    )
  })
})
