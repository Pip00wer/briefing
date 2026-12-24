import { formatShortDate } from '../lib/security'
import { OVERVIEW_PAGE_KEY, type ThemePageKey } from '../lib/themePagination'
import { AlertTriangleIcon, GlobeIcon } from './Icons'

export interface ThemePagerSectionSummary<K extends string | number> {
  key: K
  numberLabel: string
  name: string
  isPublic?: boolean
  readingTimeMin: number | null
  createdAt: string | null
  overview: string | null
  topHeadlines?: string[]
  sourceDomains?: string[]
  isLive?: boolean
  hasError?: boolean
}

interface ThemeOverviewPanelProps<K extends string | number> {
  sections: readonly ThemePagerSectionSummary<K>[]
  onOpenSection: (key: K) => void
}

export function ThemeOverviewPanel<K extends string | number>({
  sections,
  onOpenSection,
}: ThemeOverviewPanelProps<K>) {
  if (sections.length === 0) return null

  const [heroSection, ...otherSections] = sections
  const rightStack = otherSections.slice(0, 2)
  const bottomGrid = otherSections.slice(2)

  const heroHasBriefing =
    heroSection.overview !== null && heroSection.readingTimeMin !== null

  const renderSecondaryCard = (section: ThemePagerSectionSummary<K>) => {
    const hasBriefing = section.overview !== null && section.readingTimeMin !== null

    return (
      <button
        key={String(section.key)}
        type="button"
        onClick={() => onOpenSection(section.key)}
        className="kiosque-card group flex h-full w-full flex-col justify-between p-4 text-left cursor-pointer sm:p-5"
        style={{
          borderColor: section.isLive ? 'var(--accent)' : undefined,
        }}
      >
        <div>
          <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[10.5px]">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="font-semibold tracking-wider uppercase"
                style={{ color: hasBriefing || section.isLive ? 'var(--accent)' : 'var(--ink-muted)' }}
              >
                {section.numberLabel} / {section.name}
              </span>
              {section.isPublic && (
                <GlobeIcon
                  className="h-3 w-3 shrink-0"
                  style={{ color: 'var(--accent)' }}
                  aria-label="Rubrique publique"
                />
              )}
              {section.isLive && (
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                  style={{ backgroundColor: 'var(--accent-acid)' }}
                  aria-label="Actualisation en cours"
                />
              )}
              {!section.isLive && section.hasError && (
                <AlertTriangleIcon
                  className="h-3 w-3 shrink-0"
                  style={{ color: 'var(--danger)' }}
                  aria-label="Erreur sur cette rubrique"
                />
              )}
            </div>

            <span className="shrink-0 uppercase" style={{ color: 'var(--ink-muted)' }}>
              {hasBriefing ? `${section.readingTimeMin} min` : 'Vide'}
            </span>
          </div>

          <h3 className="font-display mb-1.5 text-base leading-snug font-bold transition-colors group-hover:text-[var(--accent)] sm:text-[17px]">
            {section.topHeadlines?.[0] || section.name}
          </h3>

          {hasBriefing ? (
            <p
              className="line-clamp-3 text-[13px] leading-relaxed"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {section.overview}
            </p>
          ) : (
            <p className="text-xs italic" style={{ color: 'var(--ink-muted)' }}>
              Aucune édition publiée. Ouvrir pour configurer ou actualiser.
            </p>
          )}
        </div>

        <div
          className="mt-3 flex items-center justify-between border-t border-dashed pt-2.5 font-mono text-[10.5px]"
          style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
        >
          <span>
            {hasBriefing && section.createdAt
              ? formatShortDate(section.createdAt)
              : 'À composer'}
          </span>
          <span
            className="font-semibold transition-transform group-hover:translate-x-0.5"
            style={{ color: 'var(--accent)' }}
          >
            Ouvrir →
          </span>
        </div>
      </button>
    )
  }

  return (
    <div className="grid grid-cols-1 gap-3.5 md:grid-cols-12">
      {/* Hero Bento Card (Rubrique 01 — Deep Duck-Teal + Chartreuse Spine) */}
      <button
        type="button"
        onClick={() => onOpenSection(heroSection.key)}
        className={`kiosque-hero kiosque-hero-interactive group flex w-full flex-col justify-between p-5 text-left cursor-pointer sm:p-6 ${
          rightStack.length > 0 ? 'md:col-span-7 md:row-span-2' : 'md:col-span-12'
        }`}
      >
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded px-2.5 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-wider"
              style={{
                backgroundColor: 'var(--accent-acid)',
                color: 'var(--accent-acid-ink)',
              }}
            >
              <span>À la Une</span>
              {heroHasBriefing && <span>· {heroSection.readingTimeMin} min</span>}
            </span>

            <div className="flex items-center gap-2">
              {heroSection.isPublic && (
                <GlobeIcon
                  className="h-3.5 w-3.5"
                  style={{ color: 'var(--accent-acid)' }}
                  aria-label="Rubrique publique"
                />
              )}
              {heroSection.isLive && (
                <span className="kiosque-eq" aria-label="Actualisation en cours">
                  <span />
                  <span />
                  <span />
                </span>
              )}
              {!heroSection.isLive && heroSection.hasError && (
                <AlertTriangleIcon
                  className="h-3.5 w-3.5"
                  style={{ color: 'var(--accent-acid)' }}
                  aria-label="Erreur sur cette rubrique"
                />
              )}
            </div>
          </div>

          <h2
            className="font-display mb-2.5 text-2xl leading-tight font-extrabold sm:text-[26px]"
            style={{ color: 'var(--hero-ink)' }}
          >
            {heroSection.name}
          </h2>

          {heroHasBriefing ? (
            <p
              className="text-sm leading-relaxed sm:text-[15px]"
              style={{ color: 'var(--hero-ink-2)' }}
            >
              {heroSection.overview}
            </p>
          ) : (
            <p className="text-sm italic" style={{ color: 'var(--hero-muted)' }}>
              Aucune édition publiée pour cette rubrique. Ouvrir pour configurer les sources ou
              lancer une actualisation.
            </p>
          )}

          {heroSection.topHeadlines && heroSection.topHeadlines.length > 0 && (
            <ul
              className="mt-4 space-y-2 border-t border-dashed pt-3.5 text-[13px]"
              style={{
                borderColor: 'var(--hero-divider)',
                color: 'var(--hero-ink-2)',
              }}
            >
              {heroSection.topHeadlines.slice(0, 3).map((headline, idx) => (
                <li key={idx} className="flex items-baseline gap-2.5">
                  <span
                    className="shrink-0 font-mono text-[11px] font-bold"
                    style={{ color: 'var(--accent-acid)' }}
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="line-clamp-1">{headline}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div
          className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-3 font-mono text-[11px]"
          style={{
            borderColor: 'var(--hero-divider)',
            color: 'var(--hero-muted)',
          }}
        >
          <span className="truncate">
            {heroSection.sourceDomains && heroSection.sourceDomains.length > 0
              ? heroSection.sourceDomains.slice(0, 3).join(' · ')
              : heroHasBriefing && heroSection.createdAt
                ? formatShortDate(heroSection.createdAt)
                : 'Aucune édition'}
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-1 font-bold uppercase tracking-wider"
            style={{ color: 'var(--accent-acid)' }}
          >
            <span>Lire</span>
            <span className="inline-block transition-transform duration-150 group-hover:translate-x-1">
              →
            </span>
          </span>
        </div>
      </button>

      {/* Right Column Stacked Bento Cards (Rubriques 02 & 03) */}
      {rightStack.map((section) => (
        <div
          key={String(section.key)}
          className={rightStack.length === 1 ? 'md:col-span-5 md:row-span-2' : 'md:col-span-5'}
        >
          {renderSecondaryCard(section)}
        </div>
      ))}

      {/* Bottom Pairs (Rubriques 04+) */}
      {bottomGrid.map((section) => (
        <div key={String(section.key)} className="md:col-span-6">
          {renderSecondaryCard(section)}
        </div>
      ))}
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
      ? 'Retour à La Une'
      : prevSection
        ? `${prevSection.numberLabel} · ${prevSection.name}`
        : canGoPrevTheme && prevTheme
          ? `Thème préc. : ${prevTheme.name}`
          : 'Précédent'
  const prevCompactLabel =
    prevKey === OVERVIEW_PAGE_KEY
      ? 'La Une'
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
      ? `${subtopicPosition}/${totalSubtopics}`
      : themePosition && totalThemes
        ? `Thème ${themePosition}/${totalThemes}`
        : 'Fin du thème'
    : subtopicPosition === 0
      ? 'La Une'
      : `${subtopicPosition}/${totalSubtopics}`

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
      className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-5"
      style={{ borderColor: 'var(--border-rule)' }}
    >
      <button
        type="button"
        disabled={prevDisabled}
        onClick={handlePrevClick}
        title={canGoPrevTheme && prevTheme ? `Thème précédent : ${prevTheme.name}` : undefined}
        aria-label={
          canGoPrevTheme && prevTheme ? `Thème précédent : ${prevTheme.name}` : undefined
        }
        className="inline-flex max-w-[44%] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
        style={{
          borderColor: 'var(--border-strong)',
          backgroundColor: 'var(--bg-surface)',
          color: 'var(--ink-secondary)',
        }}
      >
        <span aria-hidden="true">←</span>
        <span className="truncate sm:hidden">{prevCompactLabel}</span>
        <span className="hidden truncate sm:inline">{prevFullLabel}</span>
      </button>

      <span
        className="order-3 w-full text-center font-mono text-[10.5px] uppercase tracking-wider sm:order-2 sm:w-auto"
        style={{ color: 'var(--ink-muted)' }}
      >
        {canGoNextTheme ? (
          <>
            <span className="sm:hidden">{centerCompactLabel}</span>
            <span className="hidden sm:inline">Fin du thème · ← / →</span>
          </>
        ) : isLastPage ? (
          <span>Édition terminée</span>
        ) : (
          <>
            <span className="sm:hidden">{centerCompactLabel}</span>
            <span className="hidden sm:inline">
              {centerCompactLabel} · ← / →
            </span>
          </>
        )}
      </span>

      {canGoNextTheme && nextTheme ? (
        <button
          type="button"
          onClick={onNavigateNextTheme}
          title={`Passer au thème suivant : ${nextTheme.name}`}
          aria-label={`Thème suivant : ${nextTheme.name}`}
          className="kiosque-cta order-2 inline-flex max-w-[50%] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer sm:order-3"
        >
          <span className="truncate sm:hidden">{nextTheme.name}</span>
          <span className="hidden truncate sm:inline">Thème suivant : {nextTheme.name}</span>
          <span aria-hidden="true">→</span>
        </button>
      ) : isLastPage && resolvedIsPaged ? (
        <button
          type="button"
          onClick={onBackToOverview}
          className="order-2 inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer sm:order-3"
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
            color: 'var(--ink-muted)',
          }}
        >
          <span className="truncate">Suivant</span>
          <span aria-hidden="true">→</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => nextKey !== null && onNavigate(nextKey)}
          className="order-2 inline-flex max-w-[50%] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer sm:order-3"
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
