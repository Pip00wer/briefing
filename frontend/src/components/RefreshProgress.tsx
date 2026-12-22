import type { BatchRefreshProgress } from '../lib/batchRefresh'
import { extractHostname } from '../lib/security'
import type { SseErrorEvent, SseSourceDoneEvent, SseStatusEvent } from '../types/api'

interface RefreshProgressProps {
  isStreaming: boolean
  statusEvent: SseStatusEvent | null
  sourceEvents: SseSourceDoneEvent[]
  noticeMessage: string | null
  errorEvent: SseErrorEvent | null
  onDismissNotice: () => void
  batchProgress?: BatchRefreshProgress | null
  batchLabel?: string
  onCancelBatch?: () => void
}

function SourceEventsList({ sourceEvents }: { sourceEvents: SseSourceDoneEvent[] }) {
  if (sourceEvents.length === 0) {
    return null
  }

  return (
    <ul className="mt-2.5 space-y-1 border-t pt-2.5 text-xs" style={{ borderColor: 'var(--border-rule)' }}>
      {sourceEvents.map((src) => {
        const statusLabel =
          src.status === 'ok'
            ? `${src.items_count} élément${src.items_count > 1 ? 's' : ''}`
            : src.status === 'not_modified'
              ? 'Inchangée (304)'
              : src.error || 'Erreur de collecte'
        return (
          <li key={src.source_id} className="flex items-center justify-between gap-3">
            <span className="shrink-0 font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              {extractHostname(src.url)}
            </span>
            <span
              title={statusLabel}
              className="min-w-0 truncate text-right"
              style={{
                color: src.status === 'error' ? 'var(--accent)' : 'var(--ink-muted)',
              }}
            >
              {statusLabel}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function RefreshProgress({
  isStreaming,
  statusEvent,
  sourceEvents,
  noticeMessage,
  errorEvent,
  onDismissNotice,
  batchProgress = null,
  batchLabel = 'Tout actualiser',
  onCancelBatch,
}: RefreshProgressProps) {
  const isBatchActive = batchProgress !== null
  const failedSourceEvents = sourceEvents.filter((src) => src.status === 'error')

  if (!isStreaming && !isBatchActive && !noticeMessage && !errorEvent) {
    return null
  }

  return (
    <section
      aria-live="polite"
      className="mb-6 rounded-xl border px-4 py-3.5 text-sm"
      style={{
        borderColor: errorEvent && !isBatchActive ? 'var(--accent)' : 'var(--border-rule)',
        backgroundColor: errorEvent && !isBatchActive ? 'var(--accent-soft)' : 'var(--bg-surface)',
      }}
    >
      {isBatchActive && batchProgress && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span
                className="inline-block h-2 w-2 animate-pulse rounded-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
              <span className="font-medium">
                {batchLabel} · {batchProgress.currentTopicName}
              </span>
              <span className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
                {batchProgress.current}/{batchProgress.total}
              </span>
            </div>

            {onCancelBatch && (
              <button
                type="button"
                onClick={onCancelBatch}
                className="text-xs font-medium underline underline-offset-4 cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                Annuler la file
              </button>
            )}
          </div>

          {statusEvent && (
            <p className="mt-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
              {statusEvent.message}
              {typeof statusEvent.total_sources === 'number' && statusEvent.stage === 'collecting' && (
                <span>
                  {' '}
                  ({sourceEvents.length}/{statusEvent.total_sources})
                </span>
              )}
            </p>
          )}

          <SourceEventsList sourceEvents={sourceEvents} />
        </div>
      )}

      {!isBatchActive && errorEvent && (
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium" style={{ color: 'var(--accent)' }}>
              Actualisation interrompue ({errorEvent.code})
            </p>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-secondary)' }}>
              {errorEvent.message}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismissNotice}
            className="text-xs underline underline-offset-4 cursor-pointer"
            style={{ color: 'var(--ink-muted)' }}
          >
            Fermer
          </button>
        </div>
      )}

      {!isBatchActive && !errorEvent && isStreaming && statusEvent && (
        <div>
          <div className="flex items-center gap-2.5">
            <span
              className="inline-block h-2 w-2 animate-pulse rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
            />
            <span className="font-medium">{statusEvent.message}</span>
            {typeof statusEvent.total_sources === 'number' && statusEvent.stage === 'collecting' && (
              <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                ({sourceEvents.length}/{statusEvent.total_sources})
              </span>
            )}
          </div>

          <SourceEventsList sourceEvents={sourceEvents} />
        </div>
      )}

      {!isBatchActive && !errorEvent && !isStreaming && noticeMessage && (
        <div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs sm:text-sm" style={{ color: 'var(--ink-secondary)' }}>
              {noticeMessage}
            </p>
            <button
              type="button"
              onClick={onDismissNotice}
              className="shrink-0 text-xs underline underline-offset-4 cursor-pointer"
              style={{ color: 'var(--ink-muted)' }}
            >
              Masquer
            </button>
          </div>

          {failedSourceEvents.length > 0 && (
            <SourceEventsList sourceEvents={failedSourceEvents} />
          )}
        </div>
      )}
    </section>
  )
}
