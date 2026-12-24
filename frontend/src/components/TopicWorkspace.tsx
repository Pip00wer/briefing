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
import { streamBriefingRefresh } from '../lib/sse'
import type { SlideDirection, ThemePageEntry } from '../lib/themePagination'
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
import { HistoryPanel } from './HistoryPanel'
import { FolderIcon, GlobeIcon, HistoryIcon, PlusIcon, RefreshIcon, TrashIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import { SourcesPanel } from './SourcesPanel'
import { ThemeView, type SectionRefreshFeedback } from './ThemeView'
import { WorkspaceSidebar, type GroupTopicsRequest } from './WorkspaceSidebar'

export { ACTIVE_TOPIC_STORAGE_KEY }

interface TopicWorkspaceProps {
  onOpenPublicSlug: (slug: string) => void
  onOpenPublicThemeSlug?: (slug: string) => void
  initialTopicId?: number | null
  initialThemeId?: number | null
  initialNotice?: string | null
  onConsumeInitialSelection?: () => void
  sidebarCollapsed?: boolean
  mobileSidebarOpen?: boolean
  onCloseMobileSidebar?: () => void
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
  sidebarCollapsed = false,
  mobileSidebarOpen = false,
  onCloseMobileSidebar,
}: TopicWorkspaceProps) {
  const [themes, setThemes] = useState<ThemeRead[]>([])
  const [topics, setTopics] = useState<TopicRead[]>([])
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null)
  const [themeTransition, setThemeTransition] = useState<{
    targetThemeId: number
    entry: ThemePageEntry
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

  // Topic rename / delete / settings state
  const [isRenamingTopic, setIsRenamingTopic] = useState(false)
  const [renameTopicValue, setRenameTopicValue] = useState('')
  const [isEditingEditorialFocus, setIsEditingEditorialFocus] = useState(false)
  const [editorialFocusValue, setEditorialFocusValue] = useState('')
  const [confirmingDeleteTopic, setConfirmingDeleteTopic] = useState(false)
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false)
  const [updatingTopicMeta, setUpdatingTopicMeta] = useState(false)
  const [updatingThemeMeta, setUpdatingThemeMeta] = useState(false)

  // Drawers (topic focus view)
  const [showSources, setShowSources] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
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

  selectionRef.current = selection

  const selectWorkspaceItem = useCallback(
    (
      next: WorkspaceSelection | null,
      transition: { entry: ThemePageEntry; slideDirection: SlideDirection } | null = null,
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
    setIsRenamingTopic(false)
    setIsEditingEditorialFocus(false)
    setConfirmingDeleteTopic(false)
    setCopiedPublicUrl(false)

    if (selectedTopicId !== null) {
      setThemeDetail(null)
      setThemeLoadErrorId(null)
      setLoadingThemeDetail(false)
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

  const handleOpenSubtopic = (topicId: number, options?: { openSources?: boolean }) => {
    if (options?.openSources) {
      setShowSources(true)
      setShowHistory(false)
    }
    selectWorkspaceItem({ kind: 'topic', id: topicId })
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
      await refreshWorkspaceLists({ kind: 'topic', id: created.id })
      setShowSources(true)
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
      await refreshWorkspaceLists({ kind: 'topic', id: created.id })
      setShowSources(true)
      setShowHistory(false)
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

  const handleRenameTopicSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!topicDetail) return
    const trimmed = renameTopicValue.trim()
    if (!trimmed) return

    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { name: trimmed })
      setTopicDetail((prev) => (prev ? { ...prev, name: updated.name, slug: updated.slug } : prev))
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
      setIsRenamingTopic(false)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de renommer ce sujet.')
    }
  }

  const handleToggleTopicPublic = async () => {
    if (!topicDetail) return
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { is_public: !topicDetail.is_public })
      setTopicDetail((prev) => (prev ? { ...prev, is_public: updated.is_public } : prev))
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de modifier la visibilité.')
    }
  }

  const handleChangeTopicTheme = async (nextThemeId: number | null) => {
    if (!topicDetail || nextThemeId === topicDetail.theme_id) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { theme_id: nextThemeId })
      setTopicDetail((prev) =>
        prev ? { ...prev, theme_id: updated.theme_id, position: updated.position } : prev,
      )
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de déplacer ce sujet vers ce thème.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleChangeTopicMaxCards = async (maxCards: 3 | 5) => {
    if (!topicDetail || topicDetail.max_cards === maxCards) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { max_cards: maxCards })
      setTopicDetail((prev) => (prev ? { ...prev, max_cards: updated.max_cards } : prev))
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier le plafond de cartes.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleChangeTopicLanguage = async (language: TopicLanguage) => {
    if (!topicDetail || (topicDetail.language ?? 'fr') === language) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { language })
      setTopicDetail((prev) => (prev ? { ...prev, language: updated.language } : prev))
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier la langue de synthèse.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleSaveEditorialFocus = async (nextFocus: string | null) => {
    if (!topicDetail) return
    setUpdatingTopicMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { editorial_focus: nextFocus })
      setTopicDetail((prev) =>
        prev ? { ...prev, editorial_focus: updated.editorial_focus } : prev,
      )
      setIsEditingEditorialFocus(false)
      await refreshWorkspaceLists({ kind: 'topic', id: updated.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible d’enregistrer la consigne éditoriale.',
      )
    } finally {
      setUpdatingTopicMeta(false)
    }
  }

  const handleEditorialFocusSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleaned = editorialFocusValue.trim()
    await handleSaveEditorialFocus(cleaned || null)
  }

  const handleDeleteTopic = async () => {
    if (!topicDetail || streamingTopicId !== null || isBatchRefreshingRef.current) return
    setGlobalError(null)
    try {
      const deletingId = topicDetail.id
      const parentThemeId = topicDetail.theme_id
      await deleteTopic(deletingId)
      setConfirmingDeleteTopic(false)
      await refreshWorkspaceLists(
        parentThemeId !== null ? { kind: 'theme', id: parentThemeId } : null,
      )
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de supprimer ce sujet.')
    }
  }

  const handleCopyPublicUrl = async () => {
    if (!topicDetail) return
    const fullUrl = `${window.location.origin}/p/${topicDetail.slug}`
    try {
      await navigator.clipboard.writeText(fullUrl)
      setCopiedPublicUrl(true)
      window.setTimeout(() => setCopiedPublicUrl(false), 2000)
    } catch {
      setNoticeMessage(`Lien public : ${fullUrl}`)
    }
  }

  const handleSourcesChanged = async () => {
    if (selectedTopicId === null) return
    const [detail] = await Promise.all([
      getTopic(selectedTopicId),
      refreshWorkspaceLists({ kind: 'topic', id: selectedTopicId }),
    ])
    setTopicDetail(detail)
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
              if (
                mode === 'focus' &&
                selectionRef.current?.kind === 'topic' &&
                selectionRef.current.id === targetTopicId
              ) {
                setHistoryRefreshKey((prev) => prev + 1)
              }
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
          if (
            !payload.skipped &&
            selectionRef.current?.kind === 'topic' &&
            selectionRef.current.id === topicId
          ) {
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

  return (
    <div className="flex items-start gap-6 lg:gap-8">
      <WorkspaceSidebar
        themes={themes}
        standaloneTopics={standaloneTopics}
        selection={selection}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => onCloseMobileSidebar?.()}
        onSelect={selectWorkspaceItem}
        onCreateThemeClick={openNewThemeForm}
        onCreateStandaloneTopicClick={() => openNewTopicForm(null)}
        onCreateSubtopicInline={handleCreateSubtopicInline}
        onMoveTheme={handleMoveTheme}
        onMoveTopic={handleMoveTopic}
        onReorderThemesByDrop={handleReorderThemesByDrop}
        onMoveTopicByDrop={handleMoveTopicByDrop}
        onGroupTopicsIntoTheme={handleGroupTopicsIntoTheme}
        canRefreshAll={!loadingWorkspace && refreshableTopics.length > 0}
        refreshableCount={refreshableTopics.length}
        isAnyRefreshRunning={isAnyRefreshRunning}
        isRefreshingAll={isBatchRefreshing}
        batchProgress={batchProgress}
        onRefreshAll={handleRefreshAll}
        onCancelRefreshAll={handleCancelBatchRefresh}
        isReordering={isReordering}
      />

      <div className="mx-auto min-w-0 max-w-3xl flex-1">
        {/* New theme inline form */}
        {showNewThemeForm && (
          <form
            onSubmit={handleCreateTheme}
            className="mb-6 flex flex-wrap items-end gap-3 rounded-xl border p-4"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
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
                className="rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                {creatingTheme ? 'Création…' : 'Créer le thème'}
              </button>
              <button
                type="button"
                onClick={() => setShowNewThemeForm(false)}
                className="rounded-lg border px-3 py-2 text-sm cursor-pointer"
                style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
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
            className="mb-6 space-y-3 rounded-xl border p-4"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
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
                  className="rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  {creatingTopic ? 'Création…' : 'Créer'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewTopicForm(false)}
                  className="rounded-lg border px-3 py-2 text-sm cursor-pointer"
                  style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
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
              borderColor: 'var(--accent)',
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent)',
            }}
          >
            {globalError}
          </div>
        )}

        {loadingWorkspace && (
          <div className="py-12 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
            Chargement de vos rubriques…
          </div>
        )}

        {!loadingWorkspace && isEmptyWorkspace && (
          <div
            className="rounded-xl border px-6 py-14 text-center"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <p className="font-editorial text-2xl font-semibold">Bienvenue dans votre journal</p>
            <p
              className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
              style={{ color: 'var(--ink-muted)' }}
            >
              Créez un thème pour regrouper plusieurs sous-thèmes (ex. Actualité politique →
              Nationale, Internationale), ou démarrez avec un sujet indépendant.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={openNewThemeForm}
                className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <PlusIcon className="h-4 w-4" />
                <span>Créer un thème</span>
              </button>
              <button
                type="button"
                onClick={() => openNewTopicForm(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-medium cursor-pointer"
                style={{
                  borderColor: 'var(--border-rule)',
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
            loading={isThemeLoading && !isThemeLoaded}
            updatingMeta={updatingThemeMeta}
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
            onDismissThemeNotice={() => {
              setNoticeMessage(null)
              setErrorEvent(null)
            }}
            onDismissSectionFeedback={() => setSectionFeedback(null)}
            onRenameTheme={handleRenameTheme}
            onTogglePublic={handleToggleThemePublic}
            onDeleteTheme={handleDeleteTheme}
            onAddSubtopic={() => openNewTopicForm(displayedThemeDetail.id)}
            onOpenSubtopic={handleOpenSubtopic}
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
            {parentThemeOfTopic && (
              <div
                className="mb-3 flex items-center gap-1.5 text-xs"
                style={{ color: 'var(--ink-muted)' }}
              >
                <button
                  type="button"
                  onClick={() => selectWorkspaceItem({ kind: 'theme', id: parentThemeOfTopic.id })}
                  className="inline-flex items-center gap-1 underline-offset-4 hover:text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <FolderIcon className="h-3.5 w-3.5" />
                  <span>{parentThemeOfTopic.name}</span>
                </button>
                <span>/</span>
                <span style={{ color: 'var(--ink-secondary)' }}>{topicDetail.name}</span>
              </div>
            )}

            {/* Active Topic Header & Action Toolbar */}
            <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                {isRenamingTopic ? (
                  <form
                    onSubmit={handleRenameTopicSubmit}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      required
                      autoFocus
                      maxLength={120}
                      value={renameTopicValue}
                      onChange={(e) => setRenameTopicValue(e.target.value)}
                      className="font-editorial rounded-lg border px-3 py-1.5 text-xl font-semibold outline-none"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                    <button
                      type="submit"
                      className="rounded-lg px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      Enregistrer
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsRenamingTopic(false)}
                      className="rounded-lg border px-3 py-1.5 text-xs cursor-pointer"
                      style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                    >
                      Annuler
                    </button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-3">
                    <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
                      {topicDetail.name}
                    </h1>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameTopicValue(topicDetail.name)
                        setIsRenamingTopic(true)
                      }}
                      className="text-xs underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Renommer
                    </button>
                  </div>
                )}

                <div
                  className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <button
                    type="button"
                    onClick={handleToggleTopicPublic}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 transition-colors cursor-pointer"
                    style={{
                      borderColor: topicDetail.is_public
                        ? 'var(--accent)'
                        : 'var(--border-rule)',
                      backgroundColor: topicDetail.is_public
                        ? 'var(--accent-soft)'
                        : 'transparent',
                      color: topicDetail.is_public ? 'var(--accent)' : 'var(--ink-muted)',
                    }}
                  >
                    <GlobeIcon className="h-3 w-3" />
                    <span>{topicDetail.is_public ? 'Public (lecture seule)' : 'Privé'}</span>
                  </button>

                  {topicDetail.is_public &&
                    (parentThemeOfTopic && !parentThemeOfTopic.is_public ? (
                      <span>
                        Masqué publiquement tant que le thème « {parentThemeOfTopic.name} » est privé
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenPublicSlug(topicDetail.slug)}
                          className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                        >
                          Aperçu /p/{topicDetail.slug}
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyPublicUrl}
                          className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                        >
                          {copiedPublicUrl ? 'Lien copié' : 'Copier le lien'}
                        </button>
                      </>
                    ))}
                </div>

                {/* Theme attachment + card density controls */}
                <div
                  className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {themes.length > 0 && (
                    <label className="inline-flex items-center gap-1.5">
                      <span>Thème :</span>
                      <select
                        aria-label="Thème parent du sujet"
                        disabled={updatingTopicMeta}
                        value={topicDetail.theme_id === null ? '' : String(topicDetail.theme_id)}
                        onChange={(e) =>
                          handleChangeTopicTheme(e.target.value ? Number(e.target.value) : null)
                        }
                        className="rounded-md border px-2 py-1 text-xs outline-none"
                        style={{
                          borderColor: 'var(--border-rule)',
                          backgroundColor: 'var(--bg-surface)',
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
                    </label>
                  )}

                  <div className="inline-flex items-center gap-1.5">
                    <span>Densité :</span>
                    <div
                      className="inline-flex rounded-md border p-0.5"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      <button
                        type="button"
                        disabled={updatingTopicMeta}
                        onClick={() => handleChangeTopicMaxCards(3)}
                        aria-pressed={topicDetail.max_cards <= 3}
                        className="rounded px-2 py-0.5 font-medium transition-colors cursor-pointer"
                        style={{
                          backgroundColor:
                            topicDetail.max_cards <= 3 ? 'var(--accent-soft)' : 'transparent',
                          color:
                            topicDetail.max_cards <= 3 ? 'var(--accent)' : 'var(--ink-muted)',
                        }}
                      >
                        Concis (1–3)
                      </button>
                      <button
                        type="button"
                        disabled={updatingTopicMeta}
                        onClick={() => handleChangeTopicMaxCards(5)}
                        aria-pressed={topicDetail.max_cards > 3}
                        className="rounded px-2 py-0.5 font-medium transition-colors cursor-pointer"
                        style={{
                          backgroundColor:
                            topicDetail.max_cards > 3 ? 'var(--accent-soft)' : 'transparent',
                          color:
                            topicDetail.max_cards > 3 ? 'var(--accent)' : 'var(--ink-muted)',
                        }}
                      >
                        Standard (1–5)
                      </button>
                    </div>
                  </div>

                  <div className="inline-flex items-center gap-1.5">
                    <span>Langue :</span>
                    <div
                      role="group"
                      aria-label="Langue de synthèse du sujet"
                      className="inline-flex rounded-md border p-0.5"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      {(['fr', 'en'] as const).map((langOption) => {
                        const isSelected = (topicDetail.language ?? 'fr') === langOption
                        return (
                          <button
                            key={langOption}
                            type="button"
                            disabled={updatingTopicMeta}
                            onClick={() => handleChangeTopicLanguage(langOption)}
                            aria-pressed={isSelected}
                            className="rounded px-2 py-0.5 font-medium uppercase transition-colors cursor-pointer"
                            style={{
                              backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                              color: isSelected ? 'var(--accent)' : 'var(--ink-muted)',
                            }}
                          >
                            {langOption.toUpperCase()}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {/* Editorial focus inline control */}
                <div className="mt-2.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {isEditingEditorialFocus ? (
                    <form
                      onSubmit={handleEditorialFocusSubmit}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && !updatingTopicMeta) {
                          setIsEditingEditorialFocus(false)
                        }
                      }}
                      className="space-y-2 rounded-lg border p-3"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="topic-editorial-focus"
                          className="font-medium"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          Consigne éditoriale
                        </label>
                        <span>{editorialFocusValue.length}/300</span>
                      </div>
                      <textarea
                        id="topic-editorial-focus"
                        rows={2}
                        autoFocus
                        maxLength={300}
                        value={editorialFocusValue}
                        onChange={(e) => setEditorialFocusValue(e.target.value)}
                        placeholder="Ex. Focus technique & business, ignorer les rumeurs ou l’actu purement tech déjà couverte ailleurs"
                        className="w-full resize-none rounded-md border px-2.5 py-1.5 text-xs leading-relaxed outline-none focus:ring-1"
                        style={{
                          borderColor: 'var(--border-rule)',
                          backgroundColor: 'var(--bg-paper)',
                          color: 'var(--ink-primary)',
                        }}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={updatingTopicMeta}
                          className="rounded-md px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
                          style={{ backgroundColor: 'var(--accent)' }}
                        >
                          Enregistrer
                        </button>
                        {topicDetail.editorial_focus && (
                          <button
                            type="button"
                            disabled={updatingTopicMeta}
                            onClick={() => handleSaveEditorialFocus(null)}
                            className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-50 cursor-pointer"
                            style={{
                              borderColor: 'var(--border-rule)',
                              color: 'var(--accent)',
                            }}
                          >
                            Effacer
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={updatingTopicMeta}
                          onClick={() => setIsEditingEditorialFocus(false)}
                          className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-50 cursor-pointer"
                          style={{
                            borderColor: 'var(--border-rule)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          Annuler
                        </button>
                      </div>
                    </form>
                  ) : topicDetail.editorial_focus ? (
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        Consigne : « {topicDetail.editorial_focus} »
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditorialFocusValue(topicDetail.editorial_focus ?? '')
                          setIsEditingEditorialFocus(true)
                        }}
                        className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                      >
                        Modifier
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditorialFocusValue('')
                        setIsEditingEditorialFocus(true)
                      }}
                      className="underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                    >
                      + Consigne éditoriale
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSources((prev) => !prev)}
                  className="rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    borderColor: showSources ? 'var(--accent)' : 'var(--border-rule)',
                    backgroundColor: showSources ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: showSources ? 'var(--accent)' : 'var(--ink-primary)',
                  }}
                >
                  Sources ({topicDetail.sources.length})
                </button>

                <button
                  type="button"
                  onClick={() => setShowHistory((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    borderColor: showHistory ? 'var(--accent)' : 'var(--border-rule)',
                    backgroundColor: showHistory ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: showHistory ? 'var(--accent)' : 'var(--ink-primary)',
                  }}
                >
                  <HistoryIcon className="h-3.5 w-3.5" />
                  <span>Historique</span>
                </button>

                {isStreamingFocusTopic ? (
                  <button
                    type="button"
                    onClick={() => cancelActiveStream(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer"
                    style={{
                      borderColor: 'var(--accent)',
                      color: 'var(--accent)',
                      backgroundColor: 'var(--bg-surface)',
                    }}
                  >
                    <span>Arrêter</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRefreshBriefing}
                    disabled={loadingBriefing || topicDetail.sources.length === 0 || isAnyRefreshRunning}
                    title={
                      isAnyRefreshRunning
                        ? 'Actualisation en cours'
                        : topicDetail.sources.length === 0
                          ? 'Ajoutez au moins une source avant d’actualiser'
                          : 'Actualiser le briefing'
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:opacity-45 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    <RefreshIcon className="h-3.5 w-3.5" />
                    <span>Actualiser</span>
                  </button>
                )}

                {confirmingDeleteTopic ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleDeleteTopic}
                      disabled={isAnyRefreshRunning}
                      className="rounded-lg px-2.5 py-2 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      Confirmer
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteTopic(false)}
                      className="rounded-lg border px-2.5 py-2 text-xs cursor-pointer"
                      style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                    >
                      Annuler
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteTopic(true)}
                    disabled={isAnyRefreshRunning}
                    title="Supprimer ce sujet"
                    aria-label="Supprimer ce sujet"
                    className="inline-flex items-center rounded-lg border p-2 transition-colors hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                    style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </header>

            {showSources && (
              <SourcesPanel
                topicId={topicDetail.id}
                topicName={topicDetail.name}
                sources={topicDetail.sources}
                onSourcesChanged={handleSourcesChanged}
              />
            )}

            {showHistory && (
              <HistoryPanel
                topicId={topicDetail.id}
                refreshKey={historyRefreshKey}
                selectedBriefingId={activeBriefing?.id ?? null}
                onSelectBriefing={(edition) => {
                  if (latestBriefing && edition.id === latestBriefing.id) {
                    setArchivedBriefing(null)
                  } else {
                    setArchivedBriefing(edition)
                  }
                }}
              />
            )}

            <RefreshProgress
              isStreaming={isStreamingFocusTopic}
              statusEvent={statusEvent}
              sourceEvents={sourceEvents}
              noticeMessage={noticeMessage}
              errorEvent={errorEvent}
              batchProgress={batchProgress}
              batchLabel={batchLabel}
              onCancelBatch={handleCancelBatchRefresh}
              onDismissNotice={() => {
                setNoticeMessage(null)
                setErrorEvent(null)
              }}
            />

            {loadingBriefing ? (
              <div
                className="rounded-xl border px-6 py-12 text-center text-sm"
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
      </div>
    </div>
  )
}
