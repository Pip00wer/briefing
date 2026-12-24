import type { RefObject } from 'react'
import { formatShortDate } from '../lib/security'
import {
  OVERVIEW_PAGE_KEY,
  getThemePanelId,
  getThemeTabId,
  type ThemePageKey,
} from '../lib/themePagination'
import { AlertTriangleIcon, GlobeIcon } from './Icons'

export interface ThemePagerSectionSummary<K extends string | number> {
  key: K
  numberLabel: string
  name: string
  isPublic?: boolean
  readingTimeMin: number | null
  createdAt: string | null
  overview: string | null
  isLive?: boolean
  hasError?: boolean
}

interface ThemeRubricsNavProps<K extends string | number> {
  idPrefix: string
  ariaLabel: string
  sections: readonly ThemePagerSectionSummary<K>[]
  activeKey: ThemePageKey<K>
  tabsRef: RefObject<HTMLElement | null>
  activeTabRef: RefObject<HTMLButtonElement | null>
  onSelectPage: (key: ThemePageKey<K>) => void
}

export function ThemeRubricsNav<K extends string | number>({
  idPrefix,
  ariaLabel,
  sections,
  activeKey,
  tabsRef,
  activeTabRef,
  onSelectPage,
}: ThemeRubricsNavProps<K>) {
  const isOverviewActive = activeKey === OVERVIEW_PAGE_KEY

  return (
    <nav
      ref={tabsRef}
      role="tablist"
      aria-label={ariaLabel}
      data-no-swipe
      className="mb-4 flex scroll-mt-4 items-center gap-2 overflow-x-auto border-b pb-3"
      style={{ borderColor: 'var(--border-rule)' }}
    >
      <button
        ref={isOverviewActive ? activeTabRef : undefined}
        type="button"
        role="tab"
        id={getThemeTabId(idPrefix, OVERVIEW_PAGE_KEY)}
        aria-selected={isOverviewActive}
        aria-controls={getThemePanelId(idPrefix, OVERVIEW_PAGE_KEY)}
        onClick={() => onSelectPage(OVERVIEW_PAGE_KEY)}
        className="inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors cursor-pointer"
        style={{
          borderColor: isOverviewActive ? 'var(--accent)' : 'var(--border-rule)',
          backgroundColor: isOverviewActive ? 'var(--accent-soft)' : 'var(--bg-surface)',
          color: isOverviewActive ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          fontWeight: isOverviewActive ? 600 : 500,
        }}
      >
        <span
          className="font-editorial text-[11px] font-bold tracking-widest select-none"
          style={{ color: 'var(--accent)' }}
        >
          00
        </span>
        <span className="whitespace-nowrap">La Une</span>
      </button>

      {sections.map((section) => {
        const isActive = activeKey === section.key
        const hasBriefing = section.readingTimeMin !== null

        return (
          <button
            key={String(section.key)}
            ref={isActive ? activeTabRef : undefined}
            type="button"
            role="tab"
            id={getThemeTabId(idPrefix, section.key)}
            aria-selected={isActive}
            aria-controls={getThemePanelId(idPrefix, section.key)}
            onClick={() => onSelectPage(section.key)}
            title={
              section.hasError
                ? `${section.name} — erreur lors de la dernière actualisation`
                : section.isLive
                  ? `${section.name} — actualisation en cours`
                  : hasBriefing
                    ? section.name
                    : `${section.name} — aucune édition`
            }
            className="inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors hover:border-[var(--accent)] cursor-pointer"
            style={{
              borderColor: isActive
                ? 'var(--accent)'
                : section.isLive
                  ? 'var(--accent)'
                  : 'var(--border-rule)',
              backgroundColor: isActive ? 'var(--accent-soft)' : 'var(--bg-surface)',
              color: isActive
                ? 'var(--ink-primary)'
                : hasBriefing
                  ? 'var(--ink-secondary)'
                  : 'var(--ink-muted)',
              fontWeight: isActive ? 600 : 500,
              opacity: isActive || hasBriefing || section.isLive || section.hasError ? 1 : 0.78,
            }}
          >
            <span
              className="font-editorial text-[11px] font-bold tracking-widest select-none"
              style={{ color: hasBriefing || isActive || section.isLive ? 'var(--accent)' : 'var(--ink-muted)' }}
            >
              {section.numberLabel}
            </span>
            <span className="max-w-[160px] truncate whitespace-nowrap">{section.name}</span>
            {hasBriefing && (
              <span
                className="hidden text-[11px] sm:inline"
                style={{ color: 'var(--ink-muted)' }}
              >
                · {section.readingTimeMin} min
              </span>
            )}
            {section.isLive && (
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                style={{ backgroundColor: 'var(--accent)' }}
                aria-label="Actualisation en cours"
              />
            )}
            {!section.isLive && section.hasError && (
              <AlertTriangleIcon
                className="h-3 w-3 shrink-0"
                style={{ color: 'var(--accent)' }}
                aria-label="Erreur sur ce sous-thème"
              />
            )}
          </button>
        )
      })}
    </nav>
  )
}

interface ThemeOverviewPanelProps<K extends string | number> {
  sections: readonly ThemePagerSectionSummary<K>[]
  onOpenSection: (key: K) => void
}

export function ThemeOverviewPanel<K extends string | number>({
  sections,
  onOpenSection,
}: ThemeOverviewPanelProps<K>) {
  return (
    <div className="px-5 py-5 sm:px-7 sm:py-6">
      <div
        className="mb-5 flex flex-wrap items-baseline justify-between gap-2 border-b pb-3.5"
        style={{ borderColor: 'var(--border-rule)' }}
      >
        <div className="flex items-baseline gap-2.5">
          <span
            className="font-editorial text-xs font-bold tracking-widest select-none"
            style={{ color: 'var(--accent)' }}
          >
            00
          </span>
          <h2 className="font-editorial text-xl font-bold tracking-tight sm:text-2xl">
            La Une
          </h2>
        </div>
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Coup d’œil global · Choisissez une rubrique pour lire
        </span>
      </div>

      <div className="space-y-3">
        {sections.map((section) => {
          const hasBriefing = section.overview !== null && section.readingTimeMin !== null

          return (
            <button
              key={String(section.key)}
              type="button"
              onClick={() => onOpenSection(section.key)}
              className="group block w-full rounded-xl border px-4 py-3.5 text-left transition-colors hover:border-[var(--accent)] cursor-pointer sm:px-5 sm:py-4"
              style={{
                borderColor: section.isLive ? 'var(--accent)' : 'var(--border-rule)',
                backgroundColor: hasBriefing ? 'var(--bg-paper)' : 'var(--bg-subtle)',
              }}
            >
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="font-editorial text-xs font-bold tracking-widest select-none"
                    style={{
                      color: hasBriefing || section.isLive ? 'var(--accent)' : 'var(--ink-muted)',
                    }}
                  >
                    {section.numberLabel}
                  </span>
                  <span
                    className="font-editorial truncate text-lg font-semibold transition-colors group-hover:text-[var(--accent)]"
                    style={{ color: hasBriefing ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                  >
                    {section.name}
                  </span>
                  {section.isPublic && (
                    <GlobeIcon
                      className="h-3.5 w-3.5 shrink-0 opacity-75"
                      style={{ color: 'var(--accent)' }}
                      aria-label="Sous-thème public"
                    />
                  )}
                  {section.isLive && (
                    <span
                      className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                      style={{ backgroundColor: 'var(--accent)' }}
                      aria-label="Actualisation en cours"
                    />
                  )}
                  {!section.isLive && section.hasError && (
                    <AlertTriangleIcon
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--accent)' }}
                      aria-label="Erreur sur ce sous-thème"
                    />
                  )}
                </div>

                <span className="shrink-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {hasBriefing && section.createdAt
                    ? `${section.readingTimeMin} min · ${formatShortDate(section.createdAt)}`
                    : 'Aucune édition'}
                  <span className="ml-1.5 hidden sm:inline group-hover:text-[var(--accent)]">
                    →
                  </span>
                </span>
              </div>

              {hasBriefing ? (
                <p
                  className="font-editorial text-[15px] leading-relaxed sm:text-base"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {section.overview}
                </p>
              ) : (
                <p className="text-xs italic" style={{ color: 'var(--ink-muted)' }}>
                  Aucune édition publiée pour ce sous-thème. Ouvrir pour consulter ou configurer.
                </p>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface ThemePageFooterProps<K extends string | number> {
  sections: readonly ThemePagerSectionSummary<K>[]
  isPaged?: boolean
  prevKey: ThemePageKey<K> | null
  nextKey: ThemePageKey<K> | null
  subtopicPosition: number
  totalSubtopics: number
  onNavigate: (key: ThemePageKey<K>) => void
  onBackToOverview: () => void
  prevTheme?: { id: number; name: string } | null
  nextTheme?: { id: number; name: string } | null
  onNavigatePrevTheme?: () => void
  onNavigateNextTheme?: () => void
  themePosition?: number
  totalThemes?: number
}

export function ThemePageFooter<K extends string | number>({
  sections,
  isPaged,
  prevKey,
  nextKey,
  subtopicPosition,
  totalSubtopics,
  onNavigate,
  onBackToOverview,
  prevTheme = null,
  nextTheme = null,
  onNavigatePrevTheme,
  onNavigateNextTheme,
  themePosition,
  totalThemes,
}: ThemePageFooterProps<K>) {
  const findSection = (key: ThemePageKey<K> | null) => {
    if (key === null || key === OVERVIEW_PAGE_KEY) return null
    return sections.find((s) => s.key === key) ?? null
  }

  const resolvedIsPaged = isPaged ?? sections.length >= 2
  const prevSection = findSection(prevKey)
  const nextSection = findSection(nextKey)
  const isLastPage = nextKey === null
  const canGoPrevTheme = prevKey === null && Boolean(prevTheme && onNavigatePrevTheme)
  const canGoNextTheme = isLastPage && Boolean(nextTheme && onNavigateNextTheme)
  const prevDisabled = prevKey === null && !canGoPrevTheme

  const prevFullLabel =
    prevKey === OVERVIEW_PAGE_KEY
      ? '00 · La Une'
      : prevSection
        ? `${prevSection.numberLabel} · ${prevSection.name}`
        : canGoPrevTheme && prevTheme
          ? `Thème préc. : ${prevTheme.name}`
          : 'Précédent'
  const prevCompactLabel =
    prevKey === OVERVIEW_PAGE_KEY
      ? 'Une'
      : prevSection
        ? prevSection.numberLabel
        : canGoPrevTheme && prevTheme
          ? prevTheme.name
          : 'Préc.'

  const nextFullLabel = nextSection
    ? `Suivant : ${nextSection.numberLabel} · ${nextSection.name}`
    : 'Suivant'
  const nextCompactLabel = nextSection ? `Suiv. (${nextSection.numberLabel})` : 'Suivant'

  const centerCompactLabel = canGoNextTheme
    ? resolvedIsPaged
      ? `Fin · Page ${subtopicPosition}/${totalSubtopics}`
      : themePosition && totalThemes
        ? `Thème ${themePosition}/${totalThemes}`
        : 'Fin du thème'
    : subtopicPosition === 0
      ? 'La Une'
      : `Page ${subtopicPosition}/${totalSubtopics}`

  const handlePrevClick = () => {
    if (prevKey !== null) {
      onNavigate(prevKey)
    } else if (canGoPrevTheme) {
      onNavigatePrevTheme?.()
    }
  }

  return (
    <footer
      data-no-swipe
      className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 sm:px-7"
      style={{
        borderColor: 'var(--border-rule)',
        backgroundColor: 'var(--bg-subtle)',
      }}
    >
      <button
        type="button"
        disabled={prevDisabled}
        onClick={handlePrevClick}
        title={canGoPrevTheme && prevTheme ? `Thème précédent : ${prevTheme.name}` : undefined}
        aria-label={
          canGoPrevTheme && prevTheme ? `Thème précédent : ${prevTheme.name}` : undefined
        }
        className="inline-flex max-w-[44%] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-[var(--border-rule)] disabled:hover:text-[var(--ink-primary)] cursor-pointer"
        style={{
          borderColor: 'var(--border-rule)',
          backgroundColor: 'var(--bg-surface)',
          color: 'var(--ink-primary)',
        }}
      >
        <span aria-hidden="true">←</span>
        <span className="truncate sm:hidden">{prevCompactLabel}</span>
        <span className="hidden truncate sm:inline">{prevFullLabel}</span>
      </button>

      <span
        className="order-3 w-full text-center text-[11px] sm:order-2 sm:w-auto"
        style={{ color: 'var(--ink-muted)' }}
      >
        {canGoNextTheme ? (
          <>
            <span className="sm:hidden">{centerCompactLabel}</span>
            <span className="hidden sm:inline">Fin du thème · Touches ← / → · Swipe</span>
          </>
        ) : isLastPage ? (
          <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
            Édition terminée
          </span>
        ) : (
          <>
            <span className="sm:hidden">{centerCompactLabel}</span>
            <span className="hidden sm:inline">Touches ← / → · Swipe mobile</span>
          </>
        )}
      </span>

      {canGoNextTheme && nextTheme ? (
        <button
          type="button"
          onClick={onNavigateNextTheme}
          title={`Passer au thème suivant : ${nextTheme.name}`}
          aria-label={`Thème suivant : ${nextTheme.name}`}
          className="order-2 inline-flex max-w-[50%] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 cursor-pointer sm:order-3"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--accent)',
          }}
        >
          <span className="truncate sm:hidden">{nextTheme.name}</span>
          <span className="hidden truncate sm:inline">Thème suivant : {nextTheme.name}</span>
          <span aria-hidden="true">→</span>
        </button>
      ) : isLastPage && resolvedIsPaged ? (
        <button
          type="button"
          onClick={onBackToOverview}
          className="order-2 inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors hover:opacity-90 cursor-pointer sm:order-3"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          <span>Retour à La Une</span>
        </button>
      ) : isLastPage ? (
        <button
          type="button"
          disabled
          className="order-2 inline-flex max-w-[50%] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-35 sm:order-3"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-primary)',
          }}
        >
          <span className="truncate">Suivant</span>
          <span aria-hidden="true">→</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => nextKey !== null && onNavigate(nextKey)}
          className="order-2 inline-flex max-w-[50%] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors hover:opacity-90 cursor-pointer sm:order-3"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          <span className="truncate sm:hidden">{nextCompactLabel}</span>
          <span className="hidden truncate sm:inline">{nextFullLabel}</span>
          <span aria-hidden="true">→</span>
        </button>
      )}
    </footer>
  )
}
