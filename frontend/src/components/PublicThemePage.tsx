import { useMemo } from 'react'
import { clonePublicTheme, getPublicThemeBriefing } from '../lib/api'
import { formatShortDate } from '../lib/security'
import {
  OVERVIEW_PAGE_KEY,
  getThemePanelId,
  getThemeTabId,
} from '../lib/themePagination'
import { usePublicResource } from '../lib/usePublicResource'
import { useThemePagination } from '../lib/useThemePagination'
import type { PublicThemeBriefingRead, ThemeRead } from '../types/api'
import { BriefingView } from './BriefingView'
import { CopyIcon, GlobeIcon } from './Icons'
import { PublicSourcesBar } from './PublicSourcesBar'
import {
  ThemeOverviewPanel,
  ThemePageFooter,
  ThemeRubricsNav,
  type ThemePagerSectionSummary,
} from './ThemeEditorialPager'

interface PublicThemePageProps {
  slug: string
  onNavigateHome: () => void
  onThemeCloned?: (theme: ThemeRead) => void
}

export function PublicThemePage({
  slug,
  onNavigateHome,
  onThemeCloned,
}: PublicThemePageProps) {
  const {
    data,
    loading,
    error,
    cloning,
    cloneError,
    clonedItem: clonedTheme,
    handleClone,
  } = usePublicResource<PublicThemeBriefingRead, ThemeRead>({
    slug,
    fetchResource: getPublicThemeBriefing,
    cloneResource: clonePublicTheme,
    notFoundMessage: 'Ce thème public est introuvable ou n’est plus partagé.',
    loadErrorMessage: 'Impossible de charger ce thème public.',
    authCloneMessage: 'Authentification requise pour cloner ce thème dans votre espace.',
    cloneErrorMessage: 'Impossible de cloner ce thème.',
    onCloned: onThemeCloned,
  })

  const allSectionKeys = useMemo(
    () => data?.sections.map((section) => section.slug) ?? [],
    [data],
  )
  const pagination = useThemePagination({
    sectionKeys: allSectionKeys,
    storageScope: `public:${slug}`,
  })

  const idPrefix = `public-theme-${slug}`

  const sectionSummaries: ThemePagerSectionSummary<string>[] = useMemo(
    () =>
      data?.sections.map((section, idx) => ({
        key: section.slug,
        numberLabel: String(idx + 1).padStart(2, '0'),
        name: section.name,
        readingTimeMin: section.briefing ? section.briefing.reading_time_min : null,
        createdAt: section.briefing ? section.briefing.created_at : null,
        overview: section.briefing ? section.briefing.overview : null,
      })) ?? [],
    [data],
  )

  const slideAnimationClass =
    pagination.slideDirection === 'next'
      ? 'theme-page-enter-next'
      : pagination.slideDirection === 'prev'
        ? 'theme-page-enter-prev'
        : ''

  const activeSectionEntry = useMemo(() => {
    if (!data || pagination.activeKey === OVERVIEW_PAGE_KEY) return null
    const idx = data.sections.findIndex((section) => section.slug === pagination.activeKey)
    if (idx === -1) return null
    return { section: data.sections[idx], idx }
  }, [data, pagination.activeKey])

  const renderSectionContent = (
    section: PublicThemeBriefingRead['sections'][number],
    idx: number,
    totalSections: number,
  ) => (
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
            <h2
              className="font-editorial truncate text-xl font-bold tracking-tight sm:text-2xl"
              style={{ color: 'var(--ink-primary)' }}
            >
              {section.name}
            </h2>
          </div>

          <div
            className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>1–{section.max_cards} cartes</span>
            {section.briefing ? (
              <>
                <span>·</span>
                <span>{section.briefing.reading_time_min} min</span>
                <span>·</span>
                <span>{formatShortDate(section.briefing.created_at)}</span>
              </>
            ) : (
              <>
                <span>·</span>
                <span>Aucune édition</span>
              </>
            )}
          </div>
        </div>

        {pagination.isPaged && (
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Page {idx + 1}/{totalSections}
          </span>
        )}
      </header>

      <PublicSourcesBar
        sources={section.sources}
        className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-xs sm:px-7"
        style={{
          borderColor: 'var(--border-rule)',
          color: 'var(--ink-muted)',
        }}
      />

      <BriefingView topicName={section.name} briefing={section.briefing} embedded />
    </>
  )

  return (
    <div>
      <div
        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
        style={{
          borderColor: 'var(--border-rule)',
          backgroundColor: 'var(--bg-subtle)',
          color: 'var(--ink-secondary)',
        }}
      >
        <div className="flex items-center gap-2">
          <GlobeIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
          <span>Thème public en lecture seule</span>
        </div>
        <button
          type="button"
          onClick={onNavigateHome}
          className="font-medium underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
        >
          Ouvrir mon espace Briefing
        </button>
      </div>

      {loading && (
        <div
          className="rounded-xl border px-6 py-12 text-center text-sm"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Chargement du thème partagé…
        </div>
      )}

      {!loading && error && (
        <div
          className="rounded-xl border px-6 py-12 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <p className="font-editorial text-xl font-medium">{error}</p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="mt-4 rounded-lg border px-4 py-2 text-sm font-medium cursor-pointer"
            style={{ borderColor: 'var(--border-rule)' }}
          >
            Retour à l’accueil
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <div>
          <header className="mb-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
                  {data.name}
                </h1>
                <div
                  className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>
                    {data.sections.length} sous-thème{data.sections.length > 1 ? 's' : ''} public
                    {data.sections.length > 1 ? 's' : ''}
                  </span>
                  {data.total_reading_time_min > 0 && (
                    <span className="font-medium" style={{ color: 'var(--accent)' }}>
                      Lecture cumulée · {data.total_reading_time_min} min
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={handleClone}
                disabled={cloning}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <CopyIcon className="h-3.5 w-3.5" />
                <span>{cloning ? 'Clonage…' : 'Cloner ce thème'}</span>
              </button>
            </div>

            {cloneError && (
              <div
                role="alert"
                className="mt-3 rounded-xl border px-4 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--accent)',
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {cloneError}
              </div>
            )}

            {clonedTheme && (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <span>
                  Thème « {clonedTheme.name} » cloné ({clonedTheme.topic_count} sous-thème
                  {clonedTheme.topic_count > 1 ? 's' : ''}).
                </span>
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="font-medium underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                >
                  Ouvrir mon espace
                </button>
              </div>
            )}
          </header>

          {data.sections.length === 0 ? (
            <section
              className="rounded-xl border px-6 py-12 text-center"
              style={{
                borderColor: 'var(--border-rule)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <p className="font-editorial text-xl font-medium">
                Aucun sous-thème public dans ce thème
              </p>
              <p
                className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
                style={{ color: 'var(--ink-muted)' }}
              >
                Le créateur de ce thème n’a pas encore rendu ses sous-thèmes publics.
              </p>
            </section>
          ) : (
            <div>
              {pagination.isPaged && (
                <ThemeRubricsNav
                  idPrefix={idPrefix}
                  ariaLabel="Sommaire du thème public"
                  sections={sectionSummaries}
                  activeKey={pagination.activeKey}
                  tabsRef={pagination.tabsRef}
                  activeTabRef={pagination.activeTabRef}
                  onSelectPage={(key) => pagination.goToPage(key)}
                />
              )}

              <section
                key={String(pagination.activeKey)}
                role={pagination.isPaged ? 'tabpanel' : undefined}
                id={
                  pagination.isPaged
                    ? getThemePanelId(idPrefix, pagination.activeKey)
                    : undefined
                }
                aria-labelledby={
                  pagination.isPaged
                    ? getThemeTabId(idPrefix, pagination.activeKey)
                    : undefined
                }
                onTouchStart={
                  pagination.isPaged ? pagination.touchHandlers.onTouchStart : undefined
                }
                onTouchEnd={
                  pagination.isPaged ? pagination.touchHandlers.onTouchEnd : undefined
                }
                className={`overflow-hidden rounded-xl border touch-pan-y ${slideAnimationClass}`}
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                {pagination.isPaged && pagination.activeKey === OVERVIEW_PAGE_KEY ? (
                  <ThemeOverviewPanel
                    sections={sectionSummaries}
                    onOpenSection={(sectionSlug) =>
                      pagination.goToPage(sectionSlug, { scrollToTop: true })
                    }
                  />
                ) : activeSectionEntry ? (
                  renderSectionContent(
                    activeSectionEntry.section,
                    activeSectionEntry.idx,
                    data.sections.length,
                  )
                ) : (
                  renderSectionContent(data.sections[0], 0, data.sections.length)
                )}

                {pagination.isPaged && (
                  <ThemePageFooter
                    sections={sectionSummaries}
                    prevKey={pagination.prevKey}
                    nextKey={pagination.nextKey}
                    subtopicPosition={pagination.subtopicPosition}
                    totalSubtopics={pagination.totalSubtopics}
                    onNavigate={(key) => pagination.goToPage(key, { scrollToTop: true })}
                    onBackToOverview={() =>
                      pagination.goToPage(OVERVIEW_PAGE_KEY, { scrollToTop: true })
                    }
                  />
                )}
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
