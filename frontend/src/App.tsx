import { useCallback, useEffect, useState } from 'react'
import { MoonIcon, SidebarIcon, SlidersIcon, SunIcon } from './components/Icons'
import { ModelsPanel } from './components/ModelsPanel'
import { PublicBriefingPage } from './components/PublicBriefingPage'
import { PublicThemePage } from './components/PublicThemePage'
import { TopicWorkspace } from './components/TopicWorkspace'
import { getModelsOverview } from './lib/api'
import { parsePublicRoute } from './lib/publicRoutes'
import { saveSelection } from './lib/workspaceSelection'
import type { AIModelsOverviewRead, ThemeRead, TopicDetailRead } from './types/api'

type Theme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'briefing-theme'
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'briefing-sidebar-collapsed'

function getInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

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

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(getInitialSidebarCollapsed)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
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
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(sidebarCollapsed))
    } catch {
      // Ignore storage access errors
    }
  }, [sidebarCollapsed])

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
        ? 'aucun sous-thème public'
        : `${cloned.topic_count} sous-thème${cloned.topic_count > 1 ? 's' : ''} public${cloned.topic_count > 1 ? 's' : ''}`
    setClonedRedirect({
      themeId: cloned.id,
      message: `Thème « ${cloned.name} » cloné (${subtopicLabel}).`,
    })
    navigateTo('/')
  }

  const isWorkspaceView = !publicRoute && !showModels

  return (
    <div className="min-h-screen px-4 py-6 sm:px-6 sm:py-10">
      <div className={`mx-auto ${isWorkspaceView ? 'max-w-6xl' : 'max-w-3xl'}`}>
        {/* Editorial Masthead */}
        <header
          className="mb-7 flex items-center justify-between gap-4 border-b-2 pb-4"
          style={{ borderColor: 'var(--ink-primary)' }}
        >
          <div className="flex items-center gap-3">
            {isWorkspaceView && (
              <>
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen((prev) => !prev)}
                  aria-expanded={mobileSidebarOpen}
                  aria-label="Ouvrir le menu des rubriques"
                  title="Rubriques"
                  className="inline-flex items-center justify-center rounded-lg border p-2 transition-colors lg:hidden cursor-pointer"
                  style={{
                    borderColor: mobileSidebarOpen ? 'var(--accent)' : 'var(--border-rule)',
                    backgroundColor: mobileSidebarOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: mobileSidebarOpen ? 'var(--accent)' : 'var(--ink-secondary)',
                  }}
                >
                  <SidebarIcon className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarCollapsed((prev) => !prev)}
                  aria-pressed={!sidebarCollapsed}
                  aria-label={
                    sidebarCollapsed ? 'Afficher la barre latérale' : 'Masquer la barre latérale'
                  }
                  title={sidebarCollapsed ? 'Afficher le sommaire' : 'Masquer le sommaire'}
                  className="hidden items-center justify-center rounded-lg border p-2 transition-colors lg:inline-flex cursor-pointer"
                  style={{
                    borderColor: !sidebarCollapsed ? 'var(--border-rule)' : 'var(--accent)',
                    backgroundColor: sidebarCollapsed ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: sidebarCollapsed ? 'var(--accent)' : 'var(--ink-secondary)',
                  }}
                >
                  <SidebarIcon className="h-4 w-4" />
                </button>
              </>
            )}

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
          </div>

          <div className="flex items-center gap-2">
            {!publicRoute && (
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
          {publicRoute?.kind === 'theme' ? (
            <PublicThemePage
              slug={publicRoute.slug}
              onNavigateHome={() => navigateTo('/')}
              onThemeCloned={handleThemeCloned}
            />
          ) : publicRoute?.kind === 'topic' ? (
            <PublicBriefingPage
              slug={publicRoute.slug}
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
                  onOpenPublicThemeSlug={(slug) =>
                    navigateTo(`/p/theme/${encodeURIComponent(slug)}`)
                  }
                  initialTopicId={clonedRedirect?.topicId ?? null}
                  initialThemeId={clonedRedirect?.themeId ?? null}
                  initialNotice={clonedRedirect?.message ?? null}
                  onConsumeInitialSelection={clearClonedRedirect}
                  sidebarCollapsed={sidebarCollapsed}
                  mobileSidebarOpen={mobileSidebarOpen}
                  onCloseMobileSidebar={() => setMobileSidebarOpen(false)}
                />
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
