import { useMemo } from 'react'
import { clonePublicTheme, getPublicThemeBriefing } from '../lib/api'
import { extractHostname, formatShortDate } from '../lib/security'
import { OVERVIEW_PAGE_KEY } from '../lib/themePagination'
import { usePublicResource } from '../lib/usePublicResource'
import { useThemePagination } from '../lib/useThemePagination'
import type { PublicThemeBriefingRead, ThemeRead } from '../types/api'
import { BriefingView } from './BriefingView'
import { CopyIcon, GlobeIcon } from './Icons'
import { PublicSourcesBar } from './PublicSourcesBar'
import {
  ThemeOverviewPanel,
  ThemePageFooter,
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

  const sectionSummaries: ThemePagerSectionSummary<string>[] = useMemo(
    () =>
      data?.sections.map((section, idx) => ({
        key: section.slug,
        numberLabel: String(idx + 1).padStart(2, '0'),
        name: section.name,
        readingTimeMin: section.briefing ? section.briefing.reading_time_min : null,
        createdAt: section.briefing ? section.briefing.created_at : null,
        overview: section.briefing ? section.briefing.overview : null,
        topHeadlines: section.briefing
          ? section.briefing.cards.slice(0, 3).map((c) => c.title)
          : [],
        sourceDomains: section.sources.map((s) => s.title || extractHostname(s.url)),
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

  const isOverviewPage =
    pagination.isPaged && pagination.activeKey === OVERVIEW_PAGE_KEY

  const renderSectionContent = (
    section: PublicThemeBriefingRead['sections'][number],
    idx: number,
  ) => (
    <div>
      <header className="mb-5">
        <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
          {pagination.isPaged && data && (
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
              ← {data.name}
            </button>
          )}
          <span style={{ color: 'var(--accent)' }}>
            Rubrique {String(idx + 1).padStart(2, '0')}
          </span>
          <span style={{ color: 'var(--ink-muted)' }}>·</span>
          <span style={{ color: 'var(--ink-muted)' }}>
            {section.briefing
              ? `${section.briefing.reading_time_min} min · ${formatShortDate(section.briefing.created_at)}`
              : `1–${section.max_cards} cartes`}
          </span>
        </div>

        <h2 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
          {section.name}
        </h2>

        <PublicSourcesBar
          sources={section.sources}
          className="mt-3 flex flex-wrap items-center gap-2 text-xs"
          style={{ color: 'var(--ink-muted)' }}
        />
      </header>

      <BriefingView topicName={section.name} briefing={section.briefing} />
    </div>
  )

  return (
    <div>
      {loading && (
        <div
          className="rounded-xl border px-6 py-14 text-center text-sm"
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
          className="rounded-xl border px-6 py-14 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <p className="font-display text-xl font-bold">{error}</p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="mt-4 rounded-lg border px-4 py-2 text-xs font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            Retour à l’accueil
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <div>
          {(isOverviewPage || data.sections.length === 0) && (
            <header className="mb-6">
              <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
                <span
                  className="inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--accent)',
                  }}
                >
                  <GlobeIcon className="h-3 w-3" />
                  <span>Thème public</span>
                </span>
                <span style={{ color: 'var(--ink-muted)' }}>
                  {data.sections.length} rubrique{data.sections.length > 1 ? 's' : ''}
                  {data.total_reading_time_min > 0
                    ? ` · ${data.total_reading_time_min} min`
                    : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-end justify-between gap-4">
                <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
                  {data.name}
                </h1>

                <button
                  type="button"
                  onClick={handleClone}
                  disabled={cloning}
                  className="kiosque-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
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
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                  }}
                >
                  {cloneError}
                </div>
              )}

              {clonedTheme && (
                <div
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
                  style={{
                    borderColor: 'var(--accent-border)',
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <span>
                    Thème « {clonedTheme.name} » cloné ({clonedTheme.topic_count} rubrique
                    {clonedTheme.topic_count > 1 ? 's' : ''}).
                  </span>
                  <button
                    type="button"
                    onClick={onNavigateHome}
                    className="font-semibold underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                  >
                    Ouvrir mon espace
                  </button>
                </div>
              )}
            </header>
          )}

          {data.sections.length === 0 ? (
            <section
              className="rounded-xl border border-dashed px-6 py-14 text-center"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <p className="font-display text-xl font-bold">
                Aucune rubrique publique dans ce thème
              </p>
              <p
                className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
                style={{ color: 'var(--ink-muted)' }}
              >
                Le créateur de ce thème n’a pas encore rendu ses rubriques publiques.
              </p>
            </section>
          ) : (
            <section
              key={String(pagination.activeKey)}
              onTouchStart={
                pagination.isPaged ? pagination.touchHandlers.onTouchStart : undefined
              }
              onTouchEnd={pagination.isPaged ? pagination.touchHandlers.onTouchEnd : undefined}
              className={`touch-pan-y ${slideAnimationClass}`}
            >
              {isOverviewPage ? (
                <ThemeOverviewPanel
                  sections={sectionSummaries}
                  onOpenSection={(sectionSlug) =>
                    pagination.goToPage(sectionSlug, { scrollToTop: true })
                  }
                />
              ) : activeSectionEntry ? (
                renderSectionContent(activeSectionEntry.section, activeSectionEntry.idx)
              ) : (
                renderSectionContent(data.sections[0], 0)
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
          )}
        </div>
      )}
    </div>
  )
}
