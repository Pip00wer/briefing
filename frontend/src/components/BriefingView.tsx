import { useEffect, useState } from 'react'
import { getBriefingCardLayout } from '../lib/briefingCardLayout'
import { getReadCardIndices, toggleReadCard } from '../lib/readState'
import { formatEditionDate } from '../lib/security'
import type { BriefingCard, BriefingRead } from '../types/api'
import { BriefingCardItem } from './BriefingCardItem'

interface BriefingViewProps {
  topicName: string
  briefing: BriefingRead | null
  streamingCards?: BriefingCard[]
  isStreaming?: boolean
  isArchived?: boolean
  embedded?: boolean
  enableReadTracking?: boolean
  onReturnToLatest?: () => void
}

export function BriefingView({
  topicName,
  briefing,
  streamingCards = [],
  isStreaming = false,
  isArchived = false,
  enableReadTracking = true,
  onReturnToLatest,
}: BriefingViewProps) {
  const briefingId = briefing?.id ?? null
  const [readIndices, setReadIndices] = useState<Set<number>>(() =>
    briefingId !== null && enableReadTracking ? getReadCardIndices(briefingId) : new Set(),
  )
  const [expandedIndices, setExpandedIndices] = useState<Set<number>>(() => new Set())

  const showStreamingCards = isStreaming && streamingCards.length > 0
  const cardsToRender = showStreamingCards ? streamingCards : (briefing?.cards ?? [])

  useEffect(() => {
    if (briefingId !== null && enableReadTracking) {
      setReadIndices(getReadCardIndices(briefingId))
    } else {
      setReadIndices(new Set())
    }
  }, [briefingId, enableReadTracking])

  useEffect(() => {
    setExpandedIndices(new Set())
  }, [briefingId, showStreamingCards])

  const handleToggleRead = (cardIdx: number) => {
    if (briefingId === null || !enableReadTracking) return
    const next = toggleReadCard(briefingId, cardIdx)
    setReadIndices(new Set(next))
  }

  const handleToggleExpand = (cardIdx: number) => {
    setExpandedIndices((prev) => {
      const next = new Set(prev)
      if (next.has(cardIdx)) {
        next.delete(cardIdx)
      } else {
        next.add(cardIdx)
      }
      return next
    })
  }

  if (!briefing && !showStreamingCards) {
    return (
      <section
        className="rounded-xl border border-dashed px-6 py-12 text-center"
        style={{
          borderColor: 'var(--border-strong)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <p className="font-display text-lg font-bold sm:text-xl">
          Aucune édition publiée pour « {topicName} »
        </p>
        <p
          className="mx-auto mt-2 max-w-md text-sm leading-relaxed"
          style={{ color: 'var(--ink-muted)' }}
        >
          Ajoutez une ou plusieurs sources publiques (flux RSS/Atom ou dépôt GitHub), puis lancez
          une actualisation pour composer votre première édition.
        </p>
      </section>
    )
  }

  const isSingleCard = cardsToRender.length === 1
  const readCount =
    !showStreamingCards && enableReadTracking && briefingId !== null ? readIndices.size : 0

  return (
    <section className="space-y-4">
      {isArchived && briefing && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs"
          style={{
            borderColor: 'var(--accent-border)',
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          <span>
            Vous consultez une édition archivée du {formatEditionDate(briefing.created_at)}.
          </span>
          {onReturnToLatest && (
            <button
              type="button"
              onClick={onReturnToLatest}
              className="font-semibold underline underline-offset-4 cursor-pointer"
            >
              Revenir à l’édition actuelle
            </button>
          )}
        </div>
      )}

      {!showStreamingCards && briefing && (
        <div className="kiosque-hero p-5 sm:p-6">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] uppercase tracking-wider">
            <span style={{ color: 'var(--hero-muted)' }}>
              Édition du {formatEditionDate(briefing.created_at)}
            </span>
            <div className="flex items-center gap-2.5">
              {enableReadTracking && readCount > 0 && (
                <span style={{ color: 'var(--hero-ink-2)' }}>
                  {readCount}/{cardsToRender.length} lu{readCount > 1 ? 's' : ''}
                </span>
              )}
              <span
                className="rounded px-2 py-0.5 font-bold"
                style={{
                  backgroundColor: 'var(--accent-acid)',
                  color: 'var(--accent-acid-ink)',
                }}
              >
                {briefing.reading_time_min} min
              </span>
            </div>
          </div>

          <p
            className="text-[15.5px] leading-relaxed font-medium sm:text-[17px]"
            style={{ color: 'var(--hero-ink)' }}
          >
            {briefing.overview}
          </p>
        </div>
      )}

      {showStreamingCards && (
        <div
          className="flex items-center gap-2.5 rounded-lg border px-4 py-2.5 font-mono text-xs uppercase tracking-wider"
          style={{
            borderColor: 'var(--accent-acid)',
            backgroundColor: 'var(--hero-bg)',
            color: 'var(--hero-ink)',
          }}
        >
          <span className="kiosque-eq" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>Édition en cours de composition…</span>
        </div>
      )}

      <div
        className={`grid grid-cols-1 gap-3.5 ${isSingleCard ? '' : 'md:grid-cols-2'}`}
      >
        {cardsToRender.map((card, idx) => {
          const layout = getBriefingCardLayout(cardsToRender.length, idx, expandedIndices)
          return (
            <BriefingCardItem
              key={`${card.title}-${idx}`}
              card={card}
              index={idx}
              expanded={expandedIndices.has(idx)}
              onToggleExpand={() => handleToggleExpand(idx)}
              fullWidth={layout.isFullWidth}
              alignSelfStart={layout.alignSelfStart}
              isRead={
                !showStreamingCards && enableReadTracking && briefingId !== null
                  ? readIndices.has(idx)
                  : false
              }
              onToggleRead={
                !showStreamingCards && enableReadTracking && briefingId !== null
                  ? () => handleToggleRead(idx)
                  : undefined
              }
            />
          )
        })}
      </div>
    </section>
  )
}
