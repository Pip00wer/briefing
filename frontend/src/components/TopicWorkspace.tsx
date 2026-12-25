import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createTheme,
  createThemeFromTopics,
  createTopic,
  deleteTheme,
  deleteTopic,
  getCurrentBriefing,
  getTheme,
  getTopic,
  listThemes,
  listTopics,
  moveTopic,
  reorderThemes,
  reorderTopics,
  updateTheme,
  updateTopic,
} from '../lib/api'
import {
  getRefreshableTopics,
  runSequentialTopicRefresh,
  type BatchRefreshProgress,
} from '../lib/batchRefresh'
import type { CommandActionId } from '../lib/commandPalette'
import { formatShortDate } from '../lib/security'
import { streamBriefingRefresh } from '../lib/sse'
import {
  saveThemePageKey,
  type SlideDirection,
  type ThemePageEntry,
} from '../lib/themePagination'
import {
  ACTIVE_TOPIC_STORAGE_KEY,
  applyLiveBriefingsToThemeDetail,
  getAdjacentThemes,
  getAllOrderedTopics,
  getStandaloneTopics,
  isSameSelection,
  loadSavedSelection,
  moveItemByDirection,
  patchThemeDetailBriefing,
  resolveWorkspaceSelection,
  saveSelection,
  upsertStreamingCard,
  type WorkspaceSelection,
} from '../lib/workspaceSelection'
import type {
  BriefingCard,
  BriefingRead,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  ThemeDetailRead,
  ThemeRead,
  TopicDetailRead,
  TopicLanguage,
  TopicRead,
} from '../types/api'
import { BriefingView } from './BriefingView'
import { CommandPalette } from './CommandPalette'
import { HistoryPanel } from './HistoryPanel'
import { HistoryIcon, PlusIcon, RefreshIcon, SlidersIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import { SlideOverDrawer } from './SlideOverDrawer'
import { SourcesPanel } from './SourcesPanel'
import { ThemeView, type SectionRefreshFeedback } from './ThemeView'
import { TopicConfigPopover } from './TopicConfigPopover'
import { WorkspaceSidebar, type GroupTopicsRequest } from './WorkspaceSidebar'
import { WorkspaceTopNav } from './WorkspaceTopNav'

export { ACTIVE_TOPIC_STORAGE_KEY }

interface TopicWorkspaceProps {
  onOpenPublicSlug: (slug: string) => void
  onOpenPublicThemeSlug?: (slug: string) => void
  initialTopicId?: number | null
  initialThemeId?: number | null
  initialNotice?: string | null
  onConsumeInitialSelection?: () => void
  colorMode: 'light' | 'dark'
  onToggleColorMode: () => void
  activeModelId: string | null
  onOpenModels: () => void
}

function buildFallbackThemeDetail(theme: ThemeRead): ThemeDetailRead {
  return {
    id: theme.id,
    name: theme.name,
    slug: theme.slug,
    is_public: theme.is_public,
    position: theme.position,
    created_at: theme.created_at,
    sections: theme.topics.map((topic) => ({
      topic: { ...topic, sources: [] },
      briefing: null,
    })),
    total_reading_time_min: 0,
  }
}

export function TopicWorkspace({
  onOpenPublicSlug,
  onOpenPublicThemeSlug,
  initialTopicId = null,
  initialThemeId = null,
  initialNotice = null,
  onConsumeInitialSelection,
  colorMode,
  onToggleColorMode,
  activeModelId,
  onOpenModels,
}: TopicWorkspaceProps) {
  const [themes, setThemes] = useState<ThemeRead[]>([])
  const [topics, setTopics] = useState<TopicRead[]>([])
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null)
  const [themeTransition, setThemeTransition] = useState<{
    targetThemeId: number
    entry: ThemePageEntry<number>
    slideDirection: SlideDirection
  } | null>(null)
  const [topicDetail, setTopicDetail] = useState<TopicDetailRead | null>(null)
  const [themeDetail, setThemeDetail] = useState<ThemeDetailRead | null>(null)
  const [latestBriefing, setLatestBriefing] = useState<BriefingRead | null>(null)
  const [archivedBriefing, setArchivedBriefing] = useState<BriefingRead | null>(null)

  const [loadingWorkspace, setLoadingWorkspace] = useState(true)
  const [loadingBriefing, setLoadingBriefing] = useState(false)
  const [loadingThemeDetail, setLoadingThemeDetail] = useState(false)
  const [themeLoadErrorId, setThemeLoadErrorId] = useState<number | null>(null)
  const [globalError, setGlobalError] = useState<string | null>(null)
  const [isReordering, setIsReordering] = useState(false)

  // New theme form
  const [showNewThemeForm, setShowNewThemeForm] = useState(false)
  const [newThemeName, setNewThemeName] = useState('')
  const [newThemePublic, setNewThemePublic] = useState(false)
  const [creatingTheme, setCreatingTheme] = useState(false)

  // New topic / subtopic form
  const [showNewTopicForm, setShowNewTopicForm] = useState(false)
  const [newTopicName, setNewTopicName] = useState('')
  const [newTopicThemeId, setNewTopicThemeId] = useState<number | null>(null)
  const [newTopicMaxCards, setNewTopicMaxCards] = useState<3 | 5>(5)
  const [newTopicPublic, setNewTopicPublic] = useState(false)
  const [creatingTopic, setCreatingTopic] = useState(false)

  // Topic settings & UI drawers / overlays
  const [topicConfigOpen, setTopicConfigOpen] = useState(false)
  const [copiedPublicUrlTopicId, setCopiedPublicUrlTopicId] = useState<number | null>(null)
  const [updatingTopicMeta, setUpdatingTopicMeta] = useState(false)
  const [updatingThemeMeta, setUpdatingThemeMeta] = useState(false)

  // Drawers & Command Palette
  const [sommaireOpen, setSommaireOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [refreshDetailsOpen, setRefreshDetailsOpen] = useState(false)
  const [activeDrawer, setActiveDrawer] = useState<{
    kind: 'sources' | 'history'
    topicId: number
  } | null>(null)
  const [activeThemeSectionId, setActiveThemeSectionId] = useState<number | null>(null)
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0)

  // SSE streaming & batch refresh state
  const [streamingTopicId, setStreamingTopicId] = useState<number | null>(null)
  const [isBatchRefreshing, setIsBatchRefreshing] = useState(false)
  const [batchThemeId, setBatchThemeId] = useState<number | null>(null)
  const [batchLabel, setBatchLabel] = useState('Tout actualiser')
  const [batchProgress, setBatchProgress] = useState<BatchRefreshProgress | null>(null)
  const [statusEvent, setStatusEvent] = useState<SseStatusEvent | null>(null)
  const [sourceEvents, setSourceEvents] = useState<SseSourceDoneEvent[]>([])
  const [streamingCards, setStreamingCards] = useState<BriefingCard[]>([])
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null)
  const [errorEvent, setErrorEvent] = useState<SseErrorEvent | null>(null)
  const [sectionFeedback, setSectionFeedback] = useState<SectionRefreshFeedback | null>(null)

  const streamAbortRef = useRef<AbortController | null>(null)
  const abortedSilentlyRef = useRef<AbortController | null>(null)
  const initialSelectionRef = useRef<WorkspaceSelection | null>(
    initialThemeId !== null
      ? { kind: 'theme', id: initialThemeId }
      : initialTopicId !== null
        ? { kind: 'topic', id: initialTopicId }
        : null,
  )
  const pendingNoticeRef = useRef<string | null>(initialNotice)
  const batchAbortRef = useRef<AbortController | null>(null)
  const isBatchRefreshingRef = useRef(false)
  const isReorderingRef = useRef(false)
  const liveBriefingsRef = useRef<Map<number, BriefingRead>>(new Map())
  const selectionRef = useRef<WorkspaceSelection | null>(selection)
  const topicLoadSeqRef = useRef(0)
  const themeLoadSeqRef = useRef(0)
  const pageEntryNonceRef = useRef(0)

  selectionRef.current = selection

  const selectWorkspaceItem = useCallback(
    (
      next: WorkspaceSelection | null,
      transition: { entry: ThemePageEntry<number>; slideDirection: SlideDirection } | null = null,
    ) => {
      if (next?.kind === 'theme' && transition) {
        setThemeTransition({
          targetThemeId: next.id,
          entry: transition.entry,
          slideDirection: transition.slideDirection,
        })
      } else {
        setThemeTransition(null)
      }
      setSelection((prev) => (isSameSelection(prev, next) ? prev : next))
    },
    [],
  )

  const openThemeAtSubtopic = useCallback(
    (themeId: number, topicId: number) => {
      const nonce = ++pageEntryNonceRef.current
      saveThemePageKey(`private:${themeId}`, topicId)
      selectWorkspaceItem(
        { kind: 'theme', id: themeId },
        {
          entry: { page: topicId, nonce },
          slideDirection: null,
        },
      )
    },
    [selectWorkspaceItem],
  )

  const selectFromNavigation = useCallback(
    (next: WorkspaceSelection) => {
      setActiveDrawer(null)
      setArchivedBriefing(null)
      if (next.kind === 'topic') {
        const matched = topics.find((item) => item.id === next.id)
        if (matched && matched.theme_id !== null) {
          openThemeAtSubtopic(matched.theme_id, matched.id)
          return
        }
      }
      selectWorkspaceItem(next)
    },
    [topics, openThemeAtSubtopic, selectWorkspaceItem],
  )

  const handleActiveThemeSectionChange = useCallback((topicId: number | null) => {
    setActiveThemeSectionId(topicId)
    setArchivedBriefing((prev) => (prev && prev.topic_id !== topicId ? null : prev))
  }, [])

  const handleNavigateAdjacentTheme = useCallback(
    (targetThemeId: number, direction: 'next' | 'prev') => {
      selectWorkspaceItem(
        { kind: 'theme', id: targetThemeId },
        {
          entry: direction === 'next' ? 'start' : 'end',
          slideDirection: direction,
        },
      )
      window.scrollTo({ top: 0, behavior: 'smooth' })
    },
    [selectWorkspaceItem],
  )

  const selectedTopicId = selection?.kind === 'topic' ? selection.id : null
  const selectedThemeId = selection?.kind === 'theme' ? selection.id : null
  const selectedTheme =
    selectedThemeId !== null ? (themes.find((t) => t.id === selectedThemeId) ?? null) : null
  const standaloneTopics = getStandaloneTopics(topics)
  const allOrderedTopics = getAllOrderedTopics(themes, topics)

  const cancelActiveStream = useCallback((silent = false) => {
    if (streamAbortRef.current) {
      const controller = streamAbortRef.current
      abortedSilentlyRef.current = silent ? controller : null
      streamAbortRef.current = null
      controller.abort()
    }
    setStreamingTopicId(null)
  }, [])

  const handleCancelBatchRefresh = useCallback(() => {
    batchAbortRef.current?.abort()
  }, [])

  const refreshWorkspaceLists = useCallback(
    async (
      preferred?: WorkspaceSelection | null,
      shouldCommit: () => boolean = () => true,
    ) => {
      const [themeItems, topicItems] = await Promise.all([listThemes(), listTopics()])
      if (!shouldCommit()) {
        return { themes: themeItems, topics: topicItems }
      }
      setThemes(themeItems)
      setTopics(topicItems)
      setSelection((current) => {
        const next = resolveWorkspaceSelection(themeItems, topicItems, {
          preferred,
          current,
          saved: loadSavedSelection(),
        })
        return isSameSelection(current, next) ? current : next
      })
      return { themes: themeItems, topics: topicItems }
    },
    [],
  )

  useEffect(() => {
    let active = true
    setLoadingWorkspace(true)
    refreshWorkspaceLists(initialSelectionRef.current, () => active)
      .catch((err) => {
        if (!active) return
        setGlobalError(err instanceof Error ? err.message : 'Impossible de charger vos rubriques.')
      })
      .finally(() => {
        if (active) setLoadingWorkspace(false)
      })
    return () => {
      active = false
    }
  }, [refreshWorkspaceLists])

  const loadTopicData = useCallback(async (topicId: number) => {
    const seq = ++topicLoadSeqRef.current
    setLoadingBriefing(true)
    setGlobalError(null)
    try {
      const [detail, current] = await Promise.all([
        getTopic(topicId),
        getCurrentBriefing(topicId),
      ])
      if (topicLoadSeqRef.current !== seq) return
      setTopicDetail(detail)
      setLatestBriefing(current)
      setArchivedBriefing(null)
    } catch (err) {
      if (topicLoadSeqRef.current !== seq) return
      setGlobalError(err instanceof Error ? err.message : 'Erreur lors du chargement du sujet.')
    } finally {
      if (topicLoadSeqRef.current === seq) {
        setLoadingBriefing(false)
      }
    }
  }, [])

  const loadThemeData = useCallback(async (themeId: number, options?: { silent?: boolean }) => {
    const seq = ++themeLoadSeqRef.current
    if (!options?.silent) {
      setLoadingThemeDetail(true)
      setThemeLoadErrorId(null)
    }
    setGlobalError(null)
    try {
      const detail = await getTheme(themeId)
      if (themeLoadSeqRef.current !== seq) return
      setThemeLoadErrorId(null)
      setThemeDetail(applyLiveBriefingsToThemeDetail(detail, liveBriefingsRef.current))
    } catch (err) {
      if (themeLoadSeqRef.current !== seq) return
      if (!options?.silent) {
        setThemeLoadErrorId(themeId)
      }
      setGlobalError(err instanceof Error ? err.message : 'Erreur lors du chargement du thème.')
    } finally {
      if (themeLoadSeqRef.current === seq) {
        setLoadingThemeDetail(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!isBatchRefreshingRef.current) {
      cancelActiveStream(true)
      setStatusEvent(null)
      setSourceEvents([])
      setStreamingCards([])
      setSectionFeedback(null)

      const activeSelection: WorkspaceSelection | null =
        selectedTopicId !== null
          ? { kind: 'topic', id: selectedTopicId }
          : selectedThemeId !== null
            ? { kind: 'theme', id: selectedThemeId }
            : null
      const matchesInitial = isSameSelection(initialSelectionRef.current, activeSelection)

      if (pendingNoticeRef.current !== null && matchesInitial) {
        setNoticeMessage(pendingNoticeRef.current)
        pendingNoticeRef.current = null
        initialSelectionRef.current = null
        onConsumeInitialSelection?.()
      } else {
        setNoticeMessage(null)
      }
      setErrorEvent(null)
    }
    setTopicConfigOpen(false)
    setCopiedPublicUrlTopicId(null)

    if (selectedTopicId !== null) {
      setThemeDetail(null)
      setThemeLoadErrorId(null)
      setLoadingThemeDetail(false)
      setActiveThemeSectionId(null)
      loadTopicData(selectedTopicId)
      return
    }

    setTopicDetail(null)
    setLatestBriefing(null)
    setArchivedBriefing(null)

    if (selectedThemeId !== null) {
      loadThemeData(selectedThemeId)
    } else {
      setThemeDetail(null)
      setThemeLoadErrorId(null)
      setActiveThemeSectionId(null)
    }
  }, [
    selectedTopicId,
    selectedThemeId,
    loadTopicData,
    loadThemeData,
    cancelActiveStream,
    onConsumeInitialSelection,
  ])

  useEffect(() => {
    if (loadingWorkspace) return
    saveSelection(selection)
  }, [loadingWorkspace, selection])

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort()
      batchAbortRef.current?.abort()
    }
  }, [])

  // Global ⌘K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandPaletteOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const openNewThemeForm = () => {
    setShowNewTopicForm(false)
    setShowNewThemeForm(true)
  }

  const openNewTopicForm = (themeId: number | null) => {
    setShowNewThemeForm(false)
    setNewTopicThemeId(themeId)
    setNewTopicMaxCards(themeId !== null ? 3 : 5)
    setShowNewTopicForm(true)
  }

  const handleOpenSectionSources = (topicId: number) => {
    setActiveDrawer({ kind: 'sources', topicId })
  }

  const handleOpenSectionHistory = (topicId: number) => {
    setActiveDrawer({ kind: 'history', topicId })
  }

  const handleCreateTheme = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newThemeName.trim()
    if (!trimmed) return

    setCreatingTheme(true)
    setGlobalError(null)
    try {
      const created = await createTheme({ name: trimmed, is_public: newThemePublic })
      setNewThemeName('')
      setNewThemePublic(false)
      setShowNewThemeForm(false)
      await refreshWorkspaceLists({ kind: 'theme', id: created.id })
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de créer ce thème.')
    } finally {
      setCreatingTheme(false)
    }
  }

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newTopicName.trim()
    if (!trimmed) return

    setCreatingTopic(true)
    setGlobalError(null)
    try {
      const created = await createTopic({
        name: trimmed,
        is_public: newTopicPublic,
        theme_id: newTopicThemeId,
        max_cards: newTopicMaxCards,
      })
      setNewTopicName('')
      setNewTopicPublic(false)
      setShowNewTopicForm(false)
      if (created.theme_id !== null) {
        openThemeAtSubtopic(created.theme_id, created.id)
        await Promise.all([
          refreshWorkspaceLists({ kind: 'theme', id: created.theme_id }),
          loadThemeData(created.theme_id, { silent: true }),
        ])
      } else {
        await refreshWorkspaceLists({ kind: 'topic', id: created.id })
      }
      setActiveDrawer({ kind: 'sources', topicId: created.id })
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de créer ce sujet.')
    } finally {
      setCreatingTopic(false)
    }
  }

  const handleCreateSubtopicInline = async (themeId: number, name: string) => {
    setGlobalError(null)
    try {
      const created = await createTopic({
        name,
        is_public: false,
        theme_id: themeId,
        max_cards: 3,
      })
      setShowNewTopicForm(false)
      setShowNewThemeForm(false)
      openThemeAtSubtopic(themeId, created.id)
      await Promise.all([
        refreshWorkspaceLists({ kind: 'theme', id: themeId }),
        loadThemeData(themeId, { silent: true }),
      ])
      setActiveDrawer({ kind: 'sources', topicId: created.id })
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de créer ce sous-thème.')
      throw err
    }
  }

  const handleReorderThemesByDrop = async (themeIds: number[]) => {
    if (isReorderingRef.current) return
    const previousThemes = themes
    const byId = new Map(themes.map((theme) => [theme.id, theme]))
    const optimistic = themeIds
      .map((id, idx) => {
        const found = byId.get(id)
        return found ? { ...found, position: idx } : null
      })
      .filter((item): item is ThemeRead => item !== null)

    isReorderingRef.current = true
    setIsReordering(true)
    setGlobalError(null)
    if (optimistic.length === themes.length) {
      setThemes(optimistic)
    }
    try {
      const updated = await reorderThemes({ theme_ids: themeIds })
      setThemes(updated)
    } catch (err) {
      setThemes(previousThemes)
      setGlobalError(err instanceof Error ? err.message : 'Impossible de réordonner les thèmes.')
    } finally {
      isReorderingRef.current = false
      setIsReordering(false)
    }
  }

  const handleMoveTopicByDrop = async (
    topicId: number,
    targetThemeId: number | null,
    position: number,
  ) => {
    if (isReorderingRef.current) return
    const sourceThemeId = topics.find((topic) => topic.id === topicId)?.theme_id ?? null

    isReorderingRef.current = true
    setIsReordering(true)
    setGlobalError(null)
    try {
      const updated = await moveTopic(topicId, { theme_id: targetThemeId, position })
      setTopicDetail((prev) =>
        prev && prev.id === updated.id
          ? { ...prev, theme_id: updated.theme_id, position: updated.position }
          : prev,
      )
      await refreshWorkspaceLists(selectionRef.current)
      if (
        selectionRef.current?.kind === 'theme' &&
        (selectionRef.current.id === sourceThemeId || selectionRef.current.id === targetThemeId)
      ) {
        await loadThemeData(selectionRef.current.id, { silent: true })
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de déplacer ce sujet.')
    } finally {
      isReorderingRef.current = false
      setIsReordering(false)
    }
  }

  const handleGroupTopicsIntoTheme = async (request: GroupTopicsRequest) => {
    if (isReorderingRef.current) return
    isReorderingRef.current = true
    setIsReordering(true)
    setGlobalError(null)
    try {
      const created = await createThemeFromTopics({
        name: request.name,
        is_public: request.isPublic,
        target_topic_id: request.targetTopicId,
        moved_topic_id: request.movedTopicId,
      })
      setShowNewThemeForm(false)
      setShowNewTopicForm(false)
      await refreshWorkspaceLists({ kind: 'theme', id: created.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de regrouper ces sujets dans un thème.',
      )
      throw err
    } finally {
      isReorderingRef.current = false
      setIsReordering(false)
    }
  }

  const handleMoveTheme = async (themeId: number, direction: 'up' | 'down') => {
    if (isReorderingRef.current) return
    const idx = themes.findIndex((t) => t.id === themeId)
    const reordered = moveItemByDirection(themes, idx, direction)
    if (!reordered) return

    isReorderingRef.current = true
    setIsReordering(true)
    setGlobalError(null)
    try {
      const updated = await reorderThemes({ theme_ids: reordered.map((t) => t.id) })
      setThemes(updated)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de réordonner les thèmes.')
    } finally {
      isReorderingRef.current = false
      setIsReordering(false)
    }
  }

  const handleMoveTopic = async (
    themeId: number | null,
    topicId: number,
    direction: 'up' | 'down',
  ) => {
    if (isReorderingRef.current) return
    const group =
      themeId === null
        ? standaloneTopics
        : (themes.find((t) => t.id === themeId)?.topics ?? [])
    const idx = group.findIndex((t) => t.id === topicId)
    const reordered = moveItemByDirection(group, idx, direction)
    if (!reordered) return

    isReorderingRef.current = true
    setIsReordering(true)
    setGlobalError(null)
    try {
      await reorderTopics({ theme_id: themeId, topic_ids: reordered.map((t) => t.id) })
      await refreshWorkspaceLists(selectionRef.current)
      if (themeId !== null && selectionRef.current?.kind === 'theme' && selectionRef.current.id === themeId) {
        await loadThemeData(themeId, { silent: true })
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de réordonner les sujets.')
    } finally {
      isReorderingRef.current = false
      setIsReordering(false)
    }
  }

  const handleRenameTheme = async (newName: string) => {
    if (!selectedTheme) return
    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTheme(selectedTheme.id, { name: newName })
      setThemes((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setThemeDetail((prev) =>
        prev && prev.id === updated.id
          ? { ...prev, name: updated.name, slug: updated.slug }
          : prev,
      )
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de renommer ce thème.')
    } finally {
      setUpdatingThemeMeta(false)
    }
  }

  const handleToggleThemePublic = async (applyToSubtopics: boolean) => {
    if (!selectedTheme) return
    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      const nextPublic = applyToSubtopics ? true : !selectedTheme.is_public
      await updateTheme(selectedTheme.id, {
        is_public: nextPublic,
        apply_visibility_to_subtopics: applyToSubtopics,
      })
      await Promise.all([
        refreshWorkspaceLists({ kind: 'theme', id: selectedTheme.id }),
        loadThemeData(selectedTheme.id, { silent: true }),
      ])
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier la visibilité du thème.',
      )
    } finally {
      setUpdatingThemeMeta(false)
    }
  }

  const handleDeleteTheme = async (deleteSubtopics: boolean) => {
    if (!selectedTheme || streamingTopicId !== null || isBatchRefreshingRef.current) return
    const deletingThemeId = selectedTheme.id
    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      await deleteTheme(deletingThemeId, deleteSubtopics)
      if (newTopicThemeId === deletingThemeId) {
        setNewTopicThemeId(null)
        setNewTopicMaxCards(5)
      }
      await refreshWorkspaceLists(null)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de supprimer ce thème.')
    } finally {
      setUpdatingThemeMeta(false)
    }
  }

  const patchLocalTopicMeta = (topicId: number, patch: Partial<TopicDetailRead>) => {
    setTopicDetail((prev) => (prev && prev.id === topicId ? { ...prev, ...patch } : prev))
    setThemeDetail((prev) => {
      if (!prev) return prev
      let matched = false
      const sections = prev.sections.map((section) => {
        if (section.topic.id !== topicId) return section
        matched = true
        return { ...section, topic: { ...section.topic, ...patch } }
      })
      return matched ? { ...prev, sections } : prev
    })
  }

  const syncAfterTopicMetaChange = async () => {
    const current = selectionRef.current
    if (current?.kind === 'theme') {
      await Promise.all([
        refreshWorkspaceLists(current),
        loadThemeData(current.id, { silent: true }),
      ])
    } else {
      await refreshWorkspaceLists(current)
    }
  }

  const handleRenameTopic = async (targetTopic: TopicDetailRead, newName: string) => {
    const trimmed = newName.trim()
    if (!trimmed) return

    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { name: trimmed })
      patchLocalTopicMeta(targetTopic.id, { name: updated.name, slug: updated.slug })
      await syncAfterTopicMetaChange()
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de renommer ce sujet.')
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleToggleTopicPublic = async (targetTopic: TopicDetailRead) => {
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { is_public: !targetTopic.is_public })
      patchLocalTopicMeta(targetTopic.id, { is_public: updated.is_public })
      await syncAfterTopicMetaChange()
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de modifier la visibilité.')
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleChangeTopicTheme = async (
    targetTopic: TopicDetailRead,
    nextThemeId: number | null,
  ) => {
    if (nextThemeId === targetTopic.theme_id) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { theme_id: nextThemeId })
      patchLocalTopicMeta(targetTopic.id, {
        theme_id: updated.theme_id,
        position: updated.position,
      })
      setActiveDrawer((prev) => (prev?.topicId === targetTopic.id ? null : prev))
      if (nextThemeId !== null) {
        openThemeAtSubtopic(nextThemeId, updated.id)
        await Promise.all([
          refreshWorkspaceLists({ kind: 'theme', id: nextThemeId }),
          loadThemeData(nextThemeId, { silent: true }),
        ])
      } else {
        selectWorkspaceItem({ kind: 'topic', id: updated.id })
        await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
      }
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de déplacer ce sujet vers ce thème.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleChangeTopicMaxCards = async (targetTopic: TopicDetailRead, maxCards: 3 | 5) => {
    if (targetTopic.max_cards === maxCards) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { max_cards: maxCards })
      patchLocalTopicMeta(targetTopic.id, { max_cards: updated.max_cards })
      await syncAfterTopicMetaChange()
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier le plafond de cartes.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleChangeTopicLanguage = async (
    targetTopic: TopicDetailRead,
    language: TopicLanguage,
  ) => {
    if ((targetTopic.language ?? 'fr') === language) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { language })
      patchLocalTopicMeta(targetTopic.id, { language: updated.language })
      await syncAfterTopicMetaChange()
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier la langue de synthèse.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleSaveEditorialFocus = async (
    targetTopic: TopicDetailRead,
    nextFocus: string | null,
  ) => {
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(targetTopic.id, { editorial_focus: nextFocus })
      patchLocalTopicMeta(targetTopic.id, { editorial_focus: updated.editorial_focus })
      await syncAfterTopicMetaChange()
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible d’enregistrer la consigne éditoriale.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleDeleteTopic = async (targetTopic: TopicDetailRead) => {
    if (streamingTopicId !== null || isBatchRefreshingRef.current) return
    setGlobalError(null)
    try {
      const deletingId = targetTopic.id
      const parentThemeId = targetTopic.theme_id
      await deleteTopic(deletingId)
      setActiveDrawer((prev) => (prev?.topicId === deletingId ? null : prev))
      setArchivedBriefing((prev) => (prev?.topic_id === deletingId ? null : prev))
      if (selectionRef.current?.kind === 'theme') {
        const activeThemeId = selectionRef.current.id
        await Promise.all([
          refreshWorkspaceLists({ kind: 'theme', id: activeThemeId }),
          loadThemeData(activeThemeId, { silent: true }),
        ])
      } else {
        await refreshWorkspaceLists(
          parentThemeId !== null ? { kind: 'theme', id: parentThemeId } : null,
        )
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de supprimer ce sujet.')
    }
  }

  const handleCopyPublicUrl = async (targetTopic: TopicDetailRead) => {
    const fullUrl = `${window.location.origin}/p/${targetTopic.slug}`
    try {
      await navigator.clipboard.writeText(fullUrl)
      setCopiedPublicUrlTopicId(targetTopic.id)
      window.setTimeout(() => {
        setCopiedPublicUrlTopicId((prev) => (prev === targetTopic.id ? null : prev))
      }, 2000)
    } catch {
      setNoticeMessage(`Lien public : ${fullUrl}`)
    }
  }

  const handleSourcesChanged = async (targetTopicId: number) => {
    const current = selectionRef.current
    if (current?.kind === 'theme') {
      await Promise.all([
        loadThemeData(current.id, { silent: true }),
        refreshWorkspaceLists(current),
      ])
      return
    }
    if (current?.kind === 'topic' && current.id === targetTopicId) {
      const [detail] = await Promise.all([
        getTopic(targetTopicId),
        refreshWorkspaceLists({ kind: 'topic', id: targetTopicId }),
      ])
      setTopicDetail(detail)
    }
  }

  const runSingleTopicStream = async (targetTopicId: number, mode: 'focus' | 'section') => {
    if (streamingTopicId !== null || isBatchRefreshingRef.current) {
      return
    }

    const startedThemeId =
      mode === 'section' && selectionRef.current?.kind === 'theme'
        ? selectionRef.current.id
        : null
    const controller = new AbortController()
    streamAbortRef.current = controller
    abortedSilentlyRef.current = null

    setStreamingTopicId(targetTopicId)
    if (mode === 'focus') {
      setArchivedBriefing(null)
      setNoticeMessage(null)
      setErrorEvent(null)
    } else {
      setArchivedBriefing((prev) => (prev?.topic_id === targetTopicId ? null : prev))
      setSectionFeedback(null)
    }
    setStatusEvent({
      stage: 'collecting',
      message: 'Connexion au flux d’actualisation…',
    })
    setSourceEvents([])
    setStreamingCards([])

    let lastStatusMsg: string | null = null
    const collectedSourceEvents: SseSourceDoneEvent[] = []
    let capturedError: SseErrorEvent | null = null
    let doneNotice: string | null = null

    try {
      await streamBriefingRefresh(
        targetTopicId,
        {
          onStatus: (payload) => {
            setStatusEvent(payload)
            lastStatusMsg = payload.message
          },
          onSourceDone: (payload) => {
            collectedSourceEvents.push(payload)
            setSourceEvents((prev) => [...prev, payload])
          },
          onCard: (payload) => {
            setStreamingCards((prev) => upsertStreamingCard(prev, payload))
          },
          onDone: (payload) => {
            if (payload.briefing) {
              const freshBriefing = payload.briefing
              liveBriefingsRef.current.set(targetTopicId, freshBriefing)
              if (mode === 'focus') {
                if (
                  selectionRef.current?.kind === 'topic' &&
                  selectionRef.current.id === targetTopicId
                ) {
                  setLatestBriefing(freshBriefing)
                }
              } else {
                setThemeDetail((prev) =>
                  prev ? patchThemeDetailBriefing(prev, targetTopicId, freshBriefing) : prev,
                )
              }
            }
            if (payload.skipped) {
              doneNotice = lastStatusMsg || 'Édition en cache conservée.'
            } else {
              doneNotice = 'Nouvelle édition publiée.'
              setHistoryRefreshKey((prev) => prev + 1)
            }
          },
          onError: (payload) => {
            capturedError = payload
          },
        },
        controller.signal,
      )

      if (controller.signal.aborted) {
        return
      }

      if (mode === 'focus') {
        if (
          selectionRef.current?.kind === 'topic' &&
          selectionRef.current.id === targetTopicId
        ) {
          if (capturedError) {
            setErrorEvent(capturedError)
          } else if (doneNotice) {
            setNoticeMessage(doneNotice)
          }
        }
        const updatedDetail = await getTopic(targetTopicId)
        if (
          !controller.signal.aborted &&
          selectionRef.current?.kind === 'topic' &&
          selectionRef.current.id === targetTopicId
        ) {
          setTopicDetail(updatedDetail)
        }
      } else if (
        startedThemeId !== null &&
        selectionRef.current?.kind === 'theme' &&
        selectionRef.current.id === startedThemeId
      ) {
        setSectionFeedback({
          topicId: targetTopicId,
          noticeMessage: capturedError ? null : doneNotice,
          errorEvent: capturedError,
          sourceEvents: collectedSourceEvents,
        })
        loadThemeData(startedThemeId, { silent: true }).catch(() => {
          // Non-fatal; briefing already patched in state
        })
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (abortedSilentlyRef.current === controller) {
          return
        }
        if (
          mode === 'focus' &&
          selectionRef.current?.kind === 'topic' &&
          selectionRef.current.id === targetTopicId
        ) {
          setNoticeMessage('Actualisation interrompue.')
        } else if (
          mode === 'section' &&
          startedThemeId !== null &&
          selectionRef.current?.kind === 'theme' &&
          selectionRef.current.id === startedThemeId
        ) {
          setSectionFeedback({
            topicId: targetTopicId,
            noticeMessage: 'Actualisation interrompue.',
            errorEvent: null,
            sourceEvents: collectedSourceEvents,
          })
        }
      } else {
        const netErr: SseErrorEvent = {
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Erreur réseau durant le streaming SSE.',
        }
        if (
          mode === 'focus' &&
          selectionRef.current?.kind === 'topic' &&
          selectionRef.current.id === targetTopicId
        ) {
          setErrorEvent(netErr)
        } else if (
          mode === 'section' &&
          startedThemeId !== null &&
          selectionRef.current?.kind === 'theme' &&
          selectionRef.current.id === startedThemeId
        ) {
          setSectionFeedback({
            topicId: targetTopicId,
            noticeMessage: null,
            errorEvent: netErr,
            sourceEvents: collectedSourceEvents,
          })
        }
      }
    } finally {
      if (abortedSilentlyRef.current === controller) {
        abortedSilentlyRef.current = null
      }
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null
        setStreamingTopicId(null)
      }
    }
  }

  const handleRefreshBriefing = async () => {
    if (selectedTopicId === null || !topicDetail || topicDetail.sources.length === 0) {
      return
    }
    await runSingleTopicStream(selectedTopicId, 'focus')
  }

  const handleRefreshSection = async (topicId: number) => {
    const targetSection = themeDetail?.sections.find((s) => s.topic.id === topicId)
    if (!targetSection || targetSection.topic.sources.length === 0) {
      return
    }
    await runSingleTopicStream(topicId, 'section')
  }

  const runBatchRefresh = async (
    candidateTopics: TopicRead[],
    scope: 'all' | 'theme',
    label: string,
    scopedThemeId: number | null = null,
  ) => {
    if (loadingWorkspace || streamingTopicId !== null || isBatchRefreshingRef.current) {
      return
    }
    const queue = getRefreshableTopics(candidateTopics)
    if (queue.length === 0) {
      return
    }

    const controller = new AbortController()
    batchAbortRef.current = controller
    isBatchRefreshingRef.current = true

    setIsBatchRefreshing(true)
    setBatchThemeId(scopedThemeId)
    setBatchLabel(label)
    setArchivedBriefing(null)
    setStatusEvent(null)
    setSourceEvents([])
    setStreamingCards([])
    setNoticeMessage(null)
    setErrorEvent(null)
    setSectionFeedback(null)

    const noun = scope === 'theme' ? 'sous-thème' : 'rubrique'

    try {
      const result = await runSequentialTopicRefresh(queue, {
        signal: controller.signal,
        onProgress: (progress) => {
          setBatchProgress(progress)
        },
        onTopicStart: () => {
          setStatusEvent({
            stage: 'collecting',
            message: 'Connexion au flux d’actualisation…',
          })
          setSourceEvents([])
          setStreamingCards([])
        },
        onStatus: (_topicId, payload) => {
          setStatusEvent(payload)
        },
        onSourceDone: (_topicId, payload) => {
          setSourceEvents((prev) => [...prev, payload])
        },
        onCard: (_topicId, payload) => {
          setStreamingCards((prev) => upsertStreamingCard(prev, payload))
        },
        onDone: (topicId, payload) => {
          if (payload.briefing) {
            const freshBriefing = payload.briefing
            liveBriefingsRef.current.set(topicId, freshBriefing)
            if (selectionRef.current?.kind === 'topic' && selectionRef.current.id === topicId) {
              setLatestBriefing(freshBriefing)
            }
            if (selectionRef.current?.kind === 'theme') {
              setThemeDetail((prev) =>
                prev ? patchThemeDetailBriefing(prev, topicId, freshBriefing) : prev,
              )
            }
          }
          if (!payload.skipped) {
            setHistoryRefreshKey((prev) => prev + 1)
          }
        },
        onTopicFinish: async (topic) => {
          if (selectionRef.current?.kind === 'topic' && selectionRef.current.id === topic.id) {
            try {
              const updatedDetail = await getTopic(topic.id)
              if (
                selectionRef.current?.kind === 'topic' &&
                selectionRef.current.id === topic.id
              ) {
                setTopicDetail(updatedDetail)
              }
            } catch {
              // Non-fatal; topic detail will refresh on next navigation
            }
          }
        },
      })

      if (result.aborted) {
        const prefix =
          scope === 'theme' ? 'Actualisation du thème annulée' : 'Actualisation globale annulée'
        setNoticeMessage(
          `${prefix} (${result.processed}/${result.total} ${noun}${result.total > 1 ? 's' : ''} traité${scope === 'all' ? 'e' : ''}${result.processed > 1 ? 's' : ''}).`,
        )
      } else if (result.errorCount > 0) {
        setErrorEvent({
          code: 'batch_error',
          message: `${result.updatedCount} mise(s) à jour, ${result.skippedCount} inchangée(s), ${result.errorCount} erreur(s) : ${result.errors.join(' · ')}`,
        })
      } else {
        const prefix = scope === 'theme' ? 'Thème à jour' : 'Tout est à jour'
        setNoticeMessage(
          `${prefix} : ${result.updatedCount} édition${result.updatedCount > 1 ? 's' : ''} publiée${result.updatedCount > 1 ? 's' : ''}, ${result.skippedCount} inchangée${result.skippedCount > 1 ? 's' : ''}.`,
        )
      }

      refreshWorkspaceLists(selectionRef.current).catch(() => {
        // Ignore background list refresh error
      })
      if (selectionRef.current?.kind === 'theme') {
        loadThemeData(selectionRef.current.id, { silent: true }).catch(() => {
          // Non-fatal; briefings already patched live
        })
      }
    } finally {
      if (batchAbortRef.current === controller) {
        batchAbortRef.current = null
      }
      isBatchRefreshingRef.current = false
      setIsBatchRefreshing(false)
      setBatchThemeId(null)
      setBatchProgress(null)
      setStatusEvent(null)
      setSourceEvents([])
      setStreamingCards([])
    }
  }

  const handleRefreshAll = () => runBatchRefresh(allOrderedTopics, 'all', 'Tout actualiser', null)

  const handleRefreshTheme = () => {
    if (!selectedTheme) return
    void runBatchRefresh(selectedTheme.topics, 'theme', 'Actualiser le thème', selectedTheme.id)
  }

  const refreshableTopics = getRefreshableTopics(allOrderedTopics)
  const isStreamingFocusTopic =
    streamingTopicId !== null && selectedTopicId === streamingTopicId
  const isAnyRefreshRunning = streamingTopicId !== null || isBatchRefreshing
  const isViewingBatchTopic =
    isBatchRefreshing && batchProgress !== null && topicDetail?.id === batchProgress.currentTopicId
  const activeBriefing = archivedBriefing ?? latestBriefing
  const parentThemeOfTopic =
    topicDetail?.theme_id !== null && topicDetail?.theme_id !== undefined
      ? (themes.find((t) => t.id === topicDetail.theme_id) ?? null)
      : null
  const isEmptyWorkspace = themes.length === 0 && topics.length === 0
  const isThemeLoaded = selectedTheme !== null && themeDetail?.id === selectedTheme.id
  const hasThemeLoadFailed =
    selectedTheme !== null && !isThemeLoaded && themeLoadErrorId === selectedTheme.id
  const isThemeLoading = selectedTheme !== null && (loadingThemeDetail || (!isThemeLoaded && !hasThemeLoadFailed))
  const displayedThemeDetail: ThemeDetailRead | null =
    selectedTheme !== null && !hasThemeLoadFailed
      ? isThemeLoaded && themeDetail !== null
        ? themeDetail
        : buildFallbackThemeDetail(selectedTheme)
      : null
  const isBatchTargetingDisplayedTheme =
    isBatchRefreshing &&
    displayedThemeDetail !== null &&
    (batchThemeId === null || batchThemeId === displayedThemeDetail.id)
  const adjacentThemes =
    displayedThemeDetail !== null
      ? getAdjacentThemes(themes, displayedThemeDetail.id)
      : { prev: null, next: null, index: -1, total: themes.length }
  const activeThemeTransition =
    displayedThemeDetail !== null &&
    themeTransition?.targetThemeId === displayedThemeDetail.id
      ? themeTransition
      : null

  const activeStreamTopicName =
    streamingTopicId !== null
      ? (allOrderedTopics.find((t) => t.id === streamingTopicId)?.name ?? null)
      : null
  const hasRefreshDetails = isAnyRefreshRunning && (statusEvent !== null || sourceEvents.length > 0)

  const drawerTopic: TopicDetailRead | null =
    activeDrawer === null
      ? null
      : topicDetail?.id === activeDrawer.topicId
        ? topicDetail
        : (displayedThemeDetail?.sections.find((s) => s.topic.id === activeDrawer.topicId)
            ?.topic ?? null)

  const drawerLatestBriefing: BriefingRead | null =
    activeDrawer === null
      ? null
      : topicDetail?.id === activeDrawer.topicId
        ? latestBriefing
        : (displayedThemeDetail?.sections.find((s) => s.topic.id === activeDrawer.topicId)
            ?.briefing ?? null)

  const drawerSelectedBriefingId: number | null =
    drawerTopic === null
      ? null
      : archivedBriefing && archivedBriefing.topic_id === drawerTopic.id
        ? archivedBriefing.id
        : (drawerLatestBriefing?.id ?? null)

  const activeSourcesTopicId = activeDrawer?.kind === 'sources' ? activeDrawer.topicId : null
  const activeHistoryTopicId = activeDrawer?.kind === 'history' ? activeDrawer.topicId : null

  const handleCancelAnyRefresh = () => {
    if (isBatchRefreshing) {
      handleCancelBatchRefresh()
    } else if (streamingTopicId !== null) {
      cancelActiveStream(false)
    }
  }

  const handleCommandAction = (actionId: CommandActionId) => {
    switch (actionId) {
      case 'refresh-all':
        void handleRefreshAll()
        break
      case 'new-theme':
        openNewThemeForm()
        break
      case 'new-topic':
        openNewTopicForm(null)
        break
      case 'open-drawer':
        setSommaireOpen(true)
        break
      case 'open-models':
        onOpenModels()
        break
      case 'toggle-color-mode':
        onToggleColorMode()
        break
    }
  }

  return (
    <div>
      <WorkspaceTopNav
        themes={themes}
        standaloneTopics={standaloneTopics}
        selection={selection}
        activeTopicParentThemeId={topicDetail?.theme_id ?? null}
        colorMode={colorMode}
        activeModelId={activeModelId}
        canRefreshAll={!loadingWorkspace && refreshableTopics.length > 0}
        isAnyRefreshRunning={isAnyRefreshRunning}
        isBatchRefreshing={isBatchRefreshing}
        batchProgress={batchProgress}
        activeStreamLabel={activeStreamTopicName}
        refreshDetailsOpen={refreshDetailsOpen}
        hasRefreshDetails={hasRefreshDetails}
        onSelect={selectFromNavigation}
        onOpenDrawer={() => setSommaireOpen(true)}
        onCreateTheme={openNewThemeForm}
        onCreateStandaloneTopic={() => openNewTopicForm(null)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenModels={onOpenModels}
        onToggleColorMode={onToggleColorMode}
        onRefreshAll={handleRefreshAll}
        onCancelRefresh={handleCancelAnyRefresh}
        onToggleRefreshDetails={() => setRefreshDetailsOpen((prev) => !prev)}
      />

      {isAnyRefreshRunning && refreshDetailsOpen && (
        <RefreshProgress
          variant="strip"
          isStreaming={streamingTopicId !== null}
          statusEvent={statusEvent}
          sourceEvents={sourceEvents}
          noticeMessage={null}
          errorEvent={null}
          batchProgress={batchProgress}
          batchLabel={batchLabel}
          onCancelBatch={handleCancelAnyRefresh}
          onDismissNotice={() => setRefreshDetailsOpen(false)}
        />
      )}

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {/* New theme inline form */}
        {showNewThemeForm && (
          <form
            onSubmit={handleCreateTheme}
            className="kiosque-pop mb-6 flex flex-wrap items-end gap-3 rounded-xl border p-4"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              boxShadow: 'var(--card-shadow)',
            }}
          >
            <div className="min-w-[220px] flex-1">
              <label
                className="mb-1 block text-xs font-medium"
                style={{ color: 'var(--ink-muted)' }}
              >
                Nom du thème
              </label>
              <input
                type="text"
                required
                autoFocus
                maxLength={120}
                value={newThemeName}
                onChange={(e) => setNewThemeName(e.target.value)}
                placeholder="Ex. Actualité politique, Tech & IA, Économie…"
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-paper)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            <label
              className="flex items-center gap-2 pb-2 text-xs cursor-pointer"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <input
                type="checkbox"
                checked={newThemePublic}
                onChange={(e) => setNewThemePublic(e.target.checked)}
              />
              <span>Partager en lecture seule</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={creatingTheme}
                className="kiosque-cta rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {creatingTheme ? 'Création…' : 'Créer le thème'}
              </button>
              <button
                type="button"
                onClick={() => setShowNewThemeForm(false)}
                className="rounded-lg border px-3 py-2 text-xs cursor-pointer"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
              >
                Annuler
              </button>
            </div>
          </form>
        )}

        {/* New topic / subtopic inline form */}
        {showNewTopicForm && (
          <form
            onSubmit={handleCreateTopic}
            className="kiosque-pop mb-6 space-y-3 rounded-xl border p-4"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              boxShadow: 'var(--card-shadow)',
            }}
          >
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[200px] flex-1">
                <label
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {newTopicThemeId !== null ? 'Nom du sous-thème' : 'Nom du sujet'}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={120}
                  value={newTopicName}
                  onChange={(e) => setNewTopicName(e.target.value)}
                  placeholder={
                    newTopicThemeId !== null
                      ? 'Ex. Nationale, Internationale, Modèles ouverts…'
                      : 'Ex. IA & Modèles ouverts, Écosystème Python…'
                  }
                  className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-paper)',
                    color: 'var(--ink-primary)',
                  }}
                />
              </div>

              {themes.length > 0 && (
                <div className="min-w-[170px]">
                  <label
                    className="mb-1 block text-xs font-medium"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Thème parent
                  </label>
                  <select
                    value={newTopicThemeId === null ? '' : String(newTopicThemeId)}
                    onChange={(e) => {
                      const nextId = e.target.value ? Number(e.target.value) : null
                      setNewTopicThemeId(nextId)
                      setNewTopicMaxCards(nextId !== null ? 3 : 5)
                    }}
                    className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{
                      borderColor: 'var(--border-rule)',
                      backgroundColor: 'var(--bg-paper)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <option value="">Sans thème</option>
                    {themes.map((theme) => (
                      <option key={theme.id} value={String(theme.id)}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <span
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Densité
                </span>
                <div
                  className="inline-flex rounded-lg border p-0.5 text-xs"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-paper)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setNewTopicMaxCards(3)}
                    className="rounded-md px-2.5 py-1.5 font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor:
                        newTopicMaxCards === 3 ? 'var(--accent-soft)' : 'transparent',
                      color: newTopicMaxCards === 3 ? 'var(--accent)' : 'var(--ink-muted)',
                    }}
                  >
                    1–3 cartes
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewTopicMaxCards(5)}
                    className="rounded-md px-2.5 py-1.5 font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor:
                        newTopicMaxCards === 5 ? 'var(--accent-soft)' : 'transparent',
                      color: newTopicMaxCards === 5 ? 'var(--accent)' : 'var(--ink-muted)',
                    }}
                  >
                    1–5 cartes
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label
                className="flex items-center gap-2 text-xs cursor-pointer"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <input
                  type="checkbox"
                  checked={newTopicPublic}
                  onChange={(e) => setNewTopicPublic(e.target.checked)}
                />
                <span>Partager en lecture seule</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={creatingTopic}
                  className="kiosque-cta rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {creatingTopic ? 'Création…' : 'Créer'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewTopicForm(false)}
                  className="rounded-lg border px-3 py-2 text-xs cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  Annuler
                </button>
              </div>
            </div>
          </form>
        )}

        {globalError && (
          <div
            className="mb-6 rounded-xl border px-4 py-3 text-sm"
            style={{
              borderColor: 'var(--danger)',
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
            }}
          >
            {globalError}
          </div>
        )}

        {loadingWorkspace && (
          <div className="py-16 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
            Chargement de votre kiosque…
          </div>
        )}

        {!loadingWorkspace && isEmptyWorkspace && (
          <div
            className="rounded-xl border border-dashed px-6 py-14 text-center"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <p className="font-display text-2xl font-bold">Bienvenue dans votre kiosque</p>
            <p
              className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
              style={{ color: 'var(--ink-muted)' }}
            >
              Créez un thème pour composer une Une Bento multi-rubriques (ex. Actualités →
              Nationale, Internationale), ou démarrez avec un sujet indépendant.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={openNewThemeForm}
                className="kiosque-cta inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
              >
                <PlusIcon className="h-4 w-4" />
                <span>Créer un thème</span>
              </button>
              <button
                type="button"
                onClick={() => openNewTopicForm(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-xs font-semibold cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-paper)',
                  color: 'var(--ink-primary)',
                }}
              >
                <PlusIcon className="h-4 w-4" />
                <span>Créer un sujet</span>
              </button>
            </div>
          </div>
        )}

        {/* Composed Theme Reading View */}
        {!loadingWorkspace && displayedThemeDetail && (
          <ThemeView
            theme={displayedThemeDetail}
            themes={themes}
            parentTheme={selectedTheme}
            loading={isThemeLoading && !isThemeLoaded}
            updatingMeta={updatingThemeMeta}
            updatingTopicMeta={updatingTopicMeta}
            isAnyRefreshRunning={isAnyRefreshRunning}
            isBatchRefreshing={isBatchTargetingDisplayedTheme}
            batchLabel={batchLabel}
            batchProgress={isBatchTargetingDisplayedTheme ? batchProgress : null}
            streamingTopicId={streamingTopicId}
            statusEvent={statusEvent}
            sourceEvents={sourceEvents}
            streamingCards={streamingCards}
            themeNoticeMessage={
              batchThemeId === null || batchThemeId === displayedThemeDetail.id
                ? noticeMessage
                : null
            }
            themeErrorEvent={
              batchThemeId === null || batchThemeId === displayedThemeDetail.id
                ? errorEvent
                : null
            }
            sectionFeedback={sectionFeedback}
            archivedBriefing={archivedBriefing}
            activeSourcesTopicId={activeSourcesTopicId}
            activeHistoryTopicId={activeHistoryTopicId}
            copiedTopicPublicUrlId={copiedPublicUrlTopicId}
            onDismissThemeNotice={() => {
              setNoticeMessage(null)
              setErrorEvent(null)
            }}
            onDismissSectionFeedback={() => setSectionFeedback(null)}
            onClearArchivedBriefing={() => setArchivedBriefing(null)}
            onActiveSectionChange={handleActiveThemeSectionChange}
            onRenameTheme={handleRenameTheme}
            onTogglePublic={handleToggleThemePublic}
            onDeleteTheme={handleDeleteTheme}
            onAddSubtopic={() => openNewTopicForm(displayedThemeDetail.id)}
            onOpenSectionSources={handleOpenSectionSources}
            onOpenSectionHistory={handleOpenSectionHistory}
            onRenameSectionTopic={handleRenameTopic}
            onToggleSectionTopicPublic={handleToggleTopicPublic}
            onChangeSectionTopicTheme={handleChangeTopicTheme}
            onChangeSectionTopicMaxCards={handleChangeTopicMaxCards}
            onChangeSectionTopicLanguage={handleChangeTopicLanguage}
            onSaveSectionTopicEditorialFocus={handleSaveEditorialFocus}
            onDeleteSectionTopic={handleDeleteTopic}
            onOpenPublicSlug={onOpenPublicSlug}
            onCopyTopicPublicUrl={(topic) => {
              void handleCopyPublicUrl(topic)
            }}
            onOpenOrganizer={() => setSommaireOpen(true)}
            onRefreshTheme={handleRefreshTheme}
            onCancelBatch={handleCancelBatchRefresh}
            onRefreshSection={(topicId) => {
              void handleRefreshSection(topicId)
            }}
            onCancelSectionStream={() => cancelActiveStream(false)}
            onOpenPublicThemeSlug={onOpenPublicThemeSlug}
            onCopyFallback={(url) => setNoticeMessage(`Lien public : ${url}`)}
            entryPage={activeThemeTransition?.entry ?? 'saved'}
            entrySlideDirection={activeThemeTransition?.slideDirection ?? null}
            prevTheme={adjacentThemes.prev}
            nextTheme={adjacentThemes.next}
            themePosition={adjacentThemes.index >= 0 ? adjacentThemes.index + 1 : undefined}
            totalThemes={adjacentThemes.total}
            onNavigatePrevTheme={
              adjacentThemes.prev
                ? () => handleNavigateAdjacentTheme(adjacentThemes.prev!.id, 'prev')
                : undefined
            }
            onNavigateNextTheme={
              adjacentThemes.next
                ? () => handleNavigateAdjacentTheme(adjacentThemes.next!.id, 'next')
                : undefined
            }
          />
        )}

        {/* Subtopic / Standalone Topic Focus View */}
        {!loadingWorkspace && selectedTopicId !== null && topicDetail && (
          <div>
            <header className="relative mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
                  {parentThemeOfTopic ? (
                    <button
                      type="button"
                      onClick={() =>
                        selectWorkspaceItem({ kind: 'theme', id: parentThemeOfTopic.id })
                      }
                      className="rounded border px-2 py-0.5 font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      ← {parentThemeOfTopic.name}
                    </button>
                  ) : (
                    <span
                      className="rounded border px-1.5 py-0.5 font-semibold"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      Sujet
                    </span>
                  )}

                  {/* Clickable whisper-quiet settings summary */}
                  <button
                    type="button"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => setTopicConfigOpen((prev) => !prev)}
                    title="Cliquer pour modifier les paramètres du sujet"
                    className="group inline-flex flex-wrap items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {activeBriefing && (
                      <>
                        <span>{formatShortDate(activeBriefing.created_at)}</span>
                        <span>·</span>
                        <span>{activeBriefing.reading_time_min} min</span>
                        <span>·</span>
                      </>
                    )}
                    <span>{topicDetail.max_cards <= 3 ? 'Concis' : 'Standard'}</span>
                    <span>·</span>
                    <span>{(topicDetail.language ?? 'fr').toUpperCase()}</span>
                    <span>·</span>
                    <span>{topicDetail.is_public ? 'Public' : 'Privé'}</span>
                    {topicDetail.editorial_focus && (
                      <>
                        <span>·</span>
                        <span style={{ color: 'var(--accent)' }}>Consigne</span>
                      </>
                    )}
                    <span
                      className="ml-1 font-sans text-[11px] font-semibold opacity-0 transition-opacity group-hover:opacity-100"
                      style={{ color: 'var(--accent)' }}
                    >
                      Modifier ▾
                    </span>
                  </button>
                </div>

                <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
                  {topicDetail.name}
                </h1>
              </div>

              <div className="relative flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveDrawer({ kind: 'sources', topicId: topicDetail.id })}
                  className="inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                  style={{
                    borderColor:
                      activeSourcesTopicId === topicDetail.id
                        ? 'var(--accent)'
                        : 'var(--border-strong)',
                    backgroundColor:
                      activeSourcesTopicId === topicDetail.id
                        ? 'var(--accent-soft)'
                        : 'var(--bg-surface)',
                    color:
                      activeSourcesTopicId === topicDetail.id
                        ? 'var(--accent)'
                        : 'var(--ink-secondary)',
                  }}
                >
                  Sources ({topicDetail.sources.length})
                </button>

                <button
                  type="button"
                  onClick={() => setActiveDrawer({ kind: 'history', topicId: topicDetail.id })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                  style={{
                    borderColor:
                      activeHistoryTopicId === topicDetail.id
                        ? 'var(--accent)'
                        : 'var(--border-strong)',
                    backgroundColor:
                      activeHistoryTopicId === topicDetail.id
                        ? 'var(--accent-soft)'
                        : 'var(--bg-surface)',
                    color:
                      activeHistoryTopicId === topicDetail.id
                        ? 'var(--accent)'
                        : 'var(--ink-secondary)',
                  }}
                >
                  <HistoryIcon className="h-3.5 w-3.5" />
                  <span>Historique</span>
                </button>

                <button
                  type="button"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => setTopicConfigOpen((prev) => !prev)}
                  aria-expanded={topicConfigOpen}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
                  style={{
                    borderColor: topicConfigOpen ? 'var(--accent)' : 'var(--border-strong)',
                    backgroundColor: topicConfigOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: topicConfigOpen ? 'var(--accent)' : 'var(--ink-secondary)',
                  }}
                >
                  <SlidersIcon className="h-3.5 w-3.5" />
                  <span>Configurer</span>
                </button>

                {!isAnyRefreshRunning && (
                  <button
                    type="button"
                    onClick={handleRefreshBriefing}
                    disabled={loadingBriefing || topicDetail.sources.length === 0}
                    title={
                      topicDetail.sources.length === 0
                        ? 'Ajoutez au moins une source avant d’actualiser'
                        : 'Actualiser ce sujet'
                    }
                    className="kiosque-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  >
                    <RefreshIcon className="kiosque-spin h-3.5 w-3.5" />
                    <span>Actualiser</span>
                  </button>
                )}

                <TopicConfigPopover
                  open={topicConfigOpen}
                  onClose={() => setTopicConfigOpen(false)}
                  topic={topicDetail}
                  themes={themes}
                  parentTheme={parentThemeOfTopic}
                  updatingMeta={updatingTopicMeta}
                  isAnyRefreshRunning={isAnyRefreshRunning}
                  copiedPublicUrl={copiedPublicUrlTopicId === topicDetail.id}
                  onRename={(newName) => handleRenameTopic(topicDetail, newName)}
                  onTogglePublic={() => handleToggleTopicPublic(topicDetail)}
                  onChangeTheme={(nextThemeId) => handleChangeTopicTheme(topicDetail, nextThemeId)}
                  onChangeMaxCards={(maxCards) => handleChangeTopicMaxCards(topicDetail, maxCards)}
                  onChangeLanguage={(lang) => handleChangeTopicLanguage(topicDetail, lang)}
                  onSaveEditorialFocus={(focus) => handleSaveEditorialFocus(topicDetail, focus)}
                  onOpenPublicSlug={onOpenPublicSlug}
                  onCopyPublicUrl={() => {
                    void handleCopyPublicUrl(topicDetail)
                  }}
                  onDelete={() => handleDeleteTopic(topicDetail)}
                />
              </div>
            </header>

            {/* Completion / Error notice (live stream progress stays in TopNav capsule) */}
            {!isAnyRefreshRunning && (noticeMessage || errorEvent) && (
              <RefreshProgress
                isStreaming={false}
                statusEvent={null}
                sourceEvents={sourceEvents}
                noticeMessage={noticeMessage}
                errorEvent={errorEvent}
                onDismissNotice={() => {
                  setNoticeMessage(null)
                  setErrorEvent(null)
                }}
              />
            )}

            {loadingBriefing ? (
              <div
                className="rounded-xl border px-6 py-14 text-center text-sm"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-muted)',
                }}
              >
                Ouverture de l’édition…
              </div>
            ) : (
              <BriefingView
                topicName={topicDetail.name}
                briefing={activeBriefing}
                streamingCards={
                  isStreamingFocusTopic || isViewingBatchTopic ? streamingCards : []
                }
                isStreaming={isStreamingFocusTopic || isViewingBatchTopic}
                isArchived={archivedBriefing !== null}
                onReturnToLatest={() => setArchivedBriefing(null)}
              />
            )}
          </div>
        )}
      </main>

      {/* Sommaire & Drag-and-Drop Organizer Drawer (closed by default) */}
      <SlideOverDrawer
        open={sommaireOpen}
        onClose={() => setSommaireOpen(false)}
        title="Sommaire & Organisation"
        subtitle="Glissez-déposez pour réordonner thèmes et rubriques"
        side="left"
        widthClass="max-w-xs"
      >
        <WorkspaceSidebar
          themes={themes}
          standaloneTopics={standaloneTopics}
          selection={selection}
          activeThemeSectionId={activeThemeSectionId}
          embedded
          onCloseDrawer={() => setSommaireOpen(false)}
          onSelect={selectFromNavigation}
          onCreateThemeClick={() => {
            setSommaireOpen(false)
            openNewThemeForm()
          }}
          onCreateStandaloneTopicClick={() => {
            setSommaireOpen(false)
            openNewTopicForm(null)
          }}
          onCreateSubtopicInline={handleCreateSubtopicInline}
          onMoveTheme={handleMoveTheme}
          onMoveTopic={handleMoveTopic}
          onReorderThemesByDrop={handleReorderThemesByDrop}
          onMoveTopicByDrop={handleMoveTopicByDrop}
          onGroupTopicsIntoTheme={handleGroupTopicsIntoTheme}
          isReordering={isReordering}
        />
      </SlideOverDrawer>

      {/* Sources Slide-Over Drawer */}
      <SlideOverDrawer
        open={activeDrawer?.kind === 'sources' && drawerTopic !== null}
        onClose={() => setActiveDrawer(null)}
        title={drawerTopic ? `Sources · ${drawerTopic.name}` : 'Sources'}
        subtitle="Flux RSS/Atom, GitHub Releases et recherche assistée"
        side="right"
        widthClass="max-w-lg"
      >
        {drawerTopic && (
          <SourcesPanel
            embedded
            topicId={drawerTopic.id}
            topicName={drawerTopic.name}
            sources={drawerTopic.sources}
            onSourcesChanged={() => handleSourcesChanged(drawerTopic.id)}
          />
        )}
      </SlideOverDrawer>

      {/* History Slide-Over Drawer */}
      <SlideOverDrawer
        open={activeDrawer?.kind === 'history' && drawerTopic !== null}
        onClose={() => setActiveDrawer(null)}
        title={drawerTopic ? `Historique · ${drawerTopic.name}` : 'Historique'}
        subtitle="Consulter les éditions précédentes"
        side="right"
        widthClass="max-w-md"
      >
        {drawerTopic && (
          <HistoryPanel
            embedded
            topicId={drawerTopic.id}
            refreshKey={historyRefreshKey}
            selectedBriefingId={drawerSelectedBriefingId}
            onSelectBriefing={(edition) => {
              if (drawerLatestBriefing && edition.id === drawerLatestBriefing.id) {
                setArchivedBriefing(null)
              } else {
                setArchivedBriefing(edition)
              }
              setActiveDrawer(null)
            }}
          />
        )}
      </SlideOverDrawer>

      {/* Command Palette (⌘K) */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        themes={themes}
        standaloneTopics={standaloneTopics}
        canRefreshAll={!loadingWorkspace && refreshableTopics.length > 0}
        isAnyRefreshRunning={isAnyRefreshRunning}
        colorMode={colorMode}
        onSelectTheme={(themeId) => selectFromNavigation({ kind: 'theme', id: themeId })}
        onSelectTopic={(topicId) => selectFromNavigation({ kind: 'topic', id: topicId })}
        onRunAction={handleCommandAction}
      />
    </div>
  )
}
