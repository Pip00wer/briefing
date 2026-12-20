import { extractHostname } from '../lib/security'
import type { SseErrorEvent, SseSourceDoneEvent, SseStatusEvent } from '../types/api'

interface RefreshProgressProps {
  isStreaming: boolean
  statusEvent: SseStatusEvent | null
  sourceEvents: SseSourceDoneEvent[]
  noticeMessage: string | null
  errorEvent: SseErrorEvent | null
  onDismissNotice: () => void
}

export function RefreshProgress({
  isStreaming,
  statusEvent,
  sourceEvents,
  noticeMessage,
  errorEvent,
  onDismissNotice,
}: RefreshProgressProps) {
  if (!isStreaming && !noticeMessage && !errorEvent) {
    return null
  }

  return (
    <section
      aria-live="polite"
      className="mb-6 rounded-xl border px-4 py-3.5 text-sm"
      style={{
        borderColor: errorEvent ? 'var(--accent)' : 'var(--border-rule)',
        backgroundColor: errorEvent ? 'var(--accent-soft)' : 'var(--bg-surface)',
      }}
    >
      {errorEvent && (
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

      {!errorEvent && isStreaming && statusEvent && (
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

          {sourceEvents.length > 0 && (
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
                    <span className="truncate font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      {extractHostname(src.url)}
                    </span>
                    <span
                      className="shrink-0"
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
          )}
        </div>
      )}

      {!errorEvent && !isStreaming && noticeMessage && (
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
      )}
    </section>
  )
}
