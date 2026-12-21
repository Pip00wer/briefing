import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createTopic,
  deleteTopic,
  getCurrentBriefing,
  getTopic,
  listTopics,
  updateTopic,
} from '../lib/api'
import {
  getRefreshableTopics,
  runSequentialTopicRefresh,
  type BatchRefreshProgress,
} from '../lib/batchRefresh'
import { streamBriefingRefresh } from '../lib/sse'
import type {
  BriefingCard,
  BriefingRead,
  SseErrorEvent,
  SseSourceDoneEvent,
  SseStatusEvent,
  TopicDetailRead,
  TopicRead,
} from '../types/api'
import { BriefingView } from './BriefingView'
import { HistoryPanel } from './HistoryPanel'
import { GlobeIcon, HistoryIcon, PlusIcon, RefreshIcon, TrashIcon } from './Icons'
import { RefreshProgress } from './RefreshProgress'
import { SourcesPanel } from './SourcesPanel'

export const ACTIVE_TOPIC_STORAGE_KEY = 'briefing-active-topic-id'

function getSavedTopicId(): number | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_TOPIC_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

interface TopicWorkspaceProps {
  onOpenPublicSlug: (slug: string) => void
  initialTopicId?: number | null
  initialNotice?: string | null
  onConsumeInitialSelection?: () => void
}

export function TopicWorkspace({
  onOpenPublicSlug,
  initialTopicId = null,
  initialNotice = null,
  onConsumeInitialSelection,
}: TopicWorkspaceProps) {
  const [topics, setTopics] = useState<TopicRead[]>([])
  const [selectedTopicId, setSelectedTopicId] = useState<number | null>(null)
  const [topicDetail, setTopicDetail] = useState<TopicDetailRead | null>(null)
  const [latestBriefing, setLatestBriefing] = useState<BriefingRead | null>(null)
  const [archivedBriefing, setArchivedBriefing] = useState<BriefingRead | null>(null)

  const [loadingTopics, setLoadingTopics] = useState(true)
  const [loadingBriefing, setLoadingBriefing] = useState(false)
  const [globalError, setGlobalError] = useState<string | null>(null)

  // New topic form
  const [showNewTopicForm, setShowNewTopicForm] = useState(false)
  const [newTopicName, setNewTopicName] = useState('')
  const [newTopicPublic, setNewTopicPublic] = useState(false)
  const [creatingTopic, setCreatingTopic] = useState(false)

  // Rename / Delete state
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false)

  // Drawers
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
  const selectedTopicIdRef = useRef<number | null>(selectedTopicId)
  const loadSeqRef = useRef(0)

  selectedTopicIdRef.current = selectedTopicId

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

  const refreshTopicsList = useCallback(async (preferredId?: number) => {
    const items = await listTopics()
    setTopics(items)
    setSelectedTopicId((current) => {
      if (preferredId && items.some((t) => t.id === preferredId)) {
        return preferredId
      }
      if (current && items.some((t) => t.id === current)) {
        return current
      }
      const savedId = getSavedTopicId()
      if (savedId && items.some((t) => t.id === savedId)) {
        return savedId
      }
      return items[0]?.id ?? null
    })
    return items
  }, [])

  useEffect(() => {
    let active = true
    setLoadingTopics(true)
    refreshTopicsList(initialTopicIdRef.current ?? undefined)
      .catch((err) => {
        if (!active) return
        setGlobalError(err instanceof Error ? err.message : 'Impossible de charger les sujets.')
      })
      .finally(() => {
        if (active) setLoadingTopics(false)
      })
    return () => {
      active = false
    }
  }, [refreshTopicsList])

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
    setIsRenaming(false)
    setConfirmingDelete(false)
    setCopiedPublicUrl(false)

    if (selectedTopicId === null) {
      setTopicDetail(null)
      setLatestBriefing(null)
      setArchivedBriefing(null)
      return
    }

    loadTopicData(selectedTopicId)
  }, [selectedTopicId, loadTopicData, cancelActiveStream, onConsumeInitialSelection])

  useEffect(() => {
    if (loadingTopics) return
    try {
      if (selectedTopicId !== null) {
        window.localStorage.setItem(ACTIVE_TOPIC_STORAGE_KEY, String(selectedTopicId))
      } else {
        window.localStorage.removeItem(ACTIVE_TOPIC_STORAGE_KEY)
      }
    } catch {
      // Ignore storage access errors
    }
  }, [loadingTopics, selectedTopicId])

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort()
      batchAbortRef.current?.abort()
    }
  }, [])

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newTopicName.trim()
    if (!trimmed) return

    setCreatingTopic(true)
    setGlobalError(null)
    try {
      const created = await createTopic({ name: trimmed, is_public: newTopicPublic })
      setNewTopicName('')
      setNewTopicPublic(false)
      setShowNewTopicForm(false)
      await refreshTopicsList(created.id)
      setShowSources(true)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de créer ce sujet.')
    } finally {
      setCreatingTopic(false)
    }
  }

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!topicDetail) return
    const trimmed = renameValue.trim()
    if (!trimmed) return

    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { name: trimmed })
      setTopics((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setTopicDetail((prev) => (prev ? { ...prev, name: updated.name, slug: updated.slug } : prev))
      setIsRenaming(false)
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de renommer ce sujet.')
    }
  }

  const handleTogglePublic = async () => {
    if (!topicDetail) return
    setGlobalError(null)
    try {
      const updated = await updateTopic(topicDetail.id, { is_public: !topicDetail.is_public })
      setTopics((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setTopicDetail((prev) => (prev ? { ...prev, is_public: updated.is_public } : prev))
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Impossible de modifier la visibilité.')
    }
  }

  const handleDeleteTopic = async () => {
    if (!topicDetail || isRefreshingAllRef.current) return
    setGlobalError(null)
    try {
      const deletingId = topicDetail.id
      cancelActiveStream()
      await deleteTopic(deletingId)
      setConfirmingDelete(false)
      await refreshTopicsList()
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
      refreshTopicsList(selectedTopicId),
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
    if (loadingTopics || isStreaming || isRefreshingAllRef.current) {
      return
    }
    const queue = getRefreshableTopics(topics)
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
          if (selectedTopicIdRef.current === topicId) {
            if (payload.briefing) {
              setLatestBriefing(payload.briefing)
            }
            if (!payload.skipped) {
              setHistoryRefreshKey((prev) => prev + 1)
            }
          }
        },
        onTopicFinish: async (topic) => {
          if (selectedTopicIdRef.current === topic.id) {
            try {
              const updatedDetail = await getTopic(topic.id)
              if (selectedTopicIdRef.current === topic.id) {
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

      refreshTopicsList().catch(() => {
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

  const refreshableTopics = getRefreshableTopics(topics)
  const isAnyRefreshRunning = isStreaming || isRefreshingAll
  const isViewingBatchTopic =
    isRefreshingAll && batchProgress !== null && topicDetail?.id === batchProgress.currentTopicId
  const activeBriefing = archivedBriefing ?? latestBriefing

  return (
    <div>
      {/* Topic selector bar (zero unread counters) */}
      <nav
        aria-label="Rubriques de veille"
        className="mb-6 flex flex-wrap items-center gap-2 border-b pb-4"
        style={{ borderColor: 'var(--border-rule)' }}
      >
        {topics.map((topic) => {
          const isActive = topic.id === selectedTopicId
          return (
            <button
              key={topic.id}
              type="button"
              onClick={() => setSelectedTopicId(topic.id)}
              className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition-colors cursor-pointer"
              style={{
                borderColor: isActive ? 'var(--accent)' : 'var(--border-rule)',
                backgroundColor: isActive ? 'var(--accent)' : 'var(--bg-surface)',
                color: isActive ? '#ffffff' : 'var(--ink-primary)',
              }}
            >
              <span className="font-medium">{topic.name}</span>
              {topic.is_public && (
                <GlobeIcon
                  className="h-3.5 w-3.5 opacity-80"
                  aria-label="Sujet public"
                />
              )}
            </button>
          )
        })}

        <button
          type="button"
          onClick={() => setShowNewTopicForm((prev) => !prev)}
          className="inline-flex items-center gap-1 rounded-full border border-dashed px-3 py-1.5 text-sm transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
          style={{
            borderColor: 'var(--border-rule)',
            color: 'var(--ink-muted)',
          }}
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>Nouveau sujet</span>
        </button>

        <div className="flex items-center gap-2 sm:ml-auto">
          {isRefreshingAll && batchProgress && (
            <button
              type="button"
              onClick={handleCancelRefreshAll}
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <span>
                Annuler ({batchProgress.current}/{batchProgress.total})
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loadingTopics || refreshableTopics.length === 0 || isAnyRefreshRunning}
            title={
              refreshableTopics.length === 0
                ? 'Ajoutez au moins une source à une rubrique avant de tout actualiser'
                : isAnyRefreshRunning
                  ? 'Une actualisation est déjà en cours'
                  : `Actualiser séquentiellement ${refreshableTopics.length} rubrique(s)`
            }
            className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:opacity-45 cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-primary)',
            }}
          >
            <RefreshIcon className="h-3.5 w-3.5" />
            <span>Tout actualiser</span>
          </button>
        </div>
      </nav>

      {/* New topic inline form */}
      {showNewTopicForm && (
        <form
          onSubmit={handleCreateTopic}
          className="mb-6 flex flex-wrap items-end gap-3 rounded-xl border p-4"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <div className="min-w-[220px] flex-1">
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Nom du sujet
            </label>
            <input
              type="text"
              required
              autoFocus
              maxLength={120}
              value={newTopicName}
              onChange={(e) => setNewTopicName(e.target.value)}
              placeholder="Ex. IA & Modèles ouverts, Écosystème Python…"
              className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
              style={{
                borderColor: 'var(--border-rule)',
                backgroundColor: 'var(--bg-paper)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>

          <label className="flex items-center gap-2 pb-2 text-xs cursor-pointer" style={{ color: 'var(--ink-secondary)' }}>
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

      {loadingTopics && (
        <div className="py-12 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
          Chargement de vos rubriques…
        </div>
      )}

      {!loadingTopics && topics.length === 0 && (
        <div
          className="rounded-xl border px-6 py-14 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <p className="font-editorial text-2xl font-semibold">Bienvenue dans votre journal</p>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Créez votre premier sujet de veille pour regrouper vos flux RSS et dépôts GitHub en une
            édition calme, lisible en 3 minutes.
          </p>
          <button
            type="button"
            onClick={() => setShowNewTopicForm(true)}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white cursor-pointer"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <PlusIcon className="h-4 w-4" />
            <span>Créer un premier sujet</span>
          </button>
        </div>
      )}

      {!loadingTopics && topicDetail && (
        <div>
          {/* Active Topic Header & Action Toolbar */}
          <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              {isRenaming ? (
                <form onSubmit={handleRenameSubmit} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    required
                    autoFocus
                    maxLength={120}
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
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
                    onClick={() => setIsRenaming(false)}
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
                      setRenameValue(topicDetail.name)
                      setIsRenaming(true)
                    }}
                    className="text-xs underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Renommer
                  </button>
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                <button
                  type="button"
                  onClick={handleTogglePublic}
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 transition-colors cursor-pointer"
                  style={{
                    borderColor: topicDetail.is_public ? 'var(--accent)' : 'var(--border-rule)',
                    backgroundColor: topicDetail.is_public ? 'var(--accent-soft)' : 'transparent',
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

              {confirmingDelete ? (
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
                    onClick={() => setConfirmingDelete(false)}
                    className="rounded-lg border px-2.5 py-2 text-xs cursor-pointer"
                    style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
                  >
                    Annuler
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(true)}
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
  )
}
