import type {
  AIModelLimitsPayload,
  AIModelSelectionPayload,
  AIModelsOverviewRead,
  BriefingHistoryResponse,
  BriefingRead,
  PublicThemeBriefingRead,
  PublicTopicBriefingRead,
  SourceAttachPayload,
  SourceDiscoverPayload,
  SourceDiscoverResponse,
  SourceKeywordAttachPayload,
  SourceRead,
  SourceUpdatePayload,
  ThemeClonePayload,
  ThemeCreatePayload,
  ThemeDetailRead,
  ThemeFromTopicsPayload,
  ThemeRead,
  ThemesReorderPayload,
  ThemeUpdatePayload,
  TopicClonePayload,
  TopicCreatePayload,
  TopicDetailRead,
  TopicMovePayload,
  TopicRead,
  TopicsReorderPayload,
  TopicUpdatePayload,
} from '../types/api'

export function getApiBaseUrl(): string {
  const raw = import.meta.env.VITE_API_URL
  if (!raw || typeof raw !== 'string') {
    return ''
  }
  return raw.trim().replace(/\/+$/, '')
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${getApiBaseUrl()}${normalizedPath}`
}

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown }
    if (typeof body.detail === 'string' && body.detail.trim()) {
      return body.detail
    }
    if (Array.isArray(body.detail) && body.detail.length > 0) {
      const first = body.detail[0] as { msg?: unknown }
      if (typeof first?.msg === 'string') {
        return first.msg
      }
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return `Erreur HTTP ${response.status}`
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(buildApiUrl(path), {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response))
  }

  return (await response.json()) as T
}

async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  const response = await fetch(buildApiUrl(path), init)
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response))
  }
}

export async function listTopics(): Promise<TopicRead[]> {
  return requestJson<TopicRead[]>('/api/topics')
}

export async function createTopic(payload: TopicCreatePayload): Promise<TopicRead> {
  return requestJson<TopicRead>('/api/topics', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function getTopic(topicId: number): Promise<TopicDetailRead> {
  return requestJson<TopicDetailRead>(`/api/topics/${topicId}`)
}

export async function updateTopic(
  topicId: number,
  payload: TopicUpdatePayload,
): Promise<TopicRead> {
  return requestJson<TopicRead>(`/api/topics/${topicId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export async function deleteTopic(topicId: number): Promise<void> {
  return requestVoid(`/api/topics/${topicId}`, {
    method: 'DELETE',
  })
}

export async function reorderTopics(payload: TopicsReorderPayload): Promise<TopicRead[]> {
  return requestJson<TopicRead[]>('/api/topics/reorder', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export async function moveTopic(
  topicId: number,
  payload: TopicMovePayload,
): Promise<TopicRead> {
  return requestJson<TopicRead>(`/api/topics/${topicId}/move`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export async function listThemes(): Promise<ThemeRead[]> {
  return requestJson<ThemeRead[]>('/api/themes')
}

export async function createTheme(payload: ThemeCreatePayload): Promise<ThemeRead> {
  return requestJson<ThemeRead>('/api/themes', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function createThemeFromTopics(
  payload: ThemeFromTopicsPayload,
): Promise<ThemeRead> {
  return requestJson<ThemeRead>('/api/themes/from-topics', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function getTheme(themeId: number): Promise<ThemeDetailRead> {
  return requestJson<ThemeDetailRead>(`/api/themes/${themeId}`)
}

export async function updateTheme(
  themeId: number,
  payload: ThemeUpdatePayload,
): Promise<ThemeRead> {
  return requestJson<ThemeRead>(`/api/themes/${themeId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export async function deleteTheme(themeId: number, deleteSubtopics = false): Promise<void> {
  const query = deleteSubtopics ? '?delete_subtopics=true' : ''
  return requestVoid(`/api/themes/${themeId}${query}`, {
    method: 'DELETE',
  })
}

export async function reorderThemes(payload: ThemesReorderPayload): Promise<ThemeRead[]> {
  return requestJson<ThemeRead[]>('/api/themes/reorder', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export async function attachSource(
  topicId: number,
  payload: SourceAttachPayload,
): Promise<SourceRead> {
  return requestJson<SourceRead>(`/api/topics/${topicId}/sources`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function attachKeywordSource(
  topicId: number,
  payload: SourceKeywordAttachPayload,
): Promise<SourceRead> {
  return requestJson<SourceRead>(`/api/topics/${topicId}/sources/keyword`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function updateSource(
  topicId: number,
  sourceId: number,
  payload: SourceUpdatePayload,
): Promise<SourceRead> {
  return requestJson<SourceRead>(`/api/topics/${topicId}/sources/${sourceId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export async function discoverSources(
  topicId: number,
  payload: SourceDiscoverPayload = {},
): Promise<SourceDiscoverResponse> {
  return requestJson<SourceDiscoverResponse>(`/api/topics/${topicId}/sources/discover`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function detachSource(topicId: number, sourceId: number): Promise<void> {
  return requestVoid(`/api/topics/${topicId}/sources/${sourceId}`, {
    method: 'DELETE',
  })
}

export async function getCurrentBriefing(topicId: number): Promise<BriefingRead | null> {
  const response = await fetch(buildApiUrl(`/api/topics/${topicId}/briefing`))
  if (response.status === 204) {
    return null
  }
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response))
  }
  return (await response.json()) as BriefingRead
}

export async function listBriefingHistory(
  topicId: number,
  limit = 10,
  offset = 0,
): Promise<BriefingHistoryResponse> {
  return requestJson<BriefingHistoryResponse>(
    `/api/topics/${topicId}/briefings?limit=${limit}&offset=${offset}`,
  )
}

export async function getPublicTopicBriefing(slug: string): Promise<PublicTopicBriefingRead> {
  return requestJson<PublicTopicBriefingRead>(`/api/public/${encodeURIComponent(slug)}`)
}

export async function clonePublicTopic(
  slug: string,
  payload?: TopicClonePayload,
): Promise<TopicDetailRead> {
  return requestJson<TopicDetailRead>(`/api/public/${encodeURIComponent(slug)}/clone`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  })
}

export async function getPublicThemeBriefing(slug: string): Promise<PublicThemeBriefingRead> {
  return requestJson<PublicThemeBriefingRead>(`/api/public/themes/${encodeURIComponent(slug)}`)
}

export async function clonePublicTheme(
  slug: string,
  payload?: ThemeClonePayload,
): Promise<ThemeRead> {
  return requestJson<ThemeRead>(`/api/public/themes/${encodeURIComponent(slug)}/clone`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  })
}

export async function getModelsOverview(refresh = false): Promise<AIModelsOverviewRead> {
  const query = refresh ? '?refresh=true' : ''
  return requestJson<AIModelsOverviewRead>(`/api/models${query}`)
}

export async function updateModelSelection(
  payload: AIModelSelectionPayload,
): Promise<AIModelsOverviewRead> {
  return requestJson<AIModelsOverviewRead>('/api/models/selection', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export async function resetModelSelection(): Promise<AIModelsOverviewRead> {
  return requestJson<AIModelsOverviewRead>('/api/models/selection', {
    method: 'DELETE',
  })
}

export async function updateModelLimits(
  modelId: string,
  payload: AIModelLimitsPayload,
): Promise<AIModelsOverviewRead> {
  return requestJson<AIModelsOverviewRead>(`/api/models/${encodeURIComponent(modelId)}/limits`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}
