import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createTheme,
  createTopic,
  deleteTheme,
  deleteTopic,
  getCurrentBriefing,
  getTopic,
  listThemes,
  listTopics,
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
import {
  ACTIVE_TOPIC_STORAGE_KEY,
  getAllOrderedTopics,
  getStandaloneTopics,
  loadSavedSelection,
  moveItemByDirection,
  resolveWorkspaceSelection,
  saveSelection,
  type WorkspaceSelection,
} from '../lib/workspaceSelection'
import type {
  BriefingCard,
  BriefingRead,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  ThemeRead,
  TopicDetailRead,
  TopicRead,
} from '../types/api'
import { BriefingView } from './BriefingView'
import { HistoryPanel } from './HistoryPanel'
import { FolderIcon, GlobeIcon, HistoryIcon, PlusIcon, RefreshIcon, TrashIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import { SourcesPanel } from './SourcesPanel'
import { WorkspaceSidebar } from './WorkspaceSidebar'

export { ACTIVE_TOPIC_STORAGE_KEY }

interface TopicWorkspaceProps {
  onOpenPublicSlug: (slug: string) => void
  initialTopicId?: number | null
  initialNotice?: string | null
  onConsumeInitialSelection?: () => void
  sidebarCollapsed?: boolean
  mobileSidebarOpen?: boolean
  onCloseMobileSidebar?: () => void
}

export function TopicWorkspace({
  onOpenPublicSlug,
  initialTopicId = null,
  initialNotice = null,
  onConsumeInitialSelection,
  sidebarCollapsed = false,
  mobileSidebarOpen = false,
  onCloseMobileSidebar,
}: TopicWorkspaceProps) {
  const [themes, setThemes] = useState<ThemeRead[]>([])
  const [topics, setTopics] = useState<TopicRead[]>([])
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null)
  const [topicDetail, setTopicDetail] = useState<TopicDetailRead | null>(null)
  const [latestBriefing, setLatestBriefing] = useState<BriefingRead | null>(null)
  const [archivedBriefing, setArchivedBriefing] = useState<BriefingRead | null>(null)

  const [loadingWorkspace, setLoadingWorkspace] = useState(true)
  const [loadingBriefing, setLoadingBriefing] = useState(false)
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
  const [confirmingDeleteTopic, setConfirmingDeleteTopic] = useState(false)
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false)
  const [updatingTopicMeta, setUpdatingTopicMeta] = useState(false)

  // Theme rename / delete / visibility state (overview panel in step 2)
  const [isRenamingTheme, setIsRenamingTheme] = useState(false)
  const [renameThemeValue, setRenameThemeValue] = useState('')
  const [confirmingDeleteTheme, setConfirmingDeleteTheme] = useState(false)
  const [updatingThemeMeta, setUpdatingThemeMeta] = useState(false)

  // Drawers (topic focus view)
  const [showSources, setShowSources] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0)

  // SSE streaming state
  const [isStreaming, setIsStreaming] = useState(false)
  const [isRefreshingAll, setIsRefreshingAll] = useState(false)
  const [batchProgress, setBatchProgress] = useState<BatchRefreshProgress | null>(null)
  const [statusEvent, setStatusEvent] = useState<SseStatusEvent | null>(null)
  const [sourceEvents, setSourceEvents] = useState<SseSourceDoneEvent[]>([])
  const [streamingCards, setStreamingCards] = useState<BriefingCard[]>([])
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null)
  const [errorEvent, setErrorEvent] = useState<SseErrorEvent | null>(null)

  const streamAbortRef = useRef<AbortController | null>(null)
  const initialTopicIdRef = useRef<number | null>(initialTopicId)
  const pendingNoticeRef = useRef<string | null>(initialNotice)
  const batchAbortRef = useRef<AbortController | null>(null)
  const isRefreshingAllRef = useRef(false)
  const selectionRef = useRef<WorkspaceSelection | null>(selection)
  const loadSeqRef = useRef(0)

  selectionRef.current = selection

  const selectedTopicId = selection?.kind === 'topic' ? selection.id : null
  const selectedThemeId = selection?.kind === 'theme' ? selection.id : null
  const selectedTheme =
    selectedThemeId !== null ? (themes.find((t) => t.id === selectedThemeId) ?? null) : null
  const standaloneTopics = getStandaloneTopics(topics)
  const allOrderedTopics = getAllOrderedTopics(themes, topics)

  const cancelActiveStream = useCallback(() => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort()
      streamAbortRef.current = null
    }
    setIsStreaming(false)
  }, [])

  const handleCancelRefreshAll = useCallback(() => {
    batchAbortRef.current?.abort()
  }, [])

  const refreshWorkspaceLists = useCallback(
    async (preferred?: WorkspaceSelection | null) => {
      const [themeItems, topicItems] = await Promise.all([listThemes(), listTopics()])
      setThemes(themeItems)
      setTopics(topicItems)
      setSelection((current) =>
        resolveWorkspaceSelection(themeItems, topicItems, {
          preferred,
          current,
          saved: loadSavedSelection(),
        }),
      )
      return { themes: themeItems, topics: topicItems }
    },
    [],
  )

  useEffect(() => {
    let active = true
    setLoadingWorkspace(true)
    const initialPreferred: WorkspaceSelection | null =
      initialTopicIdRef.current !== null
        ? { kind: 'topic', id: initialTopicIdRef.current }
        : null
    refreshWorkspaceLists(initialPreferred)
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
    const seq = ++loadSeqRef.current
    setLoadingBriefing(true)
    setGlobalError(null)
    try {
      const [detail, current] = await Promise.all([
        getTopic(topicId),
        getCurrentBriefing(topicId),
      ])
      if (loadSeqRef.current !== seq) return
      setTopicDetail(detail)
      setLatestBriefing(current)
      setArchivedBriefing(null)
    } catch (err) {
      if (loadSeqRef.current !== seq) return
      setGlobalError(err instanceof Error ? err.message : 'Erreur lors du chargement du sujet.')
    } finally {
      if (loadSeqRef.current === seq) {
        setLoadingBriefing(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!isRefreshingAllRef.current) {
      cancelActiveStream()
      setStatusEvent(null)
      setSourceEvents([])
      setStreamingCards([])
      if (
        pendingNoticeRef.current !== null &&
        selectedTopicId !== null &&
        selectedTopicId === initialTopicIdRef.current
      ) {
        setNoticeMessage(pendingNoticeRef.current)
        pendingNoticeRef.current = null
        initialTopicIdRef.current = null
        onConsumeInitialSelection?.()
      } else {
        setNoticeMessage(null)
      }
      setErrorEvent(null)
    }
    setIsRenamingTopic(false)
    setConfirmingDeleteTopic(false)
    setIsRenamingTheme(false)
    setConfirmingDeleteTheme(false)
    setCopiedPublicUrl(false)

    if (selectedTopicId === null) {
      setTopicDetail(null)
      setLatestBriefing(null)
      setArchivedBriefing(null)
      return
    }

    loadTopicData(selectedTopicId)
  }, [selectedTopicId, selectedThemeId, loadTopicData, cancelActiveStream, onConsumeInitialSelection])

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

  const handleMoveTheme = async (themeId: number, direction: 'up' | 'down') => {
    const idx = themes.findIndex((t) => t.id === themeId)
    const reordered = moveItemByDirection(themes, idx, direction)
    if (!reordered) return

    setIsReordering(true)
    setGlobalError(null)
    try {
      const updated = await reorderThemes({ theme_ids: reordered.map((t) => t.id) })
      setThemes(updated)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de réordonner les thèmes.')
    } finally {
      setIsReordering(false)
    }
  }

  const handleMoveTopic = async (
    themeId: number | null,
    topicId: number,
    direction: 'up' | 'down',
  ) => {
    const group =
      themeId === null
        ? standaloneTopics
        : (themes.find((t) => t.id === themeId)?.topics ?? [])
    const idx = group.findIndex((t) => t.id === topicId)
    const reordered = moveItemByDirection(group, idx, direction)
    if (!reordered) return

    setIsReordering(true)
    setGlobalError(null)
    try {
      await reorderTopics({ theme_id: themeId, topic_ids: reordered.map((t) => t.id) })
      await refreshWorkspaceLists(selectionRef.current)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de réordonner les sujets.')
    } finally {
      setIsReordering(false)
    }
  }

  const handleRenameThemeSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedTheme) return
    const trimmed = renameThemeValue.trim()
    if (!trimmed) return

    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      const updated = await updateTheme(selectedTheme.id, { name: trimmed })
      setThemes((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setIsRenamingTheme(false)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de renommer ce thème.')
    } finally {
      setUpdatingThemeMeta(false)
    }
  }

  const handleToggleThemePublic = async (applyToSubtopics = false) => {
    if (!selectedTheme) return
    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      const nextPublic = applyToSubtopics ? true : !selectedTheme.is_public
      await updateTheme(selectedTheme.id, {
        is_public: nextPublic,
        apply_visibility_to_subtopics: applyToSubtopics,
      })
      await refreshWorkspaceLists({ kind: 'theme', id: selectedTheme.id })
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Impossible de modifier la visibilité du thème.',
      )
    } finally {
      setUpdatingThemeMeta(false)
    }
  }

  const handleDeleteTheme = async (deleteSubtopics: boolean) => {
    if (!selectedTheme || isRefreshingAllRef.current) return
    setUpdatingThemeMeta(true)
    setGlobalError(null)
    try {
      await deleteTheme(selectedTheme.id, deleteSubtopics)
      setConfirmingDeleteTheme(false)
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

  const handleDeleteTopic = async () => {
    if (!topicDetail || isRefreshingAllRef.current) return
    setGlobalError(null)
    try {
      const deletingId = topicDetail.id
      const parentThemeId = topicDetail.theme_id
      cancelActiveStream()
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

  const handleRefreshBriefing = async () => {
    if (
      selectedTopicId === null ||
      isStreaming ||
      isRefreshingAllRef.current ||
      !topicDetail ||
      topicDetail.sources.length === 0
    ) {
      return
    }
    const targetTopicId = selectedTopicId

    const controller = new AbortController()
    streamAbortRef.current = controller

    setIsStreaming(true)
    setArchivedBriefing(null)
    setStatusEvent({
      stage: 'collecting',
      message: 'Connexion au flux d’actualisation…',
    })
    setSourceEvents([])
    setStreamingCards([])
    setNoticeMessage(null)
    setErrorEvent(null)

    let lastStatusMsg: string | null = null

    try {
      await streamBriefingRefresh(
        targetTopicId,
        {
          onStatus: (payload) => {
            setStatusEvent(payload)
            lastStatusMsg = payload.message
          },
          onSourceDone: (payload) => {
            setSourceEvents((prev) => [...prev, payload])
          },
          onCard: (payload) => {
            setStreamingCards((prev) => {
              const next = [...prev]
              next[payload.index] = payload.card
              return next.filter(Boolean)
            })
          },
          onDone: (payload) => {
            if (payload.briefing) {
              setLatestBriefing(payload.briefing)
            }
            if (payload.skipped) {
              setNoticeMessage(lastStatusMsg || 'Édition en cache conservée.')
            } else {
              setNoticeMessage('Nouvelle édition publiée.')
              setHistoryRefreshKey((prev) => prev + 1)
            }
          },
          onError: (payload) => {
            setErrorEvent(payload)
          },
        },
        controller.signal,
      )

      const updatedDetail = await getTopic(targetTopicId)
      setTopicDetail(updatedDetail)
    } catch (err) {
      if (controller.signal.aborted) {
        setNoticeMessage('Actualisation interrompue.')
      } else {
        setErrorEvent({
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Erreur réseau durant le streaming SSE.',
        })
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null
      }
      setIsStreaming(false)
    }
  }

  const handleRefreshAll = async () => {
    if (loadingWorkspace || isStreaming || isRefreshingAllRef.current) {
      return
    }
    const queue = getRefreshableTopics(allOrderedTopics)
    if (queue.length === 0) {
      return
    }

    const controller = new AbortController()
    batchAbortRef.current = controller
    isRefreshingAllRef.current = true

    setIsRefreshingAll(true)
    setArchivedBriefing(null)
    setStatusEvent(null)
    setSourceEvents([])
    setStreamingCards([])
    setNoticeMessage(null)
    setErrorEvent(null)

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
          setStreamingCards((prev) => {
            const next = [...prev]
            next[payload.index] = payload.card
            return next.filter(Boolean)
          })
        },
        onDone: (topicId, payload) => {
          if (selectionRef.current?.kind === 'topic' && selectionRef.current.id === topicId) {
            if (payload.briefing) {
              setLatestBriefing(payload.briefing)
            }
            if (!payload.skipped) {
              setHistoryRefreshKey((prev) => prev + 1)
            }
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
        setNoticeMessage(
          `Actualisation globale annulée (${result.processed}/${result.total} rubrique${result.total > 1 ? 's' : ''} traitée${result.processed > 1 ? 's' : ''}).`,
        )
      } else if (result.errorCount > 0) {
        setErrorEvent({
          code: 'batch_error',
          message: `${result.updatedCount} mise(s) à jour, ${result.skippedCount} inchangée(s), ${result.errorCount} erreur(s) : ${result.errors.join(' · ')}`,
        })
      } else {
        setNoticeMessage(
          `Tout est à jour : ${result.updatedCount} édition${result.updatedCount > 1 ? 's' : ''} publiée${result.updatedCount > 1 ? 's' : ''}, ${result.skippedCount} inchangée${result.skippedCount > 1 ? 's' : ''}.`,
        )
      }

      refreshWorkspaceLists(selectionRef.current).catch(() => {
        // Ignore background list refresh error
      })
    } finally {
      if (batchAbortRef.current === controller) {
        batchAbortRef.current = null
      }
      isRefreshingAllRef.current = false
      setIsRefreshingAll(false)
      setBatchProgress(null)
      setStatusEvent(null)
      setSourceEvents([])
      setStreamingCards([])
    }
  }

  const refreshableTopics = getRefreshableTopics(allOrderedTopics)
  const isAnyRefreshRunning = isStreaming || isRefreshingAll
  const isViewingBatchTopic =
    isRefreshingAll && batchProgress !== null && topicDetail?.id === batchProgress.currentTopicId
  const activeBriefing = archivedBriefing ?? latestBriefing
  const parentThemeOfTopic =
    topicDetail?.theme_id !== null && topicDetail?.theme_id !== undefined
      ? (themes.find((t) => t.id === topicDetail.theme_id) ?? null)
      : null
  const isEmptyWorkspace = themes.length === 0 && topics.length === 0

  return (
    <div className="flex items-start gap-6 lg:gap-8">
      <WorkspaceSidebar
        themes={themes}
        standaloneTopics={standaloneTopics}
        selection={selection}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => onCloseMobileSidebar?.()}
        onSelect={setSelection}
        onCreateThemeClick={openNewThemeForm}
        onCreateTopicClick={openNewTopicForm}
        onMoveTheme={handleMoveTheme}
        onMoveTopic={handleMoveTopic}
        canRefreshAll={!loadingWorkspace && refreshableTopics.length > 0}
        refreshableCount={refreshableTopics.length}
        isAnyRefreshRunning={isAnyRefreshRunning}
        isRefreshingAll={isRefreshingAll}
        batchProgress={batchProgress}
        onRefreshAll={handleRefreshAll}
        onCancelRefreshAll={handleCancelRefreshAll}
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

        {/* Batch refresh progress when viewing a theme (or any non-active topic) */}
        {!loadingWorkspace && selectedTheme && (isRefreshingAll || noticeMessage || errorEvent) && (
          <RefreshProgress
            isStreaming={false}
            statusEvent={statusEvent}
            sourceEvents={sourceEvents}
            noticeMessage={noticeMessage}
            errorEvent={errorEvent}
            batchProgress={batchProgress}
            onCancelBatch={handleCancelRefreshAll}
            onDismissNotice={() => {
              setNoticeMessage(null)
              setErrorEvent(null)
            }}
          />
        )}

        {/* Theme overview panel (upgraded to full composed ThemeView in step 3) */}
        {!loadingWorkspace && selectedTheme && (
          <div>
            <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                {isRenamingTheme ? (
                  <form
                    onSubmit={handleRenameThemeSubmit}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      required
                      autoFocus
                      maxLength={120}
                      value={renameThemeValue}
                      onChange={(e) => setRenameThemeValue(e.target.value)}
                      className="font-editorial rounded-lg border px-3 py-1.5 text-xl font-semibold outline-none"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                    <button
                      type="submit"
                      disabled={updatingThemeMeta}
                      className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      Enregistrer
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsRenamingTheme(false)}
                      className="rounded-lg border px-3 py-1.5 text-xs cursor-pointer"
                      style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                    >
                      Annuler
                    </button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-3">
                    <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
                      {selectedTheme.name}
                    </h1>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameThemeValue(selectedTheme.name)
                        setIsRenamingTheme(true)
                      }}
                      className="text-xs underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Renommer
                    </button>
                  </div>
                )}

                <div
                  className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <button
                    type="button"
                    disabled={updatingThemeMeta}
                    onClick={() => handleToggleThemePublic(false)}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 transition-colors cursor-pointer"
                    style={{
                      borderColor: selectedTheme.is_public
                        ? 'var(--accent)'
                        : 'var(--border-rule)',
                      backgroundColor: selectedTheme.is_public
                        ? 'var(--accent-soft)'
                        : 'transparent',
                      color: selectedTheme.is_public ? 'var(--accent)' : 'var(--ink-muted)',
                    }}
                  >
                    <GlobeIcon className="h-3 w-3" />
                    <span>
                      {selectedTheme.is_public ? 'Thème public (lecture seule)' : 'Thème privé'}
                    </span>
                  </button>
                  <span>
                    {selectedTheme.topic_count} sous-thème
                    {selectedTheme.topic_count > 1 ? 's' : ''}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openNewTopicForm(selectedTheme.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  <span>Sous-thème</span>
                </button>

                {confirmingDeleteTheme ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isRefreshingAll || updatingThemeMeta}
                      onClick={() => handleDeleteTheme(false)}
                      className="rounded-lg border px-2.5 py-2 text-xs font-medium disabled:opacity-45 cursor-pointer"
                      style={{
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      Détacher les sous-thèmes
                    </button>
                    {selectedTheme.topic_count > 0 && (
                      <button
                        type="button"
                        disabled={isRefreshingAll || updatingThemeMeta}
                        onClick={() => handleDeleteTheme(true)}
                        className="rounded-lg px-2.5 py-2 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        Tout supprimer
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteTheme(false)}
                      className="rounded-lg border px-2.5 py-2 text-xs cursor-pointer"
                      style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                    >
                      Annuler
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingDeleteTheme(true)}
                    disabled={isRefreshingAll}
                    title="Supprimer ce thème"
                    aria-label="Supprimer ce thème"
                    className="inline-flex items-center rounded-lg border p-2 transition-colors hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                    style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </header>

            {selectedTheme.is_public &&
              selectedTheme.topics.some((sub) => !sub.is_public) && (
                <div
                  className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <span>
                    Seuls les sous-thèmes marqués publics apparaîtront sur la page partagée du
                    thème.
                  </span>
                  <button
                    type="button"
                    disabled={updatingThemeMeta}
                    onClick={() => handleToggleThemePublic(true)}
                    className="font-semibold underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                  >
                    Rendre tous les sous-thèmes publics
                  </button>
                </div>
              )}

            {selectedTheme.topics.length === 0 ? (
              <section
                className="rounded-xl border px-6 py-12 text-center"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <p className="font-editorial text-xl font-medium">
                  Aucun sous-thème dans « {selectedTheme.name} »
                </p>
                <p
                  className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Segmentez ce thème en sous-thèmes dédiés (ex. Nationale, Internationale) pour
                  garder des synthèses nettes et complètes.
                </p>
                <button
                  type="button"
                  onClick={() => openNewTopicForm(selectedTheme.id)}
                  className="mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  <PlusIcon className="h-4 w-4" />
                  <span>Ajouter un sous-thème</span>
                </button>
              </section>
            ) : (
              <section
                className="rounded-xl border p-5"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <p
                  className="mb-3 text-xs font-semibold tracking-wider uppercase"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Sous-thèmes du cahier
                </p>
                <ul className="divide-y" style={{ borderColor: 'var(--border-rule)' }}>
                  {selectedTheme.topics.map((subtopic) => (
                    <li
                      key={subtopic.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"
                      style={{ borderColor: 'var(--border-rule)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setSelection({ kind: 'topic', id: subtopic.id })}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                      >
                        <span className="font-editorial text-lg font-semibold hover:text-[var(--accent)]">
                          {subtopic.name}
                        </span>
                        {subtopic.is_public && (
                          <GlobeIcon
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: 'var(--accent)' }}
                            aria-label="Sous-thème public"
                          />
                        )}
                      </button>

                      <div
                        className="flex items-center gap-3 text-xs"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span
                          className="rounded-full border px-2 py-0.5"
                          style={{
                            borderColor: 'var(--border-rule)',
                            backgroundColor: 'var(--bg-subtle)',
                          }}
                        >
                          1–{subtopic.max_cards} cartes
                        </span>
                        <span>
                          {subtopic.source_count} source{subtopic.source_count > 1 ? 's' : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelection({ kind: 'topic', id: subtopic.id })}
                          className="font-medium underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          Ouvrir
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {/* Subtopic / Standalone Topic Focus View */}
        {!loadingWorkspace && selectedTopicId !== null && topicDetail && (
          <div>
            {parentThemeOfTopic && (
              <div className="mb-3 flex items-center gap-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                <button
                  type="button"
                  onClick={() => setSelection({ kind: 'theme', id: parentThemeOfTopic.id })}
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

                  {topicDetail.is_public && (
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
                  )}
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

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={cancelActiveStream}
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
                    disabled={loadingBriefing || topicDetail.sources.length === 0 || isRefreshingAll}
                    title={
                      isRefreshingAll
                        ? 'Actualisation globale en cours'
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
                      disabled={isRefreshingAll}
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
                    disabled={isRefreshingAll}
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
              isStreaming={isStreaming}
              statusEvent={statusEvent}
              sourceEvents={sourceEvents}
              noticeMessage={noticeMessage}
              errorEvent={errorEvent}
              batchProgress={batchProgress}
              onCancelBatch={handleCancelRefreshAll}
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
                streamingCards={isStreaming || isViewingBatchTopic ? streamingCards : []}
                isStreaming={isStreaming || isViewingBatchTopic}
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
