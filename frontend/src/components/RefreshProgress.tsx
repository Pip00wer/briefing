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
  variant?: 'card' | 'strip'
}

function SourceEventsList({
  sourceEvents,
  compact = false,
}: {
  sourceEvents: SseSourceDoneEvent[]
  compact?: boolean
}) {
  if (sourceEvents.length === 0) {
    return null
  }

  if (compact) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
        {sourceEvents.map((src) => {
          const statusLabel =
            src.status === 'ok'
              ? `${src.items_count}`
              : src.status === 'not_modified'
                ? '304'
                : 'erreur'
          return (
            <span
              key={src.source_id}
              title={src.error || undefined}
              className="inline-flex items-center gap-1.5"
              style={{
                color: src.status === 'error' ? 'var(--danger)' : 'var(--ink-muted)',
              }}
            >
              <strong style={{ color: 'var(--ink-secondary)' }}>
                {extractHostname(src.url)}
              </strong>
              <span>{statusLabel}</span>
            </span>
          )
        })}
      </div>
    )
  }

  return (
    <ul
      className="mt-2.5 space-y-1 border-t pt-2.5 text-xs"
      style={{ borderColor: 'var(--border-rule)' }}
    >
      {sourceEvents.map((src) => {
        const statusLabel =
          src.status === 'ok'
            ? `${src.items_count} élément${src.items_count > 1 ? 's' : ''}`
            : src.status === 'not_modified'
              ? 'Inchangée (304)'
              : src.error || 'Erreur de collecte'
        return (
          <li key={src.source_id} className="flex items-center justify-between gap-3">
            <span
              className="shrink-0 font-mono text-[11px]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {extractHostname(src.url)}
            </span>
            <span
              title={statusLabel}
              className="min-w-0 truncate text-right"
              style={{
                color: src.status === 'error' ? 'var(--danger)' : 'var(--ink-muted)',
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
  variant = 'card',
}: RefreshProgressProps) {
  const isBatchActive = batchProgress !== null
  const failedSourceEvents = sourceEvents.filter((src) => src.status === 'error')

  if (!isStreaming && !isBatchActive && !noticeMessage && !errorEvent) {
    return null
  }

  if (variant === 'strip') {
    return (
      <div
        aria-live="polite"
        className="kiosque-pop border-b"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-rule)',
        }}
      >
        <div className="mx-auto max-w-6xl px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span className="kiosque-eq" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="truncate font-medium">
                {isBatchActive && batchProgress
                  ? `${batchLabel} · ${batchProgress.currentTopicName} (${batchProgress.current}/${batchProgress.total})`
                  : statusEvent?.message || 'Actualisation en cours…'}
              </span>
            </div>
            {statusEvent && isBatchActive && (
              <span className="font-mono text-[11px]" style={{ color: 'var(--accent)' }}>
                {statusEvent.message}
              </span>
            )}
          </div>
          <SourceEventsList sourceEvents={sourceEvents} compact />
        </div>
      </div>
    )
  }

  return (
    <section
      aria-live="polite"
      className="mb-5 rounded-xl border px-4 py-3 text-sm"
      style={{
        borderColor: errorEvent && !isBatchActive ? 'var(--danger)' : 'var(--border-strong)',
        backgroundColor: errorEvent && !isBatchActive ? 'var(--danger-soft)' : 'var(--bg-surface)',
      }}
    >
      {isBatchActive && batchProgress && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="kiosque-eq" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="font-medium">
                {batchLabel} · {batchProgress.currentTopicName}
              </span>
              <span className="font-mono text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                {batchProgress.current}/{batchProgress.total}
              </span>
            </div>

            {onCancelBatch && (
              <button
                type="button"
                onClick={onCancelBatch}
                className="text-xs font-semibold underline underline-offset-4 cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                Arrêter
              </button>
            )}
          </div>

          {statusEvent && (
            <p className="mt-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
              {statusEvent.message}
              {typeof statusEvent.total_sources === 'number' &&
                statusEvent.stage === 'collecting' && (
                  <span>
                    {' '}
                    ({sourceEvents.length}/{statusEvent.total_sources})
                  </span>
                )}
            </p>
          )}

          <SourceEventsList sourceEvents={sourceEvents} compact />
        </div>
      )}

      {!isBatchActive && errorEvent && (
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold" style={{ color: 'var(--danger)' }}>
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
            <span className="kiosque-eq" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="font-medium">{statusEvent.message}</span>
            {typeof statusEvent.total_sources === 'number' &&
              statusEvent.stage === 'collecting' && (
                <span className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                  ({sourceEvents.length}/{statusEvent.total_sources})
                </span>
              )}
          </div>

          <SourceEventsList sourceEvents={sourceEvents} compact />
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
            <SourceEventsList sourceEvents={failedSourceEvents} compact />
          )}
        </div>
      )}
    </section>
  )
}
