import { useEffect, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import { formatShortDate } from '../lib/security'
import type {
  BriefingCard,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  ThemeDetailRead,
} from '../types/api'
import { BriefingView } from './BriefingView'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GlobeIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from './Icons'
import { RefreshProgress } from './RefreshProgress'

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
}: ThemeViewProps) {
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(theme.name)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set())

  // Reset transient inline UI states when switching themes.
  useEffect(() => {
    setIsRenaming(false)
    setConfirmingDelete(false)
    setCopiedPublicUrl(false)
    setCollapsedSections(new Set())
  }, [theme.id])

  // Auto-expand any section currently streaming so cards appear live.
  useEffect(() => {
    const activeTopicId = streamingTopicId ?? batchProgress?.currentTopicId ?? null
    if (activeTopicId === null) return
    if (!theme.sections.some((section) => section.topic.id === activeTopicId)) return
    setCollapsedSections((prev) => {
      if (!prev.has(activeTopicId)) return prev
      const next = new Set(prev)
      next.delete(activeTopicId)
      return next
    })
  }, [streamingTopicId, batchProgress, theme.sections])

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
      // Fallback: ignore clipboard unavailability
    }
  }

  const toggleSection = (topicId: number) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(topicId)) {
        next.delete(topicId)
      } else {
        next.add(topicId)
      }
      return next
    })
  }

  const expandSectionAndScroll = (topicId: number) => {
    setCollapsedSections((prev) => {
      if (!prev.has(topicId)) return prev
      const next = new Set(prev)
      next.delete(topicId)
      return next
    })
  }

  const allSectionIds = theme.sections.map((section) => section.topic.id)
  const areAllCollapsed =
    allSectionIds.length > 0 && allSectionIds.every((id) => collapsedSections.has(id))

  const toggleAllSections = () => {
    if (areAllCollapsed) {
      setCollapsedSections(new Set())
    } else {
      setCollapsedSections(new Set(allSectionIds))
    }
  }

  const refreshableSubtopicsCount = theme.sections.filter(
    (section) => section.topic.sources.length > 0,
  ).length
  const hasPrivateSubtopics = theme.sections.some((section) => !section.topic.is_public)
  const activeBatchTopicId = isBatchRefreshing ? (batchProgress?.currentTopicId ?? null) : null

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
          className="rounded-xl border px-6 py-12 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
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
        </section>
      ) : (
        <div className="space-y-6">
          {/* Anchored Table of Contents */}
          <nav
            aria-label="Sommaire du thème"
            className="rounded-xl border px-5 py-4"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-xs font-semibold tracking-wider uppercase"
                style={{ color: 'var(--ink-muted)' }}
              >
                Sommaire de l’édition
              </span>
              <button
                type="button"
                onClick={toggleAllSections}
                className="text-xs underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
              >
                {areAllCollapsed ? 'Tout déplier' : 'Tout replier'}
              </button>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {theme.sections.map((section, idx) => {
                const { topic, briefing } = section
                const isLive =
                  streamingTopicId === topic.id || activeBatchTopicId === topic.id
                return (
                  <a
                    key={topic.id}
                    href={`#section-${topic.id}`}
                    onClick={() => expandSectionAndScroll(topic.id)}
                    className="group flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs transition-colors hover:border-[var(--accent)]"
                    style={{
                      borderColor: isLive ? 'var(--accent)' : 'var(--border-rule)',
                      backgroundColor: isLive ? 'var(--accent-soft)' : 'var(--bg-paper)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="font-editorial text-[11px] tracking-widest select-none"
                        style={{ color: 'var(--accent)' }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span
                        className="truncate font-medium group-hover:text-[var(--accent)]"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {topic.name}
                      </span>
                      {isLive && (
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                          style={{ backgroundColor: 'var(--accent)' }}
                          aria-label="Actualisation en cours"
                        />
                      )}
                    </div>

                    <span className="shrink-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {briefing
                        ? `${briefing.reading_time_min} min · ${formatShortDate(briefing.created_at)}`
                        : 'Aucune édition'}
                    </span>
                  </a>
                )
              })}
            </div>
          </nav>

          {/* Collapsible Subtopic Sections */}
          {theme.sections.map((section, idx) => {
            const { topic, briefing } = section
            const isCollapsed = collapsedSections.has(topic.id)
            const isStreamingThisSection = streamingTopicId === topic.id
            const isBatchTargetSection = activeBatchTopicId === topic.id
            const isSectionLive = isStreamingThisSection || isBatchTargetSection
            const hasSectionFeedback =
              sectionFeedback !== null && sectionFeedback.topicId === topic.id

            return (
              <section
                key={topic.id}
                id={`section-${topic.id}`}
                className="scroll-mt-6 overflow-hidden rounded-xl border"
                style={{
                  borderColor: isSectionLive ? 'var(--accent)' : 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <header
                  className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-6"
                  style={{
                    borderColor: isCollapsed ? 'transparent' : 'var(--border-rule)',
                    backgroundColor: 'var(--bg-subtle)',
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleSection(topic.id)}
                      aria-expanded={!isCollapsed}
                      aria-label={
                        isCollapsed
                          ? `Déplier la section ${topic.name}`
                          : `Replier la section ${topic.name}`
                      }
                      className="rounded p-1 hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {isCollapsed ? (
                        <ChevronRightIcon className="h-4 w-4" />
                      ) : (
                        <ChevronDownIcon className="h-4 w-4" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="font-editorial text-xs tracking-widest select-none"
                          style={{ color: 'var(--accent)' }}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenSubtopic(topic.id)}
                          className="font-editorial truncate text-xl font-bold tracking-tight hover:text-[var(--accent)] cursor-pointer"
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
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenSubtopic(topic.id, { openSources: true })}
                      className="rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      Sources ({topic.sources.length})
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
                            ? 'Ajoutez au moins une source à ce sous-thème'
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

                {!isCollapsed && (
                  <div>
                    {(isStreamingThisSection || hasSectionFeedback) && (
                      <div className="px-5 pt-4 sm:px-7">
                        <RefreshProgress
                          isStreaming={isStreamingThisSection}
                          statusEvent={isStreamingThisSection ? statusEvent : null}
                          sourceEvents={
                            isStreamingThisSection
                              ? sourceEvents
                              : (sectionFeedback?.sourceEvents ?? [])
                          }
                          noticeMessage={
                            isStreamingThisSection
                              ? null
                              : (sectionFeedback?.noticeMessage ?? null)
                          }
                          errorEvent={
                            isStreamingThisSection
                              ? null
                              : (sectionFeedback?.errorEvent ?? null)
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
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
