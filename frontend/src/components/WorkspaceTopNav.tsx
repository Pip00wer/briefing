import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import type { WorkspaceSelection } from '../lib/workspaceSelection'
import type { ThemeRead, TopicRead } from '../types/api'
import {
  MenuIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SlidersIcon,
  SunIcon,
} from './Icons'

interface WorkspaceTopNavProps {
  themes: readonly ThemeRead[]
  standaloneTopics: readonly TopicRead[]
  selection: WorkspaceSelection | null
  activeTopicParentThemeId: number | null
  colorMode: 'light' | 'dark'
  activeModelId: string | null
  canRefreshAll: boolean
  isAnyRefreshRunning: boolean
  isBatchRefreshing: boolean
  batchProgress: BatchRefreshProgress | null
  activeStreamLabel?: string | null
  refreshDetailsOpen: boolean
  hasRefreshDetails: boolean
  onSelect: (selection: WorkspaceSelection) => void
  onOpenDrawer: () => void
  onCreateTheme: () => void
  onCreateStandaloneTopic: () => void
  onOpenCommandPalette: () => void
  onOpenModels: () => void
  onToggleColorMode: () => void
  onRefreshAll: () => void
  onCancelRefresh: () => void
  onToggleRefreshDetails: () => void
}

function formatShortModelName(modelId: string): string {
  return modelId.replace(/^models\//, '').replace(/^gemini-/, '')
}

export function WorkspaceTopNav({
  themes,
  standaloneTopics,
  selection,
  activeTopicParentThemeId,
  colorMode,
  activeModelId,
  canRefreshAll,
  isAnyRefreshRunning,
  isBatchRefreshing,
  batchProgress,
  activeStreamLabel,
  refreshDetailsOpen,
  hasRefreshDetails,
  onSelect,
  onOpenDrawer,
  onCreateTheme,
  onCreateStandaloneTopic,
  onOpenCommandPalette,
  onOpenModels,
  onToggleColorMode,
  onRefreshAll,
  onCancelRefresh,
  onToggleRefreshDetails,
}: WorkspaceTopNavProps) {
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const createMenuRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const activeButtonRef = useRef<HTMLButtonElement | null>(null)
  const [sliderStyle, setSliderStyle] = useState<{
    left: number
    width: number
    visible: boolean
  }>({ left: 0, width: 0, visible: false })

  const activePillKey =
    selection?.kind === 'theme'
      ? `theme:${selection.id}`
      : selection?.kind === 'topic'
        ? activeTopicParentThemeId !== null
          ? `theme:${activeTopicParentThemeId}`
          : `topic:${selection.id}`
        : null

  const updateSlider = useCallback(() => {
    const track = trackRef.current
    const btn = activeButtonRef.current
    if (!track || !btn) {
      setSliderStyle((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }
    const left = btn.offsetLeft
    const width = btn.offsetWidth
    setSliderStyle({ left, width, visible: width > 0 })
  }, [])

  useLayoutEffect(() => {
    updateSlider()
  }, [activePillKey, themes, standaloneTopics, updateSlider])

  useEffect(() => {
    const track = trackRef.current
    if (!track || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateSlider)
      return () => window.removeEventListener('resize', updateSlider)
    }
    const observer = new ResizeObserver(updateSlider)
    observer.observe(track)
    return () => observer.disconnect()
  }, [updateSlider])

  useEffect(() => {
    if (!createMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(event.target as Node)) {
        setCreateMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCreateMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [createMenuOpen])

  const liveProgressText =
    isBatchRefreshing && batchProgress
      ? `${batchProgress.current}/${batchProgress.total}`
      : activeStreamLabel || 'En cours'

  const hasNavItems = themes.length > 0 || standaloneTopics.length > 0

  return (
    <header
      className="sticky top-0 z-30 border-b"
      style={{
        backgroundColor: 'var(--bg-nav)',
        borderColor: 'var(--border-rule)',
      }}
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        {/* Left: Sommaire Drawer Trigger + Brand */}
        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenDrawer}
            title="Ouvrir le sommaire et organiser"
            aria-label="Ouvrir le sommaire et organiser"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-secondary)',
            }}
          >
            <MenuIcon className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (themes.length > 0) {
                onSelect({ kind: 'theme', id: themes[0].id })
              } else if (standaloneTopics.length > 0) {
                onSelect({ kind: 'topic', id: standaloneTopics[0].id })
              }
            }}
            className="group flex items-center gap-2 cursor-pointer"
          >
            <span
              className="inline-block h-2.5 w-2.5 rounded-[3px] border border-black/20 transition-transform duration-200 group-hover:rotate-45 group-hover:scale-110"
              style={{ backgroundColor: 'var(--accent-acid)' }}
              aria-hidden="true"
            />
            <span className="font-display text-base font-extrabold tracking-tight sm:text-[17px]">
              Briefing
            </span>
          </button>
        </div>

        {/* Center: Sliding Pill Navigation Track */}
        {hasNavItems && (
          <div className="hidden min-w-0 flex-1 items-center justify-center gap-1.5 md:flex">
            <nav
              aria-label="Thèmes et sujets"
              className="no-scrollbar relative flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border p-0.5"
              ref={trackRef}
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-rule)',
              }}
            >
              {sliderStyle.visible && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0.5 bottom-0.5 rounded-full transition-all duration-250 ease-out"
                  style={{
                    left: 0,
                    width: `${sliderStyle.width}px`,
                    transform: `translateX(${sliderStyle.left}px)`,
                    backgroundColor: 'var(--ink-primary)',
                  }}
                />
              )}

              {themes.map((theme) => {
                const key = `theme:${theme.id}`
                const isActive = activePillKey === key
                return (
                  <button
                    key={key}
                    ref={isActive ? activeButtonRef : undefined}
                    type="button"
                    onClick={() => onSelect({ kind: 'theme', id: theme.id })}
                    className="relative z-10 shrink-0 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer"
                    style={{
                      color: isActive ? 'var(--bg-paper)' : 'var(--ink-muted)',
                    }}
                  >
                    {theme.name}
                  </button>
                )
              })}

              {themes.length > 0 && standaloneTopics.length > 0 && (
                <span
                  aria-hidden="true"
                  className="relative z-10 mx-0.5 h-3.5 w-px shrink-0"
                  style={{ backgroundColor: 'var(--border-strong)' }}
                />
              )}

              {standaloneTopics.map((topic) => {
                const key = `topic:${topic.id}`
                const isActive = activePillKey === key
                return (
                  <button
                    key={key}
                    ref={isActive ? activeButtonRef : undefined}
                    type="button"
                    onClick={() => onSelect({ kind: 'topic', id: topic.id })}
                    className="relative z-10 shrink-0 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer"
                    style={{
                      color: isActive ? 'var(--bg-paper)' : 'var(--ink-muted)',
                    }}
                  >
                    {topic.name}
                  </button>
                )
              })}
            </nav>

            <div className="relative shrink-0" ref={createMenuRef}>
              <button
                type="button"
                onClick={() => setCreateMenuOpen((prev) => !prev)}
                aria-expanded={createMenuOpen}
                aria-label="Créer un thème ou un sujet"
                title="Créer un thème ou un sujet"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                style={{
                  borderColor: createMenuOpen ? 'var(--accent)' : 'var(--border-strong)',
                  color: createMenuOpen ? 'var(--accent)' : 'var(--ink-muted)',
                }}
              >
                <PlusIcon className="h-3.5 w-3.5" />
              </button>

              {createMenuOpen && (
                <div
                  className="kiosque-pop absolute top-9 right-0 z-40 w-48 rounded-xl border p-1.5"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--popover-shadow)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCreateMenuOpen(false)
                      onCreateTheme()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <PlusIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                    <span>Nouveau thème</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateMenuOpen(false)
                      onCreateStandaloneTopic()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <PlusIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                    <span>Sujet indépendant</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Right: ⌘K, Models, Theme Toggle, Refresh / Live Capsule */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Recherche rapide (⌘K / Ctrl+K)"
            aria-label="Ouvrir la palette rapide"
            className="inline-flex h-8 items-center gap-1 rounded-lg border px-2 font-mono text-[11px] font-medium transition-colors hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-muted)',
            }}
          >
            <span>⌘K</span>
          </button>

          <button
            type="button"
            onClick={onOpenModels}
            title={
              activeModelId
                ? `Modèles IA (actif : ${activeModelId})`
                : 'Configurer les modèles IA'
            }
            aria-label="Configurer les modèles IA"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-secondary)',
            }}
          >
            <SlidersIcon className="h-3.5 w-3.5 shrink-0" />
            {activeModelId && (
              <span className="hidden max-w-[96px] truncate font-mono text-[10.5px] lg:inline">
                {formatShortModelName(activeModelId)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleColorMode}
            title={colorMode === 'dark' ? 'Passer en Kiosque Clair' : 'Passer en Kiosque Sombre'}
            aria-label={
              colorMode === 'dark' ? 'Activer le mode clair' : 'Activer le mode sombre'
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] cursor-pointer"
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

          {isAnyRefreshRunning ? (
            <div
              className="inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 font-mono text-[11px]"
              style={{
                backgroundColor: 'var(--hero-bg)',
                borderColor: 'var(--accent-acid)',
                color: 'var(--hero-ink)',
              }}
            >
              <span className="kiosque-eq" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="max-w-[84px] truncate font-semibold">{liveProgressText}</span>
              {hasRefreshDetails && (
                <button
                  type="button"
                  onClick={onToggleRefreshDetails}
                  aria-expanded={refreshDetailsOpen}
                  className="hidden text-[10px] underline-offset-2 hover:underline sm:inline cursor-pointer"
                  style={{ color: 'var(--hero-ink-2)' }}
                >
                  {refreshDetailsOpen ? 'Masquer' : 'Détails'}
                </button>
              )}
              <button
                type="button"
                onClick={onCancelRefresh}
                className="rounded px-1.5 py-0.5 text-[10px] font-bold transition-opacity hover:opacity-90 cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-acid)',
                  color: 'var(--accent-acid-ink)',
                }}
              >
                Stop
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onRefreshAll}
              disabled={!canRefreshAll}
              title={
                canRefreshAll
                  ? 'Actualiser toutes les rubriques avec sources'
                  : 'Ajoutez une source à une rubrique avant d’actualiser'
              }
              className="kiosque-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            >
              <RefreshIcon className="kiosque-spin h-3.5 w-3.5" />
              <span className="hidden sm:inline">Actualiser</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile horizontal pill bar */}
      {hasNavItems && (
        <div
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-t px-4 py-2 md:hidden"
          style={{ borderColor: 'var(--border-rule)' }}
        >
          {themes.map((theme) => {
            const isActive = activePillKey === `theme:${theme.id}`
            return (
              <button
                key={`m-theme:${theme.id}`}
                type="button"
                onClick={() => onSelect({ kind: 'theme', id: theme.id })}
                className="shrink-0 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: isActive ? 'var(--ink-primary)' : 'var(--bg-subtle)',
                  color: isActive ? 'var(--bg-paper)' : 'var(--ink-secondary)',
                }}
              >
                {theme.name}
              </button>
            )
          })}
          {standaloneTopics.map((topic) => {
            const isActive = activePillKey === `topic:${topic.id}`
            return (
              <button
                key={`m-topic:${topic.id}`}
                type="button"
                onClick={() => onSelect({ kind: 'topic', id: topic.id })}
                className="shrink-0 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: isActive ? 'var(--ink-primary)' : 'var(--bg-subtle)',
                  color: isActive ? 'var(--bg-paper)' : 'var(--ink-secondary)',
                }}
              >
                {topic.name}
              </button>
            )
          })}
        </div>
      )}
    </header>
  )
}
