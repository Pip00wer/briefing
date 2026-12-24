import { useCallback, useEffect, useState } from 'react'
import { MoonIcon, SunIcon } from './components/Icons'
import { ModelsPanel } from './components/ModelsPanel'
import { PublicBriefingPage } from './components/PublicBriefingPage'
import { PublicThemePage } from './components/PublicThemePage'
import { SlideOverDrawer } from './components/SlideOverDrawer'
import { TopicWorkspace } from './components/TopicWorkspace'
import { getModelsOverview } from './lib/api'
import { parsePublicRoute } from './lib/publicRoutes'
import { saveSelection } from './lib/workspaceSelection'
import type { AIModelsOverviewRead, ThemeRead, TopicDetailRead } from './types/api'

type ColorMode = 'light' | 'dark'

const THEME_STORAGE_KEY = 'briefing-theme'

function getInitialTheme(): ColorMode {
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

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const [colorMode, setColorMode] = useState<ColorMode>(getInitialTheme)
  const [showModels, setShowModels] = useState(false)
  const [activeModelId, setActiveModelId] = useState<string | null>(null)
  const [clonedRedirect, setClonedRedirect] = useState<{
    topicId?: number
    themeId?: number
    message: string
  } | null>(null)

  const publicRoute = parsePublicRoute(pathname)

  useEffect(() => {
    const root = document.documentElement
    if (colorMode === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, colorMode)
    } catch {
      // Ignore storage access errors
    }
  }, [colorMode])

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (publicRoute) return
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
  }, [publicRoute])

  const navigateTo = (targetPath: string) => {
    setShowModels(false)
    if (targetPath === pathname) return
    window.history.pushState(null, '', targetPath)
    setPathname(targetPath)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const toggleColorMode = useCallback(() => {
    setColorMode((prev) => (prev === 'light' ? 'dark' : 'light'))
  }, [])

  const handleModelsOverviewUpdated = useCallback((overview: AIModelsOverviewRead) => {
    setActiveModelId(overview.primary_model)
  }, [])

  const clearClonedRedirect = useCallback(() => {
    setClonedRedirect(null)
  }, [])

  const handleTopicCloned = (cloned: TopicDetailRead) => {
    saveSelection({ kind: 'topic', id: cloned.id })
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

  const handleThemeCloned = (cloned: ThemeRead) => {
    saveSelection({ kind: 'theme', id: cloned.id })
    const subtopicLabel =
      cloned.topic_count === 0
        ? 'aucune rubrique publique'
        : `${cloned.topic_count} rubrique${cloned.topic_count > 1 ? 's' : ''} publique${cloned.topic_count > 1 ? 's' : ''}`
    setClonedRedirect({
      themeId: cloned.id,
      message: `Thème « ${cloned.name} » cloné (${subtopicLabel}).`,
    })
    navigateTo('/')
  }

  if (publicRoute) {
    return (
      <div className="min-h-screen">
        <header
          className="sticky top-0 z-30 border-b"
          style={{
            backgroundColor: 'var(--bg-nav)',
            borderColor: 'var(--border-rule)',
          }}
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
            <button
              type="button"
              onClick={() => navigateTo('/')}
              className="group flex items-center gap-2 cursor-pointer"
            >
              <span
                className="inline-block h-2.5 w-2.5 rounded-[3px] border border-black/20 transition-transform duration-200 group-hover:rotate-45"
                style={{ backgroundColor: 'var(--accent-acid)' }}
                aria-hidden="true"
              />
              <span className="font-display text-base font-extrabold tracking-tight sm:text-[17px]">
                Briefing
              </span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleColorMode}
                aria-label={
                  colorMode === 'dark' ? 'Activer le mode clair' : 'Activer le mode sombre'
                }
                title={colorMode === 'dark' ? 'Kiosque Clair' : 'Kiosque Sombre'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {colorMode === 'dark' ? (
                  <SunIcon className="h-3.5 w-3.5" />
                ) : (
                  <MoonIcon className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => navigateTo('/')}
                className="inline-flex h-8 items-center rounded-lg border px-3 text-xs font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)',
                }}
              >
                Mon espace
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6 sm:py-9">
          {publicRoute.kind === 'theme' ? (
            <PublicThemePage
              slug={publicRoute.slug}
              onNavigateHome={() => navigateTo('/')}
              onThemeCloned={handleThemeCloned}
            />
          ) : (
            <PublicBriefingPage
              slug={publicRoute.slug}
              onNavigateHome={() => navigateTo('/')}
              onTopicCloned={handleTopicCloned}
            />
          )}
        </main>
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <TopicWorkspace
        onOpenPublicSlug={(slug) => navigateTo(`/p/${encodeURIComponent(slug)}`)}
        onOpenPublicThemeSlug={(slug) => navigateTo(`/p/theme/${encodeURIComponent(slug)}`)}
        initialTopicId={clonedRedirect?.topicId ?? null}
        initialThemeId={clonedRedirect?.themeId ?? null}
        initialNotice={clonedRedirect?.message ?? null}
        onConsumeInitialSelection={clearClonedRedirect}
        colorMode={colorMode}
        onToggleColorMode={toggleColorMode}
        activeModelId={activeModelId}
        onOpenModels={() => setShowModels(true)}
      />

      <SlideOverDrawer
        open={showModels}
        onClose={() => setShowModels(false)}
        title="Modèles IA & Quotas"
        subtitle="Sélection du modèle principal, fallback et suivi de consommation"
        side="right"
        widthClass="max-w-2xl"
      >
        <ModelsPanel
          embedded
          onClose={() => setShowModels(false)}
          onOverviewUpdated={handleModelsOverviewUpdated}
        />
      </SlideOverDrawer>
    </div>
  )
}
