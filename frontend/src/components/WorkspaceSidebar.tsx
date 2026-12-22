import { useEffect, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import type { WorkspaceSelection } from '../lib/workspaceSelection'
import type { ThemeRead, TopicRead } from '../types/api'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  PlusIcon,
  RefreshIcon,
} from './Icons'

const EXPANDED_THEMES_STORAGE_KEY = 'briefing-expanded-themes'

function loadCollapsedThemeIds(): Set<number> {
  try {
    const raw = window.localStorage.getItem(EXPANDED_THEMES_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((id): id is number => typeof id === 'number' && Number.isInteger(id)))
  } catch {
    return new Set()
  }
}

interface WorkspaceSidebarProps {
  themes: ThemeRead[]
  standaloneTopics: TopicRead[]
  selection: WorkspaceSelection | null
  collapsed: boolean
  mobileOpen: boolean
  onCloseMobile: () => void
  onSelect: (selection: WorkspaceSelection) => void
  onCreateThemeClick: () => void
  onCreateTopicClick: (themeId: number | null) => void
  onMoveTheme: (themeId: number, direction: 'up' | 'down') => void
  onMoveTopic: (themeId: number | null, topicId: number, direction: 'up' | 'down') => void
  canRefreshAll: boolean
  refreshableCount: number
  isAnyRefreshRunning: boolean
  isRefreshingAll: boolean
  batchProgress: BatchRefreshProgress | null
  onRefreshAll: () => void
  onCancelRefreshAll: () => void
  isReordering: boolean
}

export function WorkspaceSidebar({
  themes,
  standaloneTopics,
  selection,
  collapsed,
  mobileOpen,
  onCloseMobile,
  onSelect,
  onCreateThemeClick,
  onCreateTopicClick,
  onMoveTheme,
  onMoveTopic,
  canRefreshAll,
  refreshableCount,
  isAnyRefreshRunning,
  isRefreshingAll,
  batchProgress,
  onRefreshAll,
  onCancelRefreshAll,
  isReordering,
}: WorkspaceSidebarProps) {
  // Store collapsed theme IDs so themes are expanded by default.
  const [collapsedThemes, setCollapsedThemes] = useState<Set<number>>(loadCollapsedThemeIds)

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EXPANDED_THEMES_STORAGE_KEY,
        JSON.stringify(Array.from(collapsedThemes)),
      )
    } catch {
      // Ignore storage access errors
    }
  }, [collapsedThemes])

  // Auto-expand the parent theme when one of its subtopics is selected.
  useEffect(() => {
    if (selection?.kind !== 'topic') return
    const parent = themes.find((theme) => theme.topics.some((topic) => topic.id === selection.id))
    if (!parent) return
    setCollapsedThemes((prev) => {
      if (!prev.has(parent.id)) return prev
      const next = new Set(prev)
      next.delete(parent.id)
      return next
    })
  }, [selection, themes])

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMobile()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen, onCloseMobile])

  const toggleThemeExpanded = (themeId: number) => {
    setCollapsedThemes((prev) => {
      const next = new Set(prev)
      if (next.has(themeId)) {
        next.delete(themeId)
      } else {
        next.add(themeId)
      }
      return next
    })
  }

  const handleSelectAndCloseMobile = (next: WorkspaceSelection) => {
    onSelect(next)
    onCloseMobile()
  }

  const renderSidebarBody = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col">
      {isMobileDrawer && (
        <div
          className="mb-3 flex items-center justify-between border-b pb-3"
          style={{ borderColor: 'var(--border-rule)' }}
        >
          <span className="font-editorial text-lg font-semibold">Rubriques</span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Fermer le menu des rubriques"
            className="rounded-lg border p-1.5 cursor-pointer"
            style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Primary actions */}
      <div className="mb-4 flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              onCreateThemeClick()
              onCloseMobile()
            }}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-dashed px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              color: 'var(--ink-secondary)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>Thème</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onCreateTopicClick(null)
              onCloseMobile()
            }}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-dashed px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              color: 'var(--ink-secondary)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>Sujet</span>
          </button>
        </div>

        {isRefreshingAll && batchProgress ? (
          <button
            type="button"
            onClick={onCancelRefreshAll}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer"
            style={{
              borderColor: 'var(--accent)',
              color: 'var(--accent)',
              backgroundColor: 'var(--accent-soft)',
            }}
          >
            <span>
              Annuler ({batchProgress.current}/{batchProgress.total})
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              onRefreshAll()
              onCloseMobile()
            }}
            disabled={!canRefreshAll || isAnyRefreshRunning}
            title={
              !canRefreshAll
                ? 'Ajoutez au moins une source avant de tout actualiser'
                : isAnyRefreshRunning
                  ? 'Une actualisation est déjà en cours'
                  : `Actualiser séquentiellement ${refreshableCount} rubrique(s)`
            }
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-primary)',
            }}
          >
            <RefreshIcon className="h-3.5 w-3.5" />
            <span>Tout actualiser</span>
          </button>
        )}
      </div>

      {/* Navigation list (zero unread counters) */}
      <nav aria-label="Rubriques de veille" className="flex-1 space-y-4 overflow-y-auto pr-0.5">
        {themes.length > 0 && (
          <div>
            <p
              className="mb-1.5 px-2 text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--ink-muted)' }}
            >
              Thèmes
            </p>
            <ul className="space-y-1">
              {themes.map((theme, themeIdx) => {
                const isExpanded = !collapsedThemes.has(theme.id)
                const isThemeSelected =
                  selection?.kind === 'theme' && selection.id === theme.id
                return (
                  <li key={theme.id}>
                    <div
                      className="group flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors"
                      style={{
                        backgroundColor: isThemeSelected ? 'var(--accent-soft)' : 'transparent',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleThemeExpanded(theme.id)}
                        aria-expanded={isExpanded}
                        aria-label={
                          isExpanded
                            ? `Replier le thème ${theme.name}`
                            : `Déplier le thème ${theme.name}`
                        }
                        className="rounded p-0.5 hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {isExpanded ? (
                          <ChevronDownIcon className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRightIcon className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          handleSelectAndCloseMobile({ kind: 'theme', id: theme.id })
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-sm font-medium cursor-pointer"
                        style={{
                          color: isThemeSelected ? 'var(--accent)' : 'var(--ink-primary)',
                        }}
                      >
                        <FolderIcon className="h-3.5 w-3.5 shrink-0 opacity-75" />
                        <span className="truncate">{theme.name}</span>
                        {theme.is_public && (
                          <GlobeIcon
                            className="h-3 w-3 shrink-0 opacity-70"
                            aria-label="Thème public"
                          />
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            onCreateTopicClick(theme.id)
                            onCloseMobile()
                          }}
                          title={`Ajouter un sous-thème dans ${theme.name}`}
                          aria-label={`Ajouter un sous-thème dans ${theme.name}`}
                          className="rounded p-0.5 hover:text-[var(--accent)] cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                        </button>
                        {themes.length > 1 && (
                          <>
                            <button
                              type="button"
                              disabled={themeIdx === 0 || isReordering}
                              onClick={() => onMoveTheme(theme.id, 'up')}
                              title="Monter ce thème"
                              aria-label={`Monter le thème ${theme.name}`}
                              className="rounded p-0.5 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <ArrowUpIcon className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={themeIdx === themes.length - 1 || isReordering}
                              onClick={() => onMoveTheme(theme.id, 'down')}
                              title="Descendre ce thème"
                              aria-label={`Descendre le thème ${theme.name}`}
                              className="rounded p-0.5 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <ArrowDownIcon className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <ul
                        className="mt-0.5 ml-3.5 space-y-0.5 border-l pl-2.5"
                        style={{ borderColor: 'var(--border-rule)' }}
                      >
                        {theme.topics.length === 0 ? (
                          <li className="px-2 py-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                            Aucun sous-thème
                          </li>
                        ) : (
                          theme.topics.map((subtopic, subIdx) => {
                            const isSubSelected =
                              selection?.kind === 'topic' && selection.id === subtopic.id
                            return (
                              <li
                                key={subtopic.id}
                                className="group flex items-center gap-1 rounded-md px-2 py-1 transition-colors"
                                style={{
                                  backgroundColor: isSubSelected
                                    ? 'var(--accent)'
                                    : 'transparent',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSelectAndCloseMobile({
                                      kind: 'topic',
                                      id: subtopic.id,
                                    })
                                  }
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] cursor-pointer"
                                  style={{
                                    color: isSubSelected ? '#ffffff' : 'var(--ink-secondary)',
                                    fontWeight: isSubSelected ? 500 : 400,
                                  }}
                                >
                                  <span className="truncate">{subtopic.name}</span>
                                  {subtopic.is_public && (
                                    <GlobeIcon
                                      className="h-3 w-3 shrink-0 opacity-75"
                                      aria-label="Sous-thème public"
                                    />
                                  )}
                                </button>

                                {theme.topics.length > 1 && (
                                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                    <button
                                      type="button"
                                      disabled={subIdx === 0 || isReordering}
                                      onClick={() => onMoveTopic(theme.id, subtopic.id, 'up')}
                                      title="Monter ce sous-thème"
                                      aria-label={`Monter le sous-thème ${subtopic.name}`}
                                      className="rounded p-0.5 disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                                      style={{
                                        color: isSubSelected ? '#ffffff' : 'var(--ink-muted)',
                                      }}
                                    >
                                      <ArrowUpIcon className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={
                                        subIdx === theme.topics.length - 1 || isReordering
                                      }
                                      onClick={() => onMoveTopic(theme.id, subtopic.id, 'down')}
                                      title="Descendre ce sous-thème"
                                      aria-label={`Descendre le sous-thème ${subtopic.name}`}
                                      className="rounded p-0.5 disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                                      style={{
                                        color: isSubSelected ? '#ffffff' : 'var(--ink-muted)',
                                      }}
                                    >
                                      <ArrowDownIcon className="h-3 w-3" />
                                    </button>
                                  </div>
                                )}
                              </li>
                            )
                          })
                        )}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {standaloneTopics.length > 0 && (
          <div>
            <p
              className="mb-1.5 px-2 text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--ink-muted)' }}
            >
              {themes.length > 0 ? 'Sujets indépendants' : 'Sujets'}
            </p>
            <ul className="space-y-0.5">
              {standaloneTopics.map((topic, idx) => {
                const isSelected = selection?.kind === 'topic' && selection.id === topic.id
                return (
                  <li
                    key={topic.id}
                    className="group flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors"
                    style={{
                      backgroundColor: isSelected ? 'var(--accent)' : 'transparent',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectAndCloseMobile({ kind: 'topic', id: topic.id })
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm cursor-pointer"
                      style={{
                        color: isSelected ? '#ffffff' : 'var(--ink-primary)',
                        fontWeight: isSelected ? 500 : 400,
                      }}
                    >
                      <span className="truncate">{topic.name}</span>
                      {topic.is_public && (
                        <GlobeIcon
                          className="h-3.5 w-3.5 shrink-0 opacity-80"
                          aria-label="Sujet public"
                        />
                      )}
                    </button>

                    {standaloneTopics.length > 1 && (
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          disabled={idx === 0 || isReordering}
                          onClick={() => onMoveTopic(null, topic.id, 'up')}
                          title="Monter ce sujet"
                          aria-label={`Monter le sujet ${topic.name}`}
                          className="rounded p-0.5 disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                          style={{ color: isSelected ? '#ffffff' : 'var(--ink-muted)' }}
                        >
                          <ArrowUpIcon className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === standaloneTopics.length - 1 || isReordering}
                          onClick={() => onMoveTopic(null, topic.id, 'down')}
                          title="Descendre ce sujet"
                          aria-label={`Descendre le sujet ${topic.name}`}
                          className="rounded p-0.5 disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                          style={{ color: isSelected ? '#ffffff' : 'var(--ink-muted)' }}
                        >
                          <ArrowDownIcon className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {themes.length === 0 && standaloneTopics.length === 0 && (
          <p className="px-2 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Créez un thème ou un sujet pour composer votre édition.
          </p>
        )}
      </nav>
    </div>
  )

  return (
    <>
      {/* Desktop collapsible sidebar */}
      {!collapsed && (
        <aside
          aria-label="Navigation des thèmes et sujets"
          className="hidden w-64 shrink-0 border-r pr-4 lg:block"
          style={{ borderColor: 'var(--border-rule)' }}
        >
          <div className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto">
            {renderSidebarBody(false)}
          </div>
        </aside>
      )}

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Rubriques de veille">
          <button
            type="button"
            aria-label="Fermer le panneau latéral"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/35 backdrop-blur-[1px]"
          />
          <aside
            className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r p-4 shadow-xl"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
            }}
          >
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}
    </>
  )
}
