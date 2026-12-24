import { useEffect, useMemo, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import { formatShortDate } from '../lib/security'
import {
  OVERVIEW_PAGE_KEY,
  getThemePanelId,
  getThemeTabId,
  type SlideDirection,
  type ThemePageEntry,
} from '../lib/themePagination'
import { useThemePagination } from '../lib/useThemePagination'
import type { AdjacentThemeSummary } from '../lib/workspaceSelection'
import type {
  BriefingCard,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  ThemeDetailRead,
} from '../types/api'
import { BriefingView } from './BriefingView'
import { GlobeIcon, PlusIcon, RefreshIcon, TrashIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import {
  ThemeOverviewPanel,
  ThemePageFooter,
  ThemeRubricsNav,
  type ThemePagerSectionSummary,
} from './ThemeEditorialPager'

export interface SectionRefreshFeedback {
  topicId: number
  noticeMessage: string | null
  errorEvent: SseErrorEvent | null
  sourceEvents: SseSourceDoneEvent[]
}

interface ThemeViewProps {
  theme: ThemeDetailRead
  loading: boolean
  updatingMeta: boolean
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
  onDismissThemeNotice: () => void
  onDismissSectionFeedback: () => void
  onRenameTheme: (newName: string) => Promise<void>
  onTogglePublic: (applyToSubtopics: boolean) => Promise<void>
  onDeleteTheme: (deleteSubtopics: boolean) => Promise<void>
  onAddSubtopic: () => void
  onOpenSubtopic: (topicId: number, options?: { openSources?: boolean }) => void
  onRefreshTheme: () => void
  onCancelBatch: () => void
  onRefreshSection: (topicId: number) => void
  onCancelSectionStream: () => void
  onOpenPublicThemeSlug?: (slug: string) => void
  onCopyFallback?: (url: string) => void
  entryPage?: ThemePageEntry
  entrySlideDirection?: SlideDirection
  prevTheme?: AdjacentThemeSummary | null
  nextTheme?: AdjacentThemeSummary | null
  themePosition?: number
  totalThemes?: number
  onNavigatePrevTheme?: () => void
  onNavigateNextTheme?: () => void
}

export function ThemeView({
  theme,
  loading,
  updatingMeta,
  isAnyRefreshRunning,
  isBatchRefreshing,
  batchLabel,
  batchProgress,
  streamingTopicId,
  statusEvent,
  sourceEvents,
  streamingCards,
  themeNoticeMessage,
  themeErrorEvent,
  sectionFeedback,
  onDismissThemeNotice,
  onDismissSectionFeedback,
  onRenameTheme,
  onTogglePublic,
  onDeleteTheme,
  onAddSubtopic,
  onOpenSubtopic,
  onRefreshTheme,
  onCancelBatch,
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
}: ThemeViewProps) {
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(theme.name)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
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

  // Reset transient inline UI states when switching themes.
  useEffect(() => {
    setIsRenaming(false)
    setConfirmingDelete(false)
    setCopiedPublicUrl(false)
  }, [theme.id])

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = renameValue.trim()
    if (!trimmed) return
    await onRenameTheme(trimmed)
    setIsRenaming(false)
  }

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
  const idPrefix = `theme-${theme.id}`

  const sectionSummaries: ThemePagerSectionSummary<number>[] = useMemo(
    () =>
      theme.sections.map((section, idx) => ({
        key: section.topic.id,
        numberLabel: String(idx + 1).padStart(2, '0'),
        name: section.topic.name,
        isPublic: section.topic.is_public,
        readingTimeMin: section.briefing ? section.briefing.reading_time_min : null,
        createdAt: section.briefing ? section.briefing.created_at : null,
        overview: section.briefing ? section.briefing.overview : null,
        isLive:
          streamingTopicId === section.topic.id || activeBatchTopicId === section.topic.id,
        hasError:
          sectionFeedback !== null &&
          sectionFeedback.topicId === section.topic.id &&
          sectionFeedback.errorEvent !== null,
      })),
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

  const renderSectionContent = (
    section: ThemeDetailRead['sections'][number],
    idx: number,
  ) => {
    const { topic, briefing } = section
    const isStreamingThisSection = streamingTopicId === topic.id
    const isBatchTargetSection = activeBatchTopicId === topic.id
    const isSectionLive = isStreamingThisSection || isBatchTargetSection
    const hasSectionFeedback =
      sectionFeedback !== null && sectionFeedback.topicId === topic.id

    return (
      <>
        <header
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 sm:px-7"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="font-editorial text-xs font-bold tracking-widest select-none"
                style={{ color: 'var(--accent)' }}
              >
                {String(idx + 1).padStart(2, '0')}
              </span>
              <button
                type="button"
                onClick={() => onOpenSubtopic(topic.id)}
                className="font-editorial truncate text-xl font-bold tracking-tight hover:text-[var(--accent)] cursor-pointer sm:text-2xl"
                style={{ color: 'var(--ink-primary)' }}
              >
                {topic.name}
              </button>
              {topic.is_public && (
                <GlobeIcon
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                  aria-label="Sous-thème public"
                />
              )}
              {isSectionLive && (
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                  aria-label="Actualisation en cours"
                />
              )}
            </div>

            <div
              className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <span>1–{topic.max_cards} cartes</span>
              {briefing ? (
                <>
                  <span>·</span>
                  <span>{briefing.reading_time_min} min</span>
                  <span>·</span>
                  <span>{formatShortDate(briefing.created_at)}</span>
                </>
              ) : (
                <>
                  <span>·</span>
                  <span>Aucune édition</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {pagination.isPaged && (
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Page {idx + 1}/{theme.sections.length}
              </span>
            )}

            <button
              type="button"
              onClick={() => onOpenSubtopic(topic.id)}
              title={`Gérer les sources, l’historique et les réglages de « ${topic.name} »`}
              className="text-xs underline underline-offset-4 transition-colors hover:text-[var(--accent)] cursor-pointer"
              style={{ color: 'var(--ink-muted)' }}
            >
              Gérer
            </button>

            {isStreamingThisSection ? (
              <button
                type="button"
                onClick={onCancelSectionStream}
                className="rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer"
                style={{
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                Arrêter
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onRefreshSection(topic.id)}
                disabled={topic.sources.length === 0 || isAnyRefreshRunning}
                title={
                  topic.sources.length === 0
                    ? 'Ajoutez au moins une source à ce sous-thème via Gérer'
                    : isAnyRefreshRunning
                      ? 'Une actualisation est déjà en cours'
                      : `Actualiser « ${topic.name} »`
                }
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)',
                }}
              >
                <RefreshIcon className="h-3 w-3" />
                <span>Actualiser</span>
              </button>
            )}
          </div>
        </header>

        {(isStreamingThisSection || hasSectionFeedback) && (
          <div className="px-5 pt-4 sm:px-7">
            <RefreshProgress
              isStreaming={isStreamingThisSection}
              statusEvent={isStreamingThisSection ? statusEvent : null}
              sourceEvents={
                isStreamingThisSection ? sourceEvents : (sectionFeedback?.sourceEvents ?? [])
              }
              noticeMessage={
                isStreamingThisSection ? null : (sectionFeedback?.noticeMessage ?? null)
              }
              errorEvent={
                isStreamingThisSection ? null : (sectionFeedback?.errorEvent ?? null)
              }
              onDismissNotice={onDismissSectionFeedback}
            />
          </div>
        )}

        <BriefingView
          topicName={topic.name}
          briefing={briefing}
          streamingCards={isSectionLive ? streamingCards : []}
          isStreaming={isSectionLive}
          embedded
        />

        {!briefing && !isSectionLive && (
          <div className="-mt-3 pb-7 text-center">
            <button
              type="button"
              onClick={() => onOpenSubtopic(topic.id, { openSources: true })}
              className="text-xs font-medium underline underline-offset-4 transition-colors hover:text-[var(--accent)] cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              Configurer les sources de « {topic.name} » →
            </button>
          </div>
        )}
      </>
    )
  }

  return (
    <div>
      {/* Theme Header & Actions */}
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          {isRenaming ? (
            <form onSubmit={handleRenameSubmit} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                required
                autoFocus
                maxLength={120}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                className="font-editorial rounded-lg border px-3 py-1.5 text-xl font-semibold outline-none"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)',
                }}
              />
              <button
                type="submit"
                disabled={updatingMeta}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Enregistrer
              </button>
              <button
                type="button"
                onClick={() => setIsRenaming(false)}
                className="rounded-lg border px-3 py-1.5 text-xs cursor-pointer"
                style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
              >
                Annuler
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
                {theme.name}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setRenameValue(theme.name)
                  setIsRenaming(true)
                }}
                className="text-xs underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
              >
                Renommer
              </button>
            </div>
          )}

          <div
            className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            <button
              type="button"
              disabled={updatingMeta}
              onClick={() => onTogglePublic(false)}
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 transition-colors cursor-pointer"
              style={{
                borderColor: theme.is_public ? 'var(--accent)' : 'var(--border-rule)',
                backgroundColor: theme.is_public ? 'var(--accent-soft)' : 'transparent',
                color: theme.is_public ? 'var(--accent)' : 'var(--ink-muted)',
              }}
            >
              <GlobeIcon className="h-3 w-3" />
              <span>{theme.is_public ? 'Thème public (lecture seule)' : 'Thème privé'}</span>
            </button>

            {theme.is_public && onOpenPublicThemeSlug && (
              <button
                type="button"
                onClick={() => onOpenPublicThemeSlug(theme.slug)}
                className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
              >
                Aperçu /p/theme/{theme.slug}
              </button>
            )}

            {theme.is_public && (
              <button
                type="button"
                onClick={handleCopyPublicUrl}
                className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
              >
                {copiedPublicUrl ? 'Lien copié' : 'Copier le lien'}
              </button>
            )}

            <span>
              {theme.sections.length} sous-thème{theme.sections.length > 1 ? 's' : ''}
            </span>
            {theme.total_reading_time_min > 0 && (
              <span className="font-medium" style={{ color: 'var(--accent)' }}>
                Lecture cumulée · {theme.total_reading_time_min} min
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAddSubtopic}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-primary)',
            }}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>Sous-thème</span>
          </button>

          {isBatchRefreshing && batchProgress ? (
            <button
              type="button"
              onClick={onCancelBatch}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <span>
                Arrêter ({batchProgress.current}/{batchProgress.total})
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRefreshTheme}
              disabled={loading || refreshableSubtopicsCount === 0 || isAnyRefreshRunning}
              title={
                refreshableSubtopicsCount === 0
                  ? 'Ajoutez au moins une source à un sous-thème avant d’actualiser'
                  : isAnyRefreshRunning
                    ? 'Une actualisation est déjà en cours'
                    : `Actualiser séquentiellement ${refreshableSubtopicsCount} sous-thème(s)`
              }
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:opacity-45 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              <span>Actualiser le thème</span>
            </button>
          )}

          {confirmingDelete ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isAnyRefreshRunning || updatingMeta}
                onClick={() => onDeleteTheme(false)}
                className="rounded-lg border px-2.5 py-2 text-xs font-medium disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                Détacher les sous-thèmes
              </button>
              {theme.sections.length > 0 && (
                <button
                  type="button"
                  disabled={isAnyRefreshRunning || updatingMeta}
                  onClick={() => onDeleteTheme(true)}
                  className="rounded-lg px-2.5 py-2 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Tout supprimer
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded-lg border px-2.5 py-2 text-xs cursor-pointer"
                style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
              >
                Annuler
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              disabled={isAnyRefreshRunning}
              title="Supprimer ce thème"
              aria-label="Supprimer ce thème"
              className="inline-flex items-center rounded-lg border p-2 transition-colors hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Public subtopics visibility hint */}
      {theme.is_public && hasPrivateSubtopics && (
        <div
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>
            Seuls les sous-thèmes marqués publics apparaîtront sur la page partagée du thème.
          </span>
          <button
            type="button"
            disabled={updatingMeta}
            onClick={() => onTogglePublic(true)}
            className="font-semibold underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
            style={{ color: 'var(--accent)' }}
          >
            Rendre tous les sous-thèmes publics
          </button>
        </div>
      )}

      {/* Batch / Theme-level refresh progress */}
      {(isBatchRefreshing || themeNoticeMessage || themeErrorEvent) && (
        <RefreshProgress
          isStreaming={false}
          statusEvent={isBatchRefreshing ? statusEvent : null}
          sourceEvents={isBatchRefreshing ? sourceEvents : []}
          noticeMessage={themeNoticeMessage}
          errorEvent={themeErrorEvent}
          batchProgress={batchProgress}
          batchLabel={batchLabel}
          onCancelBatch={onCancelBatch}
          onDismissNotice={onDismissThemeNotice}
        />
      )}

      {loading ? (
        <div
          className="rounded-xl border px-6 py-12 text-center text-sm"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Composition de l’édition du thème…
        </div>
      ) : theme.sections.length === 0 ? (
        <section
          key={`${theme.id}-empty`}
          onTouchStart={
            pagination.canNavigate ? pagination.touchHandlers.onTouchStart : undefined
          }
          onTouchEnd={pagination.canNavigate ? pagination.touchHandlers.onTouchEnd : undefined}
          className={`overflow-hidden rounded-xl border touch-pan-y ${slideAnimationClass}`}
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <div className="px-6 py-12 text-center">
            <p className="font-editorial text-xl font-medium">
              Aucun sous-thème dans « {theme.name} »
            </p>
            <p
              className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
              style={{ color: 'var(--ink-muted)' }}
            >
              Segmentez ce thème en sous-thèmes dédiés (ex. Nationale, Internationale) pour obtenir
              une édition structurée sans perdre de sujets.
            </p>
            <button
              type="button"
              onClick={onAddSubtopic}
              className="mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <PlusIcon className="h-4 w-4" />
              <span>Ajouter un sous-thème</span>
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
        <div>
          {pagination.isPaged && (
            <ThemeRubricsNav
              idPrefix={idPrefix}
              ariaLabel="Sommaire du thème"
              sections={sectionSummaries}
              activeKey={pagination.activeKey}
              tabsRef={pagination.tabsRef}
              activeTabRef={pagination.activeTabRef}
              onSelectPage={(key) => pagination.goToPage(key)}
            />
          )}

          <section
            key={`${theme.id}-${String(pagination.activeKey)}`}
            role={pagination.isPaged ? 'tabpanel' : undefined}
            id={pagination.isPaged ? getThemePanelId(idPrefix, pagination.activeKey) : undefined}
            aria-labelledby={
              pagination.isPaged ? getThemeTabId(idPrefix, pagination.activeKey) : undefined
            }
            onTouchStart={
              pagination.canNavigate ? pagination.touchHandlers.onTouchStart : undefined
            }
            onTouchEnd={pagination.canNavigate ? pagination.touchHandlers.onTouchEnd : undefined}
            className={`overflow-hidden rounded-xl border touch-pan-y ${slideAnimationClass}`}
            style={{
              borderColor:
                activeSectionEntry &&
                (streamingTopicId === activeSectionEntry.section.topic.id ||
                  activeBatchTopicId === activeSectionEntry.section.topic.id)
                  ? 'var(--accent)'
                  : 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            {pagination.isPaged && pagination.activeKey === OVERVIEW_PAGE_KEY ? (
              <ThemeOverviewPanel
                sections={sectionSummaries}
                onOpenSection={(topicId) =>
                  pagination.goToPage(topicId, { scrollToTop: true })
                }
              />
            ) : activeSectionEntry ? (
              renderSectionContent(activeSectionEntry.section, activeSectionEntry.idx)
            ) : (
              renderSectionContent(theme.sections[0], 0)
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
        </div>
      )}
    </div>
  )
}
