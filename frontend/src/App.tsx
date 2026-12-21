import { useCallback, useEffect, useState } from 'react'
import { MoonIcon, SlidersIcon, SunIcon } from './components/Icons'
import { ModelsPanel } from './components/ModelsPanel'
import { PublicBriefingPage } from './components/PublicBriefingPage'
import { ACTIVE_TOPIC_STORAGE_KEY, TopicWorkspace } from './components/TopicWorkspace'
import { getModelsOverview } from './lib/api'
import type { AIModelsOverviewRead, TopicDetailRead } from './types/api'

type Theme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'briefing-theme'

function getInitialTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') {
      return saved
    }
  } catch {
    // Ignore storage access errors
  }
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

function parsePublicSlug(pathname: string): string | null {
  const match = pathname.match(/^\/p\/([^/]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const [showModels, setShowModels] = useState(false)
  const [activeModelId, setActiveModelId] = useState<string | null>(null)
  const [clonedRedirect, setClonedRedirect] = useState<{
    topicId: number
    message: string
  } | null>(null)

  const publicSlug = parsePublicSlug(pathname)

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Ignore storage access errors
    }
  }, [theme])

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (publicSlug) return
    let active = true
    getModelsOverview(false)
      .then((data) => {
        if (active) {
          setActiveModelId(data.primary_model)
        }
      })
      .catch(() => {
        // Ignore silent header badge preload failures
      })
    return () => {
      active = false
    }
  }, [publicSlug])

  const navigateTo = (targetPath: string) => {
    setShowModels(false)
    if (targetPath === pathname) return
    window.history.pushState(null, '', targetPath)
    setPathname(targetPath)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleModelsOverviewUpdated = useCallback((overview: AIModelsOverviewRead) => {
    setActiveModelId(overview.primary_model)
  }, [])

  const clearClonedRedirect = useCallback(() => {
    setClonedRedirect(null)
  }, [])

  const handleTopicCloned = (cloned: TopicDetailRead) => {
    try {
      window.localStorage.setItem(ACTIVE_TOPIC_STORAGE_KEY, String(cloned.id))
    } catch {
      // Ignore storage access errors
    }
    const sourceLabel =
      cloned.source_count === 0
        ? 'aucune source publique'
        : `${cloned.source_count} source${cloned.source_count > 1 ? 's' : ''} publique${cloned.source_count > 1 ? 's' : ''}`
    setClonedRedirect({
      topicId: cloned.id,
      message: `Sujet « ${cloned.name} » cloné (${sourceLabel}).`,
    })
    navigateTo('/')
  }

  return (
    <div className="min-h-screen px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-3xl">
        {/* Editorial Masthead */}
        <header
          className="mb-7 flex items-center justify-between gap-4 border-b-2 pb-4"
          style={{ borderColor: 'var(--ink-primary)' }}
        >
          <button
            type="button"
            onClick={() => navigateTo('/')}
            className="text-left cursor-pointer"
          >
            <span className="font-editorial block text-2xl font-bold tracking-tight sm:text-3xl">
              Briefing Personnel
            </span>
            <span
              className="block text-xs tracking-wide uppercase"
              style={{ color: 'var(--ink-muted)' }}
            >
              Édition éphémère · Lecture en 3 minutes
            </span>
          </button>

          <div className="flex items-center gap-2">
            {!publicSlug && (
              <button
                type="button"
                onClick={() => setShowModels((prev) => !prev)}
                aria-pressed={showModels}
                title={
                  activeModelId
                    ? `Modèles IA (actif : ${activeModelId})`
                    : 'Configurer les modèles IA et quotas'
                }
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer"
                style={{
                  borderColor: showModels ? 'var(--accent)' : 'var(--border-rule)',
                  backgroundColor: showModels ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  color: showModels ? 'var(--accent)' : 'var(--ink-secondary)',
                }}
              >
                <SlidersIcon className="h-3.5 w-3.5" />
                <span>Modèles IA</span>
                {activeModelId && (
                  <span
                    className="hidden max-w-[120px] truncate rounded px-1.5 py-0.5 font-mono text-[10px] sm:inline"
                    style={{
                      backgroundColor: showModels ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    {activeModelId}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Activer le mode sombre' : 'Activer le mode clair'}
              title={theme === 'light' ? 'Mode sombre' : 'Mode clair'}
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer"
              style={{
                borderColor: 'var(--border-rule)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-secondary)',
              }}
            >
              {theme === 'light' ? (
                <>
                  <MoonIcon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Nuit</span>
                </>
              ) : (
                <>
                  <SunIcon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Papier</span>
                </>
              )}
            </button>
          </div>
        </header>

        <main>
          {publicSlug ? (
            <PublicBriefingPage
              slug={publicSlug}
              onNavigateHome={() => navigateTo('/')}
              onTopicCloned={handleTopicCloned}
            />
          ) : (
            <>
              {showModels && (
                <ModelsPanel
                  onClose={() => setShowModels(false)}
                  onOverviewUpdated={handleModelsOverviewUpdated}
                />
              )}
              <div className={showModels ? 'hidden' : undefined}>
                <TopicWorkspace
                  onOpenPublicSlug={(slug) => navigateTo(`/p/${encodeURIComponent(slug)}`)}
                  initialTopicId={clonedRedirect?.topicId ?? null}
                  initialNotice={clonedRedirect?.message ?? null}
                  onConsumeInitialSelection={clearClonedRedirect}
                />
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
