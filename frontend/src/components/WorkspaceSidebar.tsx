import { useEffect, useRef, useState } from 'react'
import type { BatchRefreshProgress } from '../lib/batchRefresh'
import {
  computeTopicMovePosition,
  reorderItemsByDrop,
  resolveVerticalDropZone,
  type WorkspaceSelection,
} from '../lib/workspaceSelection'
import type { ThemeRead, TopicRead } from '../types/api'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  GripVerticalIcon,
  PlusIcon,
  RefreshIcon,
} from './Icons'

const EXPANDED_THEMES_STORAGE_KEY = 'briefing-expanded-themes'
const AUTO_EXPAND_HOVER_MS = 420

function loadCollapsedThemeIds(): Set<number> {
  try {
    const raw = window.localStorage.getItem(EXPANDED_THEMES_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(
      parsed.filter((id): id is number => typeof id === 'number' && Number.isInteger(id)),
    )
  } catch {
    return new Set()
  }
}

type DraggedItem =
  | { kind: 'theme'; id: number }
  | { kind: 'topic'; id: number; sourceThemeId: number | null }

type DropIndicator =
  | { kind: 'theme-order'; targetThemeId: number; placement: 'before' | 'after' }
  | { kind: 'theme-inside'; targetThemeId: number }
  | {
      kind: 'topic-order'
      targetThemeId: number | null
      targetTopicId: number
      placement: 'before' | 'after'
    }
  | { kind: 'topic-group'; targetTopicId: number }
  | { kind: 'standalone-zone' }

interface PendingTopicGroup {
  targetTopic: TopicRead
  movedTopic: TopicRead
}

export interface GroupTopicsRequest {
  name: string
  isPublic: boolean
  targetTopicId: number
  movedTopicId: number
}

interface WorkspaceSidebarProps {
  themes: ThemeRead[]
  standaloneTopics: TopicRead[]
  selection: WorkspaceSelection | null
  activeThemeSectionId?: number | null
  embedded?: boolean
  collapsed?: boolean
  mobileOpen?: boolean
  onCloseMobile?: () => void
  onCloseDrawer?: () => void
  onSelect: (selection: WorkspaceSelection) => void
  onCreateThemeClick: () => void
  onCreateStandaloneTopicClick: () => void
  onCreateSubtopicInline: (themeId: number, name: string) => Promise<void>
  onMoveTheme: (themeId: number, direction: 'up' | 'down') => void
  onMoveTopic: (themeId: number | null, topicId: number, direction: 'up' | 'down') => void
  onReorderThemesByDrop: (themeIds: number[]) => Promise<void>
  onMoveTopicByDrop: (
    topicId: number,
    targetThemeId: number | null,
    position: number,
  ) => Promise<void>
  onGroupTopicsIntoTheme: (request: GroupTopicsRequest) => Promise<void>
  canRefreshAll?: boolean
  refreshableCount?: number
  isAnyRefreshRunning?: boolean
  isRefreshingAll?: boolean
  batchProgress?: BatchRefreshProgress | null
  onRefreshAll?: () => void
  onCancelRefreshAll?: () => void
  isReordering: boolean
}

export function WorkspaceSidebar({
  themes,
  standaloneTopics,
  selection,
  activeThemeSectionId = null,
  embedded = false,
  collapsed = false,
  mobileOpen = false,
  onCloseMobile,
  onCloseDrawer,
  onSelect,
  onCreateThemeClick,
  onCreateStandaloneTopicClick,
  onCreateSubtopicInline,
  onMoveTheme,
  onMoveTopic,
  onReorderThemesByDrop,
  onMoveTopicByDrop,
  onGroupTopicsIntoTheme,
  canRefreshAll = false,
  refreshableCount = 0,
  isAnyRefreshRunning = false,
  isRefreshingAll = false,
  batchProgress = null,
  onRefreshAll,
  onCancelRefreshAll,
  isReordering,
}: WorkspaceSidebarProps) {
  const closeOverlay = () => {
    onCloseDrawer?.()
    onCloseMobile?.()
  }
  // Store collapsed theme IDs so themes are expanded by default.
  const [collapsedThemes, setCollapsedThemes] = useState<Set<number>>(loadCollapsedThemeIds)

  // Inline subtopic creation inside a theme
  const [inlineSubtopicThemeId, setInlineSubtopicThemeId] = useState<number | null>(null)
  const [inlineSubtopicName, setInlineSubtopicName] = useState('')
  const [creatingInlineSubtopic, setCreatingInlineSubtopic] = useState(false)

  // HTML5 Drag & Drop state
  const [draggedItem, setDraggedItem] = useState<DraggedItem | null>(null)
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null)
  const draggedItemRef = useRef<DraggedItem | null>(null)
  const hoverExpandTimerRef = useRef<{ themeId: number; timer: number } | null>(null)

  // Modal state when dropping a standalone topic onto another standalone topic
  const [pendingGroup, setPendingGroup] = useState<PendingTopicGroup | null>(null)
  const [groupThemeName, setGroupThemeName] = useState('')
  const [groupThemePublic, setGroupThemePublic] = useState(false)
  const [submittingGroup, setSubmittingGroup] = useState(false)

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

  // Close inline subtopic input if its target theme was deleted.
  useEffect(() => {
    if (inlineSubtopicThemeId === null) return
    if (!themes.some((theme) => theme.id === inlineSubtopicThemeId)) {
      setInlineSubtopicThemeId(null)
      setInlineSubtopicName('')
    }
  }, [inlineSubtopicThemeId, themes])

  useEffect(() => {
    if (!mobileOpen && !pendingGroup) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (pendingGroup && !submittingGroup) {
        setPendingGroup(null)
        return
      }
      if (mobileOpen) {
        onCloseMobile?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen, onCloseMobile, pendingGroup, submittingGroup])

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current) {
        window.clearTimeout(hoverExpandTimerRef.current.timer)
      }
    }
  }, [])

  const clearHoverExpandTimer = () => {
    if (hoverExpandTimerRef.current) {
      window.clearTimeout(hoverExpandTimerRef.current.timer)
      hoverExpandTimerRef.current = null
    }
  }

  const scheduleAutoExpandTheme = (themeId: number) => {
    if (!collapsedThemes.has(themeId)) {
      clearHoverExpandTimer()
      return
    }
    if (hoverExpandTimerRef.current?.themeId === themeId) return
    clearHoverExpandTimer()
    const timer = window.setTimeout(() => {
      setCollapsedThemes((prev) => {
        if (!prev.has(themeId)) return prev
        const next = new Set(prev)
        next.delete(themeId)
        return next
      })
      hoverExpandTimerRef.current = null
    }, AUTO_EXPAND_HOVER_MS)
    hoverExpandTimerRef.current = { themeId, timer }
  }

  const resetDragState = () => {
    clearHoverExpandTimer()
    draggedItemRef.current = null
    setDraggedItem(null)
    setDropIndicator(null)
  }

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

  const openInlineSubtopicForm = (themeId: number) => {
    setCollapsedThemes((prev) => {
      if (!prev.has(themeId)) return prev
      const next = new Set(prev)
      next.delete(themeId)
      return next
    })
    setInlineSubtopicThemeId(themeId)
    setInlineSubtopicName('')
  }

  const cancelInlineSubtopicForm = () => {
    if (creatingInlineSubtopic) return
    setInlineSubtopicThemeId(null)
    setInlineSubtopicName('')
  }

  const handleInlineSubtopicSubmit = async (event: React.FormEvent, themeId: number) => {
    event.preventDefault()
    const trimmed = inlineSubtopicName.trim()
    if (!trimmed || creatingInlineSubtopic) return

    setCreatingInlineSubtopic(true)
    try {
      await onCreateSubtopicInline(themeId, trimmed)
      setInlineSubtopicName('')
      setInlineSubtopicThemeId(null)
      closeOverlay()
    } finally {
      setCreatingInlineSubtopic(false)
    }
  }

  const handleSelectAndCloseMobile = (next: WorkspaceSelection) => {
    onSelect(next)
    closeOverlay()
  }

  const canDrag = !isReordering && !creatingInlineSubtopic && pendingGroup === null

  const startDragging = (event: React.DragEvent, item: DraggedItem) => {
    if (!canDrag) {
      event.preventDefault()
      return
    }
    const targetTag = (event.target as HTMLElement | null)?.tagName
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') {
      event.preventDefault()
      return
    }
    draggedItemRef.current = item
    setDraggedItem(item)
    setDropIndicator(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', `${item.kind}:${item.id}`)
  }

  const getGroupTopics = (themeId: number | null): TopicRead[] => {
    if (themeId === null) return standaloneTopics
    return themes.find((theme) => theme.id === themeId)?.topics ?? []
  }

  const openGroupingDialog = (targetTopic: TopicRead, movedTopic: TopicRead) => {
    setPendingGroup({ targetTopic, movedTopic })
    setGroupThemeName(targetTopic.name)
    setGroupThemePublic(targetTopic.is_public && movedTopic.is_public)
  }

  const handleConfirmGrouping = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!pendingGroup || submittingGroup) return
    const trimmed = groupThemeName.trim()
    if (!trimmed) return

    setSubmittingGroup(true)
    try {
      await onGroupTopicsIntoTheme({
        name: trimmed,
        isPublic: groupThemePublic,
        targetTopicId: pendingGroup.targetTopic.id,
        movedTopicId: pendingGroup.movedTopic.id,
      })
      setPendingGroup(null)
      closeOverlay()
    } finally {
      setSubmittingGroup(false)
    }
  }

  const handleThemeRowDragOver = (event: React.DragEvent<HTMLDivElement>, theme: ThemeRead) => {
    const active = draggedItemRef.current
    if (!active) return

    if (active.kind === 'theme') {
      if (active.id === theme.id) {
        setDropIndicator(null)
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const rect = event.currentTarget.getBoundingClientRect()
      const zone = resolveVerticalDropZone(event.clientY - rect.top, rect.height, false)
      setDropIndicator({
        kind: 'theme-order',
        targetThemeId: theme.id,
        placement: zone === 'before' ? 'before' : 'after',
      })
      return
    }

    // Dragging a topic onto a theme header row -> drop inside this theme (appended at end)
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    scheduleAutoExpandTheme(theme.id)
    if (active.sourceThemeId === theme.id && theme.topics.at(-1)?.id === active.id) {
      // Already the last subtopic of this theme; still highlight as valid target or keep calm
    }
    setDropIndicator({ kind: 'theme-inside', targetThemeId: theme.id })
  }

  const handleThemeRowDrop = (event: React.DragEvent<HTMLDivElement>, theme: ThemeRead) => {
    event.preventDefault()
    const active = draggedItemRef.current
    const indicator = dropIndicator
    resetDragState()
    if (!active) return

    if (active.kind === 'theme') {
      const placement =
        indicator?.kind === 'theme-order' && indicator.targetThemeId === theme.id
          ? indicator.placement
          : 'after'
      const reordered = reorderItemsByDrop(themes, active.id, theme.id, placement)
      if (reordered) {
        void onReorderThemesByDrop(reordered.map((item) => item.id))
      }
      return
    }

    // Expand target theme so user sees the dropped subtopic immediately
    setCollapsedThemes((prev) => {
      if (!prev.has(theme.id)) return prev
      const next = new Set(prev)
      next.delete(theme.id)
      return next
    })
    const position = computeTopicMovePosition(theme.topics, active.id, { kind: 'end' })
    if (position !== null) {
      void onMoveTopicByDrop(active.id, theme.id, position)
    }
  }

  const handleTopicRowDragOver = (
    event: React.DragEvent<HTMLLIElement>,
    targetThemeId: number | null,
    targetTopic: TopicRead,
  ) => {
    const active = draggedItemRef.current
    if (!active || active.kind !== 'topic') return
    clearHoverExpandTimer()

    if (active.id === targetTopic.id) {
      setDropIndicator(null)
      return
    }

    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const canGroupIntoNewTheme = targetThemeId === null && active.sourceThemeId === null
    const zone = resolveVerticalDropZone(
      event.clientY - rect.top,
      rect.height,
      canGroupIntoNewTheme,
    )

    if (zone === 'inside' && canGroupIntoNewTheme) {
      setDropIndicator({ kind: 'topic-group', targetTopicId: targetTopic.id })
    } else {
      setDropIndicator({
        kind: 'topic-order',
        targetThemeId,
        targetTopicId: targetTopic.id,
        placement: zone === 'before' ? 'before' : 'after',
      })
    }
  }

  const handleTopicRowDrop = (
    event: React.DragEvent<HTMLLIElement>,
    targetThemeId: number | null,
    targetTopic: TopicRead,
  ) => {
    event.preventDefault()
    const active = draggedItemRef.current
    const indicator = dropIndicator
    resetDragState()
    if (!active || active.kind !== 'topic' || active.id === targetTopic.id) return

    if (
      indicator?.kind === 'topic-group' &&
      indicator.targetTopicId === targetTopic.id &&
      targetThemeId === null &&
      active.sourceThemeId === null
    ) {
      const movedTopic = standaloneTopics.find((topic) => topic.id === active.id)
      if (movedTopic) {
        openGroupingDialog(targetTopic, movedTopic)
      }
      return
    }

    const placement =
      indicator?.kind === 'topic-order' && indicator.targetTopicId === targetTopic.id
        ? indicator.placement
        : 'after'
    const groupTopics = getGroupTopics(targetThemeId)
    const position = computeTopicMovePosition(groupTopics, active.id, {
      kind: 'item',
      targetTopicId: targetTopic.id,
      placement,
    })
    if (position !== null) {
      void onMoveTopicByDrop(active.id, targetThemeId, position)
    }
  }

  const handleStandaloneZoneDragOver = (event: React.DragEvent<HTMLElement>) => {
    const active = draggedItemRef.current
    if (!active || active.kind !== 'topic' || active.sourceThemeId === null) return
    clearHoverExpandTimer()
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropIndicator({ kind: 'standalone-zone' })
  }

  const handleStandaloneZoneDrop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault()
    const active = draggedItemRef.current
    resetDragState()
    if (!active || active.kind !== 'topic' || active.sourceThemeId === null) return
    const position = computeTopicMovePosition(standaloneTopics, active.id, { kind: 'end' })
    if (position !== null) {
      void onMoveTopicByDrop(active.id, null, position)
    }
  }

  const isDraggingSubtopic =
    draggedItem?.kind === 'topic' && draggedItem.sourceThemeId !== null
  const showStandaloneSection = standaloneTopics.length > 0 || isDraggingSubtopic

  const renderDropLine = (position: 'before' | 'after') => (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute right-1 left-1 z-20 h-0.5 rounded-full ${
        position === 'before' ? '-top-0.5' : '-bottom-0.5'
      }`}
      style={{ backgroundColor: 'var(--accent)' }}
    />
  )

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
            onClick={closeOverlay}
            aria-label="Fermer le menu des rubriques"
            className="rounded-lg border p-1.5 cursor-pointer"
            style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Primary actions: unambiguous "+ Nouveau thème" at top */}
      <div className="mb-4 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => {
            onCreateThemeClick()
            closeOverlay()
          }}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-1.5 text-xs font-semibold transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
          style={{
            borderColor: 'var(--border-strong)',
            color: 'var(--ink-secondary)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>Nouveau thème</span>
        </button>

        {!embedded && onRefreshAll && onCancelRefreshAll && (
          isRefreshingAll && batchProgress ? (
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
                closeOverlay()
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
          )
        )}
      </div>

      {/* Navigation list (zero unread counters) */}
      <nav
        aria-label="Rubriques de veille"
        className="flex-1 space-y-4 overflow-y-auto pr-0.5"
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            clearHoverExpandTimer()
            setDropIndicator(null)
          }
        }}
      >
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
                const isBeingDragged =
                  draggedItem?.kind === 'theme' && draggedItem.id === theme.id
                const isOrderBefore =
                  dropIndicator?.kind === 'theme-order' &&
                  dropIndicator.targetThemeId === theme.id &&
                  dropIndicator.placement === 'before'
                const isOrderAfter =
                  dropIndicator?.kind === 'theme-order' &&
                  dropIndicator.targetThemeId === theme.id &&
                  dropIndicator.placement === 'after'
                const isDropInsideTheme =
                  dropIndicator?.kind === 'theme-inside' &&
                  dropIndicator.targetThemeId === theme.id
                const isAddingSubtopicHere = inlineSubtopicThemeId === theme.id

                return (
                  <li key={theme.id} className="relative">
                    {isOrderBefore && renderDropLine('before')}

                    <div
                      draggable={canDrag}
                      onDragStart={(event) =>
                        startDragging(event, { kind: 'theme', id: theme.id })
                      }
                      onDragEnd={resetDragState}
                      onDragOver={(event) => handleThemeRowDragOver(event, theme)}
                      onDrop={(event) => handleThemeRowDrop(event, theme)}
                      className={`group flex items-center gap-1 rounded-lg border px-1.5 py-1 transition-colors ${
                        isBeingDragged ? 'opacity-45' : ''
                      }`}
                      style={{
                        borderColor: isDropInsideTheme ? 'var(--accent)' : 'transparent',
                        backgroundColor:
                          isDropInsideTheme || isThemeSelected
                            ? 'var(--accent-soft)'
                            : 'transparent',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        title="Glisser pour réordonner ce thème"
                        className="hidden shrink-0 opacity-30 transition-opacity group-hover:opacity-70 lg:inline-flex cursor-grab"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <GripVerticalIcon className="h-3.5 w-3.5" />
                      </span>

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
                          color:
                            isThemeSelected || isDropInsideTheme
                              ? 'var(--accent)'
                              : 'var(--ink-primary)',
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

                      {isDropInsideTheme ? (
                        <span
                          className="pointer-events-none shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: '#ffffff',
                          }}
                        >
                          Déposer
                        </span>
                      ) : (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => openInlineSubtopicForm(theme.id)}
                            title={`Ajouter un sous-thème dans ${theme.name}`}
                            aria-label={`Ajouter un sous-thème dans ${theme.name}`}
                            className="rounded p-0.5 hover:text-[var(--accent)] cursor-pointer"
                            style={{
                              color: isAddingSubtopicHere
                                ? 'var(--accent)'
                                : 'var(--ink-muted)',
                            }}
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
                      )}
                    </div>

                    {isExpanded && (
                      <ul
                        className="mt-0.5 ml-3.5 space-y-0.5 border-l pl-2.5"
                        style={{ borderColor: 'var(--border-rule)' }}
                      >
                        {theme.topics.length === 0 && !isAddingSubtopicHere && (
                          <li
                            onDragOver={(event) => {
                              const active = draggedItemRef.current
                              if (!active || active.kind !== 'topic') return
                              event.preventDefault()
                              event.dataTransfer.dropEffect = 'move'
                              setDropIndicator({
                                kind: 'theme-inside',
                                targetThemeId: theme.id,
                              })
                            }}
                            onDrop={(event) => handleThemeRowDrop(event as unknown as React.DragEvent<HTMLDivElement>, theme)}
                            className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs"
                            style={{
                              color: isDropInsideTheme ? 'var(--accent)' : 'var(--ink-muted)',
                              backgroundColor: isDropInsideTheme
                                ? 'var(--accent-soft)'
                                : 'transparent',
                            }}
                          >
                            <span>
                              {draggedItem?.kind === 'topic'
                                ? 'Déposer dans ce thème'
                                : 'Aucun sous-thème'}
                            </span>
                            {draggedItem === null && (
                              <button
                                type="button"
                                onClick={() => openInlineSubtopicForm(theme.id)}
                                className="underline underline-offset-2 hover:text-[var(--accent)] cursor-pointer"
                              >
                                + Ajouter
                              </button>
                            )}
                          </li>
                        )}

                        {theme.topics.map((subtopic, subIdx) => {
                          const isSubSelected =
                            (selection?.kind === 'topic' && selection.id === subtopic.id) ||
                            (selection?.kind === 'theme' &&
                              selection.id === theme.id &&
                              activeThemeSectionId === subtopic.id)
                          const isSubDragged =
                            draggedItem?.kind === 'topic' && draggedItem.id === subtopic.id
                          const isSubBefore =
                            dropIndicator?.kind === 'topic-order' &&
                            dropIndicator.targetTopicId === subtopic.id &&
                            dropIndicator.placement === 'before'
                          const isSubAfter =
                            dropIndicator?.kind === 'topic-order' &&
                            dropIndicator.targetTopicId === subtopic.id &&
                            dropIndicator.placement === 'after'

                          return (
                            <li
                              key={subtopic.id}
                              draggable={canDrag}
                              onDragStart={(event) =>
                                startDragging(event, {
                                  kind: 'topic',
                                  id: subtopic.id,
                                  sourceThemeId: theme.id,
                                })
                              }
                              onDragEnd={resetDragState}
                              onDragOver={(event) =>
                                handleTopicRowDragOver(event, theme.id, subtopic)
                              }
                              onDrop={(event) => handleTopicRowDrop(event, theme.id, subtopic)}
                              className={`group relative flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors ${
                                isSubDragged ? 'opacity-45' : ''
                              }`}
                              style={{
                                backgroundColor: isSubSelected
                                  ? 'var(--accent)'
                                  : 'transparent',
                              }}
                            >
                              {isSubBefore && renderDropLine('before')}

                              <span
                                aria-hidden="true"
                                title="Glisser pour déplacer ce sous-thème"
                                className="hidden shrink-0 opacity-30 transition-opacity group-hover:opacity-75 lg:inline-flex cursor-grab"
                                style={{
                                  color: isSubSelected ? '#ffffff' : 'var(--ink-muted)',
                                }}
                              >
                                <GripVerticalIcon className="h-3 w-3" />
                              </span>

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

                              {isSubAfter && renderDropLine('after')}
                            </li>
                          )
                        })}

                        {/* Inline subtopic creation form directly inside this theme */}
                        {isAddingSubtopicHere && (
                          <li className="pt-1">
                            <form
                              onSubmit={(event) =>
                                void handleInlineSubtopicSubmit(event, theme.id)
                              }
                              className="space-y-1.5 rounded-lg border p-2"
                              style={{
                                borderColor: 'var(--border-rule)',
                                backgroundColor: 'var(--bg-surface)',
                              }}
                            >
                              <input
                                type="text"
                                required
                                autoFocus
                                maxLength={120}
                                value={inlineSubtopicName}
                                onChange={(event) => setInlineSubtopicName(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') {
                                    event.stopPropagation()
                                    cancelInlineSubtopicForm()
                                  }
                                }}
                                placeholder={`Sous-thème dans ${theme.name}…`}
                                aria-label={`Nom du nouveau sous-thème dans ${theme.name}`}
                                className="w-full rounded-md border px-2 py-1 text-xs outline-none focus:border-[var(--accent)]"
                                style={{
                                  borderColor: 'var(--border-rule)',
                                  backgroundColor: 'var(--bg-paper)',
                                  color: 'var(--ink-primary)',
                                }}
                              />
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  disabled={creatingInlineSubtopic}
                                  onClick={cancelInlineSubtopicForm}
                                  className="rounded px-2 py-0.5 text-[11px] cursor-pointer"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  Annuler
                                </button>
                                <button
                                  type="submit"
                                  disabled={
                                    creatingInlineSubtopic || !inlineSubtopicName.trim()
                                  }
                                  className="kiosque-cta rounded px-2.5 py-0.5 text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                                >
                                  {creatingInlineSubtopic ? 'Ajout…' : 'Ajouter'}
                                </button>
                              </div>
                            </form>
                          </li>
                        )}
                      </ul>
                    )}

                    {isOrderAfter && renderDropLine('after')}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {showStandaloneSection && (
          <div>
            <p
              onDragOver={handleStandaloneZoneDragOver}
              onDrop={handleStandaloneZoneDrop}
              className="mb-1.5 rounded px-2 py-0.5 text-[11px] font-semibold tracking-wider uppercase transition-colors"
              style={{
                color:
                  dropIndicator?.kind === 'standalone-zone'
                    ? 'var(--accent)'
                    : 'var(--ink-muted)',
              }}
            >
              {themes.length > 0 ? 'Sujets indépendants' : 'Sujets'}
            </p>

            {standaloneTopics.length > 0 && (
              <ul className="space-y-0.5">
                {standaloneTopics.map((topic, idx) => {
                  const isSelected = selection?.kind === 'topic' && selection.id === topic.id
                  const isTopicDragged =
                    draggedItem?.kind === 'topic' && draggedItem.id === topic.id
                  const isOrderBefore =
                    dropIndicator?.kind === 'topic-order' &&
                    dropIndicator.targetTopicId === topic.id &&
                    dropIndicator.placement === 'before'
                  const isOrderAfter =
                    dropIndicator?.kind === 'topic-order' &&
                    dropIndicator.targetTopicId === topic.id &&
                    dropIndicator.placement === 'after'
                  const isGroupTarget =
                    dropIndicator?.kind === 'topic-group' &&
                    dropIndicator.targetTopicId === topic.id

                  return (
                    <li
                      key={topic.id}
                      draggable={canDrag}
                      onDragStart={(event) =>
                        startDragging(event, {
                          kind: 'topic',
                          id: topic.id,
                          sourceThemeId: null,
                        })
                      }
                      onDragEnd={resetDragState}
                      onDragOver={(event) => handleTopicRowDragOver(event, null, topic)}
                      onDrop={(event) => handleTopicRowDrop(event, null, topic)}
                      className={`group relative flex items-center gap-1 rounded-lg border px-1.5 py-1.5 transition-colors ${
                        isTopicDragged ? 'opacity-45' : ''
                      } ${isGroupTarget ? 'border-dashed' : ''}`}
                      style={{
                        borderColor: isGroupTarget ? 'var(--accent)' : 'transparent',
                        backgroundColor: isGroupTarget
                          ? 'var(--accent-soft)'
                          : isSelected
                            ? 'var(--accent)'
                            : 'transparent',
                      }}
                    >
                      {isOrderBefore && renderDropLine('before')}

                      <span
                        aria-hidden="true"
                        title="Glisser dans un thème ou sur un autre sujet pour créer un thème"
                        className="hidden shrink-0 opacity-30 transition-opacity group-hover:opacity-75 lg:inline-flex cursor-grab"
                        style={{
                          color: isGroupTarget
                            ? 'var(--accent)'
                            : isSelected
                              ? '#ffffff'
                              : 'var(--ink-muted)',
                        }}
                      >
                        <GripVerticalIcon className="h-3.5 w-3.5" />
                      </span>

                      <button
                        type="button"
                        onClick={() =>
                          handleSelectAndCloseMobile({ kind: 'topic', id: topic.id })
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm cursor-pointer"
                        style={{
                          color: isGroupTarget
                            ? 'var(--accent)'
                            : isSelected
                              ? '#ffffff'
                              : 'var(--ink-primary)',
                          fontWeight: isSelected || isGroupTarget ? 500 : 400,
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

                      {isGroupTarget ? (
                        <span
                          className="pointer-events-none shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: '#ffffff',
                          }}
                        >
                          + Thème
                        </span>
                      ) : (
                        standaloneTopics.length > 1 && (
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
                        )
                      )}

                      {isOrderAfter && renderDropLine('after')}
                    </li>
                  )
                })}
              </ul>
            )}

            {/* Explicit detachment drop target while dragging a subtopic */}
            {isDraggingSubtopic && (
              <div
                onDragOver={handleStandaloneZoneDragOver}
                onDrop={handleStandaloneZoneDrop}
                className="mt-1.5 rounded-lg border border-dashed px-2.5 py-2 text-center text-xs transition-colors"
                style={{
                  borderColor:
                    dropIndicator?.kind === 'standalone-zone'
                      ? 'var(--accent)'
                      : 'var(--border-rule)',
                  backgroundColor:
                    dropIndicator?.kind === 'standalone-zone'
                      ? 'var(--accent-soft)'
                      : 'transparent',
                  color:
                    dropIndicator?.kind === 'standalone-zone'
                      ? 'var(--accent)'
                      : 'var(--ink-muted)',
                }}
              >
                Déposer ici pour détacher en sujet indépendant
              </div>
            )}
          </div>
        )}

        {themes.length === 0 && standaloneTopics.length === 0 && (
          <p className="px-2 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Créez un thème pour organiser vos sous-thèmes, ou ajoutez un sujet indépendant.
          </p>
        )}

        {/* Discrete standalone topic button at the bottom of the list */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => {
              onCreateStandaloneTopicClick()
              closeOverlay()
            }}
            className="inline-flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors hover:text-[var(--accent)] cursor-pointer"
            style={{ color: 'var(--ink-muted)' }}
          >
            <PlusIcon className="h-3.5 w-3.5 shrink-0" />
            <span>Sujet indépendant</span>
          </button>
        </div>
      </nav>
    </div>
  )

  const hasPublicSubjectHiddenByPrivateTheme =
    pendingGroup !== null &&
    !groupThemePublic &&
    (pendingGroup.targetTopic.is_public || pendingGroup.movedTopic.is_public)

  return (
    <>
      {embedded ? (
        <div className="flex h-full flex-col">{renderSidebarBody(false)}</div>
      ) : (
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
            <div
              className="fixed inset-0 z-40 flex lg:hidden"
              role="dialog"
              aria-modal="true"
              aria-label="Rubriques de veille"
            >
              <button
                type="button"
                aria-label="Fermer le panneau latéral"
                onClick={closeOverlay}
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
      )}

      {/* Grouping modal when dropping a standalone topic onto another standalone topic */}
      {pendingGroup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="group-topics-dialog-title"
        >
          <button
            type="button"
            aria-label="Annuler le regroupement"
            disabled={submittingGroup}
            onClick={() => setPendingGroup(null)}
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
          />
          <form
            onSubmit={(event) => void handleConfirmGrouping(event)}
            className="relative z-10 w-full max-w-md space-y-4 rounded-xl border p-5 shadow-xl"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            <div>
              <h2 id="group-topics-dialog-title" className="font-editorial text-xl font-semibold">
                Regrouper dans un nouveau thème
              </h2>
              <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                « {pendingGroup.targetTopic.name} » et « {pendingGroup.movedTopic.name} »
                deviendront des sous-thèmes en conservant leurs sources et leurs éditions.
              </p>
            </div>

            <div>
              <label
                htmlFor="group-theme-name-input"
                className="mb-1 block text-xs font-medium"
                style={{ color: 'var(--ink-muted)' }}
              >
                Nom du nouveau thème
              </label>
              <input
                id="group-theme-name-input"
                type="text"
                required
                autoFocus
                maxLength={120}
                value={groupThemeName}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setGroupThemeName(event.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            <label
              className="flex items-center gap-2 text-xs cursor-pointer"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <input
                type="checkbox"
                checked={groupThemePublic}
                onChange={(event) => setGroupThemePublic(event.target.checked)}
              />
              <span>Rendre le thème public (lecture seule)</span>
            </label>

            {hasPublicSubjectHiddenByPrivateTheme && (
              <p
                className="rounded-lg border px-3 py-2 text-xs leading-relaxed"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                Rappel : un sujet public placé dans un thème privé reste masqué publiquement tant
                que le thème n’est pas rendu public.
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submittingGroup}
                onClick={() => setPendingGroup(null)}
                className="rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer"
                style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submittingGroup || !groupThemeName.trim()}
                className="kiosque-cta rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {submittingGroup ? 'Création…' : 'Créer le thème'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}
