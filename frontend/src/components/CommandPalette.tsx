import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
  type CommandActionId,
  type CommandPaletteItem,
} from '../lib/commandPalette'
import type { ThemeRead, TopicRead } from '../types/api'
import { FolderIcon, SearchIcon } from './Icons'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  themes: readonly ThemeRead[]
  standaloneTopics: readonly TopicRead[]
  canRefreshAll: boolean
  isAnyRefreshRunning: boolean
  colorMode: 'light' | 'dark'
  onSelectTheme: (themeId: number) => void
  onSelectTopic: (topicId: number) => void
  onRunAction: (actionId: CommandActionId) => void
}

const KIND_BADGE: Record<CommandPaletteItem['kind'], string> = {
  theme: 'THÈME',
  subtopic: 'RUBRIQUE',
  topic: 'SUJET',
  action: 'ACTION',
}

export function CommandPalette({
  open,
  onClose,
  themes,
  standaloneTopics,
  canRefreshAll,
  isAnyRefreshRunning,
  colorMode,
  onSelectTheme,
  onSelectTopic,
  onRunAction,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const allItems = useMemo(
    () =>
      buildCommandPaletteItems({
        themes,
        standaloneTopics,
        canRefreshAll,
        isAnyRefreshRunning,
        colorMode,
      }),
    [themes, standaloneTopics, canRefreshAll, isAnyRefreshRunning, colorMode],
  )

  const filtered = useMemo(() => filterCommandPaletteItems(allItems, query), [allItems, query])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(0)
    }
  }, [activeIndex, filtered.length])

  const executeItem = (item: CommandPaletteItem) => {
    if (item.disabled) return
    onClose()
    if (item.kind === 'theme' && item.themeId !== undefined) {
      onSelectTheme(item.themeId)
    } else if ((item.kind === 'subtopic' || item.kind === 'topic') && item.topicId !== undefined) {
      onSelectTopic(item.topicId)
    } else if (item.kind === 'action' && item.actionId) {
      onRunAction(item.actionId)
    }
  }

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((prev) =>
          filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
        )
      } else if (event.key === 'Enter') {
        const chosen = filtered[activeIndex]
        if (chosen && !chosen.disabled) {
          event.preventDefault()
          executeItem(chosen)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Palette de commande rapide"
      data-modal-open="true"
    >
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="kiosque-pop relative z-10 w-full max-w-lg overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--popover-shadow)',
        }}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-rule)' }}
        >
          <SearchIcon className="h-4 w-4 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="Aller à un thème, une rubrique, un sujet ou une action…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--ink-muted)]"
            style={{ color: 'var(--ink-primary)' }}
          />
          <kbd
            className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px]"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-muted)',
            }}
          >
            ESC
          </kbd>
        </div>

        <ul className="max-h-[56vh] overflow-y-auto p-2" role="listbox">
          {filtered.length === 0 ? (
            <li
              className="px-3 py-8 text-center text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              Aucun résultat pour « {query} »
            </li>
          ) : (
            filtered.map((item, idx) => {
              const isActive = idx === activeIndex
              return (
                <li key={item.id} role="option" aria-selected={isActive}>
                  <button
                    type="button"
                    disabled={item.disabled}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => executeItem(item)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-subtle)' : 'transparent',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {item.kind === 'theme' && (
                        <FolderIcon
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--accent)' }}
                        />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{item.label}</div>
                        {item.subtitle && (
                          <div
                            className="truncate text-[11px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>

                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider"
                      style={{
                        backgroundColor:
                          isActive && item.kind !== 'action'
                            ? 'var(--accent-acid)'
                            : 'var(--bg-paper)',
                        color:
                          isActive && item.kind !== 'action'
                            ? 'var(--accent-acid-ink)'
                            : 'var(--ink-muted)',
                      }}
                    >
                      {KIND_BADGE[item.kind]}
                    </span>
                  </button>
                </li>
              )
            })
          )}
        </ul>

        <div
          className="flex items-center justify-between border-t px-4 py-2 font-mono text-[10px]"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-nav)',
            color: 'var(--ink-muted)',
          }}
        >
          <span>↑↓ naviguer · ↵ ouvrir</span>
          <span>⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  )
}
