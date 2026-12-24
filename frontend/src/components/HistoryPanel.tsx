import { useEffect, useState } from 'react'
import { listBriefingHistory } from '../lib/api'
import { formatEditionDate } from '../lib/security'
import type { BriefingRead } from '../types/api'

interface HistoryPanelProps {
  topicId: number
  refreshKey: number
  selectedBriefingId: number | null
  embedded?: boolean
  onSelectBriefing: (briefing: BriefingRead) => void
}

const PAGE_SIZE = 5

export function HistoryPanel({
  topicId,
  refreshKey,
  selectedBriefingId,
  embedded = false,
  onSelectBriefing,
}: HistoryPanelProps) {
  const [items, setItems] = useState<BriefingRead[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setOffset(0)
  }, [topicId])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)

    listBriefingHistory(topicId, PAGE_SIZE, offset)
      .then((res) => {
        if (!active) return
        setItems(res.items)
        setTotal(res.total)
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Erreur lors du chargement de l’historique.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [topicId, offset, refreshKey])

  return (
    <section
      className={embedded ? '' : 'mb-6 rounded-xl border p-5'}
      style={
        embedded
          ? undefined
          : {
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
            }
      }
    >
      <div className="mb-3 flex items-baseline justify-between gap-2">
        {!embedded && <h2 className="font-display text-lg font-bold">Éditions précédentes</h2>}
        {total > 0 && (
          <span className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
            {total} édition{total > 1 ? 's' : ''} archivée{total > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {loading && (
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Chargement des éditions…
        </p>
      )}

      {error && (
        <p className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
          {error}
        </p>
      )}

      {!loading && !error && items.length === 0 && (
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Aucune édition archivée pour ce sujet.
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <ul className="divide-y" style={{ borderColor: 'var(--border-rule)' }}>
            {items.map((edition, idx) => {
              const isSelected = selectedBriefingId === edition.id
              const isLatest = offset === 0 && idx === 0
              return (
                <li
                  key={edition.id}
                  className="py-3 first:pt-1 last:pb-1"
                  style={{ borderColor: 'var(--border-rule)' }}
                >
                  <button
                    type="button"
                    onClick={() => onSelectBriefing(edition)}
                    className="w-full rounded-lg p-2 text-left transition-colors cursor-pointer"
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-subtle)' : 'transparent',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium" style={{ color: isSelected ? 'var(--accent)' : 'var(--ink-primary)' }}>
                        {formatEditionDate(edition.created_at)}
                        {isLatest ? ' · Actuelle' : ''}
                      </span>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {edition.reading_time_min} min · {edition.cards.length} carte{edition.cards.length > 1 ? 's' : ''}
                      </span>
                    </div>
                    <p
                      className="mt-1 line-clamp-2 text-xs leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {edition.overview}
                    </p>
                  </button>
                </li>
              )
            })}
          </ul>

          {total > PAGE_SIZE && (
            <div
              className="mt-3 flex items-center justify-between border-t pt-3 text-xs"
              style={{ borderColor: 'var(--border-rule)' }}
            >
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                className="rounded border px-2.5 py-1 disabled:opacity-40 cursor-pointer"
                style={{ borderColor: 'var(--border-rule)' }}
              >
                Plus récentes
              </button>
              <span style={{ color: 'var(--ink-muted)' }}>
                {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} sur {total}
              </span>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                className="rounded border px-2.5 py-1 disabled:opacity-40 cursor-pointer"
                style={{ borderColor: 'var(--border-rule)' }}
              >
                Plus anciennes
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
