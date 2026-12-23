export type SourceType = 'rss' | 'github_release'
export type KeywordLang = 'fr' | 'en'
export type TopicLanguage = 'fr' | 'en'

export interface SourceRef {
  title: string
  url: string
  is_paywalled: boolean
  type: SourceType
}

export interface BriefingCard {
  title: string
  bullets: string[]
  deep_dive: string
  sources: SourceRef[]
  has_paywall: boolean
}

export interface BriefingRead {
  id: number
  topic_id: number
  overview: string
  reading_time_min: number
  cards: BriefingCard[]
  created_at: string
}

export interface BriefingHistoryResponse {
  total: number
  limit: number
  offset: number
  items: BriefingRead[]
}

export interface SourceRead {
  id: number
  url: string
  type: SourceType
  title: string | null
  is_private: boolean
  etag: string | null
  last_modified: string | null
  last_fetched_at: string | null
  last_error: string | null
  last_error_at: string | null
  shared_with_topics?: string[]
}

export interface PublicSourceRead {
  id: number
  url: string
  type: SourceType
  title: string | null
}

export interface TopicRead {
  id: number
  name: string
  slug: string
  is_public: boolean
  source_count: number
  created_at: string
  theme_id: number | null
  position: number
  max_cards: number
  editorial_focus?: string | null
  language?: TopicLanguage
}

export interface TopicDetailRead extends TopicRead {
  sources: SourceRead[]
}

export interface PublicTopicBriefingRead {
  name: string
  slug: string
  sources: PublicSourceRead[]
  briefing: BriefingRead | null
}

export interface TopicCreatePayload {
  name: string
  is_public?: boolean
  theme_id?: number | null
  max_cards?: number | null
  editorial_focus?: string | null
  language?: TopicLanguage
}

export interface TopicClonePayload {
  name?: string
}

export interface TopicUpdatePayload {
  name?: string
  is_public?: boolean
  theme_id?: number | null
  max_cards?: number
  editorial_focus?: string | null
  language?: TopicLanguage
}

export interface TopicsReorderPayload {
  theme_id: number | null
  topic_ids: number[]
}

export interface TopicMovePayload {
  theme_id: number | null
  position: number
}

export interface ThemeRead {
  id: number
  name: string
  slug: string
  is_public: boolean
  position: number
  created_at: string
  topic_count: number
  topics: TopicRead[]
}

export interface ThemeSectionRead {
  topic: TopicDetailRead
  briefing: BriefingRead | null
}

export interface ThemeDetailRead {
  id: number
  name: string
  slug: string
  is_public: boolean
  position: number
  created_at: string
  sections: ThemeSectionRead[]
  total_reading_time_min: number
}

export interface ThemeCreatePayload {
  name: string
  is_public?: boolean
}

export interface ThemeFromTopicsPayload {
  name: string
  is_public?: boolean
  target_topic_id: number
  moved_topic_id: number
}

export interface ThemeUpdatePayload {
  name?: string
  is_public?: boolean
  apply_visibility_to_subtopics?: boolean
}

export interface ThemeClonePayload {
  name?: string
}

export interface ThemesReorderPayload {
  theme_ids: number[]
}

export interface PublicThemeSectionRead {
  name: string
  slug: string
  max_cards: number
  sources: PublicSourceRead[]
  briefing: BriefingRead | null
}

export interface PublicThemeBriefingRead {
  name: string
  slug: string
  sections: PublicThemeSectionRead[]
  total_reading_time_min: number
}

export interface SourceAttachPayload {
  url: string
  title?: string | null
  is_private?: boolean
}

export interface SourceKeywordAttachPayload {
  query: string
  lang?: KeywordLang
  label?: string | null
  is_private?: boolean
}

export interface SourceUpdatePayload {
  title?: string | null
  is_private?: boolean
}

export interface SourceDiscoverPayload {
  query?: string | null
  lang?: KeywordLang
  max_results?: number
}

export interface DiscoveredSource {
  url: string
  title: string
  type: SourceType
  description: string | null
}

export interface SourceDiscoverResponse {
  query: string
  grounding_used: boolean
  notice: string | null
  suggestions: DiscoveredSource[]
}

export type RefreshStage = 'collecting' | 'summarizing' | 'skipped'

export interface SseStatusEvent {
  stage: RefreshStage
  message: string
  total_sources?: number
  items_count?: number
}

export interface SseSourceDoneEvent {
  source_id: number
  url: string
  status: 'ok' | 'not_modified' | 'error'
  items_count: number
  error: string | null
}

export interface SseCardEvent {
  index: number
  total: number
  card: BriefingCard
}

export interface SseDoneEvent {
  skipped: boolean
  reason?: string
  briefing: BriefingRead | null
}

export interface SseErrorEvent {
  code: string
  message: string
}

export interface AIModelUsageRead {
  rpm_used: number
  tpm_used: number
  rpd_used: number
  total_requests_24h: number
  total_tokens_24h: number
  ok_24h: number
  unavailable_24h: number
  rate_limited_24h: number
  error_24h: number
  last_error_at: string | null
  last_error_status: string | null
}

export interface AIModelInfoRead {
  id: string
  display_name: string
  description: string | null
  version: string | null
  input_token_limit: number | null
  output_token_limit: number | null
  thinking_supported: boolean
  from_api: boolean
  rpm_limit: number | null
  tpm_limit: number | null
  rpd_limit: number | null
  usage: AIModelUsageRead
}

export interface AIModelsOverviewRead {
  primary_model: string
  fallback_model: string | null
  configured_primary_model: string | null
  configured_fallback_model: string | null
  env_primary_model: string
  env_fallback_model: string | null
  list_source: 'api' | 'cache' | 'fallback'
  notice: string | null
  fetched_at: string | null
  models: AIModelInfoRead[]
}

export interface AIModelSelectionPayload {
  primary_model?: string | null
  fallback_model?: string | null
}

export interface AIModelLimitsPayload {
  rpm_limit: number | null
  tpm_limit: number | null
  rpd_limit: number | null
}
