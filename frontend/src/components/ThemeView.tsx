import { useEffect, useMemo, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import { extractHostname, formatShortDate } from '../lib/security'
import {
  OVERVIEW_PAGE_KEY,
  type SlideDirection,
  type ThemePageEntry,
} from '../lib/themePagination'
import { useThemePagination } from '../lib/useThemePagination'
import type { AdjacentThemeSummary } from '../lib/workspaceSelection'
import type {
  BriefingCard,
  BriefingRead,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  ThemeDetailRead,
  ThemeRead,
  TopicDetailRead,
  TopicLanguage,
} from '../types/api'
import { BriefingView } from './BriefingView'
import { GlobeIcon, HistoryIcon, PlusIcon, RefreshIcon, SlidersIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import { ThemeConfigPopover } from './ThemeConfigPopover'
import {
  ThemeOverviewPanel,
  ThemePageFooter,
  type ThemePagerSectionSummary,
} from './ThemeEditorialPager'
import { TopicConfigPopover } from './TopicConfigPopover'

export interface SectionRefreshFeedback {
  topicId: number
  noticeMessage: string | null
  errorEvent: SseErrorEvent | null
  sourceEvents: SseSourceDoneEvent[]
}

interface ThemeViewProps {
  theme: ThemeDetailRead
  themes: readonly ThemeRead[]
  parentTheme: ThemeRead | null
  loading: boolean
  updatingMeta: boolean
  updatingTopicMeta: boolean
  isAnyRefreshRunning: boolean
  isBatchRefreshing: boolean
  batchLabel: string
  batchProgress: BatchRefreshProgress | null
  streamingTopicId: number | null
  statusEvent: SseStatusEvent | null
  sourceEvents: SseSourceDoneEvent[]
  streamingCards: BriefingCard[]
  themeNoticeMessage: string | null
  themeErrorEvent: SseErrorEvent | null
  sectionFeedback: SectionRefreshFeedback | null
  archivedBriefing: BriefingRead | null
  activeSourcesTopicId: number | null
  activeHistoryTopicId: number | null
  copiedTopicPublicUrlId: number | null
  onDismissThemeNotice: () => void
  onDismissSectionFeedback: () => void
  onClearArchivedBriefing: () => void
  onActiveSectionChange?: (topicId: number | null) => void
  onRenameTheme: (newName: string) => Promise<void>
  onTogglePublic: (applyToSubtopics: boolean) => Promise<void>
  onDeleteTheme: (deleteSubtopics: boolean) => Promise<void>
  onAddSubtopic: () => void
  onOpenSectionSources: (topicId: number) => void
  onOpenSectionHistory: (topicId: number) => void
  onRenameSectionTopic: (topic: TopicDetailRead, newName: string) => Promise<void>
  onToggleSectionTopicPublic: (topic: TopicDetailRead) => Promise<void>
  onChangeSectionTopicTheme: (topic: TopicDetailRead, themeId: number | null) => Promise<void>
  onChangeSectionTopicMaxCards: (topic: TopicDetailRead, maxCards: 3 | 5) => Promise<void>
  onChangeSectionTopicLanguage: (topic: TopicDetailRead, lang: TopicLanguage) => Promise<void>
  onSaveSectionTopicEditorialFocus: (
    topic: TopicDetailRead,
    focus: string | null,
  ) => Promise<void>
  onDeleteSectionTopic: (topic: TopicDetailRead) => Promise<void>
  onOpenPublicSlug: (slug: string) => void
  onCopyTopicPublicUrl: (topic: TopicDetailRead) => void
  onOpenOrganizer?: () => void
  onRefreshTheme: () => void
  onCancelBatch: () => void
  onRefreshSection: (topicId: number) => void
  onCancelSectionStream: () => void
  onOpenPublicThemeSlug?: (slug: string) => void
  onCopyFallback?: (url: string) => void
  entryPage?: ThemePageEntry<number>
  entrySlideDirection?: SlideDirection
  prevTheme?: AdjacentThemeSummary | null
  nextTheme?: AdjacentThemeSummary | null
  themePosition?: number
  totalThemes?: number
  onNavigatePrevTheme?: () => void
  onNavigateNextTheme?: () => void
}

function getEditionStampNumber(): string {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 0)
  const dayOfYear = Math.floor((now.getTime() - start.getTime()) / 86400000)
  return `N° ${String(dayOfYear).padStart(3, '0')}`
}

export function ThemeView({
  theme,
  themes,
  parentTheme,
  loading,
  updatingMeta,
  updatingTopicMeta,
  isAnyRefreshRunning,
  isBatchRefreshing,
  streamingTopicId,
  streamingCards,
  themeNoticeMessage,
  themeErrorEvent,
  sectionFeedback,
  archivedBriefing,
  activeSourcesTopicId,
  activeHistoryTopicId,
  copiedTopicPublicUrlId,
  onDismissThemeNotice,
  onDismissSectionFeedback,
  onClearArchivedBriefing,
  onActiveSectionChange,
  onRenameTheme,
  onTogglePublic,
  onDeleteTheme,
  onAddSubtopic,
  onOpenSectionSources,
  onOpenSectionHistory,
  onRenameSectionTopic,
  onToggleSectionTopicPublic,
  onChangeSectionTopicTheme,
  onChangeSectionTopicMaxCards,
  onChangeSectionTopicLanguage,
  onSaveSectionTopicEditorialFocus,
  onDeleteSectionTopic,
  onOpenPublicSlug,
  onCopyTopicPublicUrl,
  onOpenOrganizer,
  onRefreshTheme,
  onRefreshSection,
  onCancelSectionStream,
  onOpenPublicThemeSlug,
  onCopyFallback,
  entryPage = 'saved',
  entrySlideDirection = null,
  prevTheme = null,
  nextTheme = null,
  themePosition,
  totalThemes,
  onNavigatePrevTheme,
  onNavigateNextTheme,
  batchProgress,
}: ThemeViewProps) {
  const [configOpen, setConfigOpen] = useState(false)
  const [sectionConfigOpen, setSectionConfigOpen] = useState(false)
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false)

  const allSectionIds = useMemo(
    () => theme.sections.map((section) => section.topic.id),
    [theme.sections],
  )
  const pagination = useThemePagination({
    sectionKeys: allSectionIds,
    storageScope: `private:${theme.id}`,
    entry: entryPage,
    initialSlideDirection: entrySlideDirection,
    disabled: loading,
    onNavigatePrevBoundary: prevTheme ? onNavigatePrevTheme : undefined,
    onNavigateNextBoundary: nextTheme ? onNavigateNextTheme : undefined,
  })
  const showFooter = pagination.isPaged || prevTheme !== null || nextTheme !== null

  useEffect(() => {
    setConfigOpen(false)
    setSectionConfigOpen(false)
    setCopiedPublicUrl(false)
  }, [theme.id])

  useEffect(() => {
    setSectionConfigOpen(false)
  }, [pagination.activeKey])

  const handleCopyPublicUrl = async () => {
    const fullUrl = `${window.location.origin}/p/theme/${theme.slug}`
    try {
      await navigator.clipboard.writeText(fullUrl)
      setCopiedPublicUrl(true)
      window.setTimeout(() => setCopiedPublicUrl(false), 2000)
    } catch {
      onCopyFallback?.(fullUrl)
    }
  }

  const refreshableSubtopicsCount = theme.sections.filter(
    (section) => section.topic.sources.length > 0,
  ).length
  const hasPrivateSubtopics = theme.sections.some((section) => !section.topic.is_public)
  const activeBatchTopicId = isBatchRefreshing ? (batchProgress?.currentTopicId ?? null) : null
  const editionNumber = useMemo(() => getEditionStampNumber(), [])

  const sectionSummaries: ThemePagerSectionSummary<number>[] = useMemo(
    () =>
      theme.sections.map((section, idx) => {
        const domainSet = new Set<string>()
        for (const src of section.topic.sources) {
          domainSet.add(src.title || extractHostname(src.url))
        }
        return {
          key: section.topic.id,
          numberLabel: String(idx + 1).padStart(2, '0'),
          name: section.topic.name,
          isPublic: section.topic.is_public,
          readingTimeMin: section.briefing ? section.briefing.reading_time_min : null,
          createdAt: section.briefing ? section.briefing.created_at : null,
          overview: section.briefing ? section.briefing.overview : null,
          topHeadlines: section.briefing
            ? section.briefing.cards.slice(0, 3).map((c) => c.title)
            : [],
          sourceDomains: Array.from(domainSet),
          isLive:
            streamingTopicId === section.topic.id || activeBatchTopicId === section.topic.id,
          hasError:
            sectionFeedback !== null &&
            sectionFeedback.topicId === section.topic.id &&
            sectionFeedback.errorEvent !== null,
        }
      }),
    [theme.sections, streamingTopicId, activeBatchTopicId, sectionFeedback],
  )

  const slideAnimationClass =
    pagination.slideDirection === 'next'
      ? 'theme-page-enter-next'
      : pagination.slideDirection === 'prev'
        ? 'theme-page-enter-prev'
        : ''

  const activeSectionEntry = useMemo(() => {
    if (pagination.activeKey === OVERVIEW_PAGE_KEY) return null
    const idx = theme.sections.findIndex((section) => section.topic.id === pagination.activeKey)
    if (idx === -1) return null
    return { section: theme.sections[idx], idx }
  }, [pagination.activeKey, theme.sections])

  const isOverviewPage =
    pagination.isPaged && pagination.activeKey === OVERVIEW_PAGE_KEY

  const displayedSectionTopicId = isOverviewPage
    ? null
    : (activeSectionEntry?.section.topic.id ?? theme.sections[0]?.topic.id ?? null)

  useEffect(() => {
    onActiveSectionChange?.(displayedSectionTopicId)
  }, [displayedSectionTopicId, onActiveSectionChange])

  const renderSectionPage = (section: ThemeDetailRead['sections'][number], idx: number) => {
    const { topic, briefing } = section
    const isStreamingThisSection = streamingTopicId === topic.id
    const isBatchTargetSection = activeBatchTopicId === topic.id
    const isSectionLive = isStreamingThisSection || isBatchTargetSection
    const hasSectionFeedback =
      sectionFeedback !== null && sectionFeedback.topicId === topic.id
    const isViewingArchived =
      archivedBriefing !== null && archivedBriefing.topic_id === topic.id
    const displayedBriefing = isViewingArchived ? archivedBriefing : briefing
    const isSourcesOpenHere = activeSourcesTopicId === topic.id
    const isHistoryOpenHere = activeHistoryTopicId === topic.id

    return (
      <div>
        {/* Clean Rubric Header */}
        <header className="relative mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
              {pagination.isPaged && (
                <button
                  type="button"
                  onClick={() => pagination.goToPage(OVERVIEW_PAGE_KEY, { scrollToTop: true })}
                  className="rounded border px-2 py-0.5 font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  ← {theme.name}
                </button>
              )}
              <span style={{ color: 'var(--accent)' }}>
                Rubrique {String(idx + 1).padStart(2, '0')}
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>·</span>
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setSectionConfigOpen((prev) => !prev)}
                title="Cliquer pour modifier les paramètres de cette rubrique"
                className="group inline-flex flex-wrap items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
              >
                {displayedBriefing && (
                  <>
                    <span>{formatShortDate(displayedBriefing.created_at)}</span>
                    <span>·</span>
                    <span>{displayedBriefing.reading_time_min} min</span>
                    <span>·</span>
                  </>
                )}
                <span>{topic.max_cards <= 3 ? 'Concis' : 'Standard'}</span>
                <span>·</span>
                <span>{(topic.language ?? 'fr').toUpperCase()}</span>
                <span>·</span>
                <span>{topic.is_public ? 'Public' : 'Privé'}</span>
                {topic.editorial_focus && (
                  <>
                    <span>·</span>
                    <span style={{ color: 'var(--accent)' }}>Consigne</span>
                  </>
                )}
                <span
                  className="ml-1 font-sans text-[11px] font-semibold opacity-0 transition-opacity group-hover:opacity-100"
                  style={{ color: 'var(--accent)' }}
                >
                  Modifier ▾
                </span>
              </button>
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
              {topic.name}
            </h1>
          </div>

          <div className="relative flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSectionConfigOpen(false)
                onOpenSectionSources(topic.id)
              }}
              className="inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
              style={{
                borderColor: isSourcesOpenHere ? 'var(--accent)' : 'var(--border-strong)',
                backgroundColor: isSourcesOpenHere ? 'var(--accent-soft)' : 'var(--bg-surface)',
                color: isSourcesOpenHere ? 'var(--accent)' : 'var(--ink-secondary)',
              }}
            >
              Sources ({topic.sources.length})
            </button>

            <button
              type="button"
              onClick={() => {
                setSectionConfigOpen(false)
                onOpenSectionHistory(topic.id)
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
              style={{
                borderColor: isHistoryOpenHere ? 'var(--accent)' : 'var(--border-strong)',
                backgroundColor: isHistoryOpenHere ? 'var(--accent-soft)' : 'var(--bg-surface)',
                color: isHistoryOpenHere ? 'var(--accent)' : 'var(--ink-secondary)',
              }}
            >
              <HistoryIcon className="h-3.5 w-3.5" />
              <span>Historique</span>
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setSectionConfigOpen((prev) => !prev)}
              aria-expanded={sectionConfigOpen}
              title={`Configurer « ${topic.name} »`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
              style={{
                borderColor: sectionConfigOpen ? 'var(--accent)' : 'var(--border-strong)',
                backgroundColor: sectionConfigOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                color: sectionConfigOpen ? 'var(--accent)' : 'var(--ink-secondary)',
              }}
            >
              <SlidersIcon className="h-3.5 w-3.5" />
              <span>Configurer</span>
            </button>

            {isStreamingThisSection ? (
              <button
                type="button"
                onClick={onCancelSectionStream}
                className="inline-flex h-8 items-center rounded-lg border px-3 text-xs font-bold cursor-pointer"
                style={{
                  borderColor: 'var(--accent-acid)',
                  backgroundColor: 'var(--hero-bg)',
                  color: 'var(--accent-acid)',
                }}
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onRefreshSection(topic.id)}
                disabled={topic.sources.length === 0 || isAnyRefreshRunning}
                title={
                  topic.sources.length === 0
                    ? 'Ajoutez au moins une source à cette rubrique'
                    : isAnyRefreshRunning
                      ? 'Une actualisation est déjà en cours'
                      : `Actualiser « ${topic.name} »`
                }
                className="kiosque-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              >
                <RefreshIcon className="kiosque-spin h-3.5 w-3.5" />
                <span>Actualiser</span>
              </button>
            )}

            <TopicConfigPopover
              open={sectionConfigOpen}
              onClose={() => setSectionConfigOpen(false)}
              topic={topic}
              themes={themes}
              parentTheme={parentTheme}
              updatingMeta={updatingTopicMeta}
              isAnyRefreshRunning={isAnyRefreshRunning}
              copiedPublicUrl={copiedTopicPublicUrlId === topic.id}
              onRename={(newName) => onRenameSectionTopic(topic, newName)}
              onTogglePublic={() => onToggleSectionTopicPublic(topic)}
              onChangeTheme={(nextThemeId) => onChangeSectionTopicTheme(topic, nextThemeId)}
              onChangeMaxCards={(maxCards) => onChangeSectionTopicMaxCards(topic, maxCards)}
              onChangeLanguage={(lang) => onChangeSectionTopicLanguage(topic, lang)}
              onSaveEditorialFocus={(focus) => onSaveSectionTopicEditorialFocus(topic, focus)}
              onOpenPublicSlug={onOpenPublicSlug}
              onCopyPublicUrl={() => onCopyTopicPublicUrl(topic)}
              onDelete={() => onDeleteSectionTopic(topic)}
            />
          </div>
        </header>

        {hasSectionFeedback && !isStreamingThisSection && (
          <RefreshProgress
            isStreaming={false}
            statusEvent={null}
            sourceEvents={sectionFeedback?.sourceEvents ?? []}
            noticeMessage={sectionFeedback?.noticeMessage ?? null}
            errorEvent={sectionFeedback?.errorEvent ?? null}
            onDismissNotice={onDismissSectionFeedback}
          />
        )}

        <BriefingView
          topicName={topic.name}
          briefing={displayedBriefing}
          streamingCards={isSectionLive ? streamingCards : []}
          isStreaming={isSectionLive}
          isArchived={isViewingArchived}
          onReturnToLatest={onClearArchivedBriefing}
        />

        {!displayedBriefing && !isSectionLive && (
          <div className="mt-4 text-center">
            <button
              type="button"
              onClick={() => onOpenSectionSources(topic.id)}
              className="text-xs font-semibold underline underline-offset-4 transition-colors hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              Configurer les sources de « {topic.name} » →
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div>
      {/* Theme Overview Header (shown on La Une, loading, or empty theme) */}
      {(isOverviewPage || loading || theme.sections.length === 0) && (
        <header className="relative mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
              <span
                className="rounded border px-1.5 py-0.5 font-semibold"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-primary)',
                }}
              >
                {editionNumber}
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>
                {theme.sections.length} rubrique{theme.sections.length > 1 ? 's' : ''}
                {theme.total_reading_time_min > 0
                  ? ` · ${theme.total_reading_time_min} min`
                  : ''}
              </span>
              {theme.is_public && (
                <span
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: 'var(--accent)' }}
                >
                  <GlobeIcon className="h-3 w-3" />
                  <span>Public</span>
                </span>
              )}
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
              {theme.name}
            </h1>
          </div>

          <div className="relative flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onAddSubtopic}
              className="inline-flex h-8 items-center gap-1 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-secondary)',
              }}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Rubrique</span>
            </button>

            {!isBatchRefreshing && refreshableSubtopicsCount > 0 && (
              <button
                type="button"
                onClick={onRefreshTheme}
                disabled={loading || isAnyRefreshRunning}
                title={`Actualiser les ${refreshableSubtopicsCount} rubriques de ce thème`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)',
                }}
              >
                <RefreshIcon className="h-3.5 w-3.5" />
                <span>Actualiser le thème</span>
              </button>
            )}

            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setConfigOpen((prev) => !prev)}
              aria-expanded={configOpen}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
              style={{
                borderColor: configOpen ? 'var(--accent)' : 'var(--border-strong)',
                backgroundColor: configOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                color: configOpen ? 'var(--accent)' : 'var(--ink-secondary)',
              }}
            >
              <SlidersIcon className="h-3.5 w-3.5" />
              <span>Configurer</span>
            </button>

            <ThemeConfigPopover
              open={configOpen}
              onClose={() => setConfigOpen(false)}
              theme={theme}
              updatingMeta={updatingMeta}
              isAnyRefreshRunning={isAnyRefreshRunning}
              copiedPublicUrl={copiedPublicUrl}
              hasPrivateSubtopics={hasPrivateSubtopics}
              onRename={onRenameTheme}
              onTogglePublic={onTogglePublic}
              onOpenPublicThemeSlug={onOpenPublicThemeSlug}
              onCopyPublicUrl={handleCopyPublicUrl}
              onOpenOrganizer={onOpenOrganizer}
              onDelete={onDeleteTheme}
            />
          </div>
        </header>
      )}

      {/* Theme-level completion / error notice (live progress stays in TopNav capsule) */}
      {!isBatchRefreshing && (themeNoticeMessage || themeErrorEvent) && (
        <RefreshProgress
          isStreaming={false}
          statusEvent={null}
          sourceEvents={[]}
          noticeMessage={themeNoticeMessage}
          errorEvent={themeErrorEvent}
          onDismissNotice={onDismissThemeNotice}
        />
      )}

      {loading ? (
        <div
          className="rounded-xl border px-6 py-14 text-center text-sm"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Composition de l’édition…
        </div>
      ) : theme.sections.length === 0 ? (
        <section
          key={`${theme.id}-empty`}
          onTouchStart={
            pagination.canNavigate ? pagination.touchHandlers.onTouchStart : undefined
          }
          onTouchEnd={pagination.canNavigate ? pagination.touchHandlers.onTouchEnd : undefined}
          className={`touch-pan-y ${slideAnimationClass}`}
        >
          <div
            className="rounded-xl border border-dashed px-6 py-14 text-center"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <p className="font-display text-xl font-bold">
              Aucune rubrique dans « {theme.name} »
            </p>
            <p
              className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
              style={{ color: 'var(--ink-muted)' }}
            >
              Découpez ce thème en rubriques dédiées (ex. Nationale, Internationale) pour composer
              une Une Bento structurée.
            </p>
            <button
              type="button"
              onClick={onAddSubtopic}
              className="kiosque-cta mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
            >
              <PlusIcon className="h-4 w-4" />
              <span>Ajouter une rubrique</span>
            </button>
          </div>

          {showFooter && (
            <ThemePageFooter
              sections={sectionSummaries}
              isPaged={false}
              prevKey={null}
              nextKey={null}
              subtopicPosition={0}
              totalSubtopics={0}
              onNavigate={(key) => pagination.goToPage(key, { scrollToTop: true })}
              onBackToOverview={() =>
                pagination.goToPage(OVERVIEW_PAGE_KEY, { scrollToTop: true })
              }
              prevTheme={prevTheme}
              nextTheme={nextTheme}
              onNavigatePrevTheme={onNavigatePrevTheme}
              onNavigateNextTheme={onNavigateNextTheme}
              themePosition={themePosition}
              totalThemes={totalThemes}
            />
          )}
        </section>
      ) : (
        <section
          key={`${theme.id}-${String(pagination.activeKey)}`}
          onTouchStart={
            pagination.canNavigate ? pagination.touchHandlers.onTouchStart : undefined
          }
          onTouchEnd={pagination.canNavigate ? pagination.touchHandlers.onTouchEnd : undefined}
          className={`touch-pan-y ${slideAnimationClass}`}
        >
          {isOverviewPage ? (
            <ThemeOverviewPanel
              sections={sectionSummaries}
              onOpenSection={(topicId) =>
                pagination.goToPage(topicId, { scrollToTop: true })
              }
            />
          ) : activeSectionEntry ? (
            renderSectionPage(activeSectionEntry.section, activeSectionEntry.idx)
          ) : (
            renderSectionPage(theme.sections[0], 0)
          )}

          {showFooter && (
            <ThemePageFooter
              sections={sectionSummaries}
              isPaged={pagination.isPaged}
              prevKey={pagination.prevKey}
              nextKey={pagination.nextKey}
              subtopicPosition={pagination.subtopicPosition}
              totalSubtopics={pagination.totalSubtopics}
              onNavigate={(key) => pagination.goToPage(key, { scrollToTop: true })}
              onBackToOverview={() =>
                pagination.goToPage(OVERVIEW_PAGE_KEY, { scrollToTop: true })
              }
              prevTheme={prevTheme}
              nextTheme={nextTheme}
              onNavigatePrevTheme={onNavigatePrevTheme}
              onNavigateNextTheme={onNavigateNextTheme}
              themePosition={themePosition}
              totalThemes={totalThemes}
            />
          )}
        </section>
      )}
    </div>
  )
}
