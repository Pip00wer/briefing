import { useEffect, useState } from 'react'
import { ApiError, clonePublicTheme, getPublicThemeBriefing } from '../lib/api'
import { extractHostname, formatShortDate } from '../lib/security'
import type { PublicThemeBriefingRead, ThemeRead } from '../types/api'
import { BriefingView } from './BriefingView'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
} from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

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
  const [data, setData] = useState<PublicThemeBriefingRead | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cloning, setCloning] = useState(false)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const [clonedTheme, setClonedTheme] = useState<ThemeRead | null>(null)
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set())

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setCloning(false)
    setCloneError(null)
    setClonedTheme(null)
    setCollapsedSections(new Set())

    getPublicThemeBriefing(slug)
      .then((res) => {
        if (!active) return
        setData(res)
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ApiError && err.status === 404) {
          setError('Ce thème public est introuvable ou n’est plus partagé.')
        } else {
          setError(
            err instanceof Error ? err.message : 'Impossible de charger ce thème public.',
          )
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [slug])

  const handleClone = async () => {
    if (!data || cloning) return
    setCloning(true)
    setCloneError(null)
    try {
      const cloned = await clonePublicTheme(data.slug)
      if (onThemeCloned) {
        onThemeCloned(cloned)
      } else {
        setClonedTheme(cloned)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCloneError('Authentification requise pour cloner ce thème dans votre espace.')
      } else if (err instanceof ApiError && err.status === 404) {
        setCloneError('Ce thème public est introuvable ou n’est plus partagé.')
      } else {
        setCloneError(err instanceof Error ? err.message : 'Impossible de cloner ce thème.')
      }
    } finally {
      setCloning(false)
    }
  }

  const toggleSection = (sectionKey: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(sectionKey)) {
        next.delete(sectionKey)
      } else {
        next.add(sectionKey)
      }
      return next
    })
  }

  const expandSection = (sectionKey: string) => {
    setCollapsedSections((prev) => {
      if (!prev.has(sectionKey)) return prev
      const next = new Set(prev)
      next.delete(sectionKey)
      return next
    })
  }

  const allSectionKeys = data?.sections.map((section) => section.slug) ?? []
  const areAllCollapsed =
    allSectionKeys.length > 0 && allSectionKeys.every((key) => collapsedSections.has(key))

  const toggleAllSections = () => {
    if (areAllCollapsed) {
      setCollapsedSections(new Set())
    } else {
      setCollapsedSections(new Set(allSectionKeys))
    }
  }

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

      {!loading && data && (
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
            <div className="space-y-6">
              {/* Anchored Table of Contents */}
              <nav
                aria-label="Sommaire du thème public"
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
                  {data.sections.map((section, idx) => (
                    <a
                      key={section.slug}
                      href={`#public-section-${section.slug}`}
                      onClick={() => expandSection(section.slug)}
                      className="group flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs transition-colors hover:border-[var(--accent)]"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-paper)',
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
                          {section.name}
                        </span>
                      </div>

                      <span
                        className="shrink-0 text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {section.briefing
                          ? `${section.briefing.reading_time_min} min · ${formatShortDate(section.briefing.created_at)}`
                          : 'Aucune édition'}
                      </span>
                    </a>
                  ))}
                </div>
              </nav>

              {/* Public collapsible sections */}
              {data.sections.map((section, idx) => {
                const isCollapsed = collapsedSections.has(section.slug)
                return (
                  <section
                    key={section.slug}
                    id={`public-section-${section.slug}`}
                    className="scroll-mt-6 overflow-hidden rounded-xl border"
                    style={{
                      borderColor: 'var(--border-rule)',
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
                          onClick={() => toggleSection(section.slug)}
                          aria-expanded={!isCollapsed}
                          aria-label={
                            isCollapsed
                              ? `Déplier la section ${section.name}`
                              : `Replier la section ${section.name}`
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
                            <h2
                              className="font-editorial truncate text-xl font-bold tracking-tight"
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
                      </div>
                    </header>

                    {!isCollapsed && (
                      <div>
                        {section.sources.length > 0 && (
                          <div
                            className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-xs sm:px-7"
                            style={{
                              borderColor: 'var(--border-rule)',
                              color: 'var(--ink-muted)',
                            }}
                          >
                            <span>Sources publiques :</span>
                            {section.sources.map((src) => (
                              <SafeExternalLink
                                key={src.id}
                                url={src.url}
                                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 transition-colors hover:text-[var(--accent)]"
                              >
                                <span>{src.title || extractHostname(src.url)}</span>
                                <ExternalLinkIcon className="h-3 w-3" />
                              </SafeExternalLink>
                            ))}
                          </div>
                        )}

                        <BriefingView
                          topicName={section.name}
                          briefing={section.briefing}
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
      )}
    </div>
  )
}
