import { formatEditionDate } from '../lib/security'
import type { BriefingCard, BriefingRead } from '../types/api'
import { BriefingCardItem } from './BriefingCardItem'

interface BriefingViewProps {
  topicName: string
  briefing: BriefingRead | null
  streamingCards?: BriefingCard[]
  isStreaming?: boolean
  isArchived?: boolean
  onReturnToLatest?: () => void
}

export function BriefingView({
  topicName,
  briefing,
  streamingCards = [],
  isStreaming = false,
  isArchived = false,
  onReturnToLatest,
}: BriefingViewProps) {
  const showStreamingCards = isStreaming && streamingCards.length > 0
  const cardsToRender = showStreamingCards ? streamingCards : (briefing?.cards ?? [])

  if (!briefing && !showStreamingCards) {
    return (
      <section
        className="rounded-xl border px-6 py-12 text-center"
        style={{
          borderColor: 'var(--border-rule)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <p className="font-editorial text-xl font-medium">Aucune édition publiée pour « {topicName} »</p>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
          Ajoutez une ou plusieurs sources publiques (flux RSS/Atom ou dépôt GitHub), puis lancez une
          actualisation pour composer votre première édition en 3 minutes.
        </p>
      </section>
    )
  }

  return (
    <section
      className="rounded-xl border px-5 py-6 sm:px-8 sm:py-8"
      style={{
        borderColor: 'var(--border-rule)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      {isArchived && briefing && (
        <div
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs"
          style={{
            borderColor: 'var(--border-rule)',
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
        <>
          <div
            className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-xs uppercase tracking-wider"
            style={{ borderColor: 'var(--border-rule)', color: 'var(--ink-muted)' }}
          >
            <span>Édition du {formatEditionDate(briefing.created_at)}</span>
            <span className="font-medium" style={{ color: 'var(--accent)' }}>
              Temps de lecture · {briefing.reading_time_min} min
            </span>
          </div>

          <p
            className="font-editorial mb-6 border-l-2 pl-4 text-lg leading-relaxed sm:text-xl"
            style={{
              borderColor: 'var(--accent)',
              color: 'var(--ink-primary)',
            }}
          >
            {briefing.overview}
          </p>
        </>
      )}

      {showStreamingCards && (
        <div
          className="mb-5 border-b pb-3 text-xs uppercase tracking-wider"
          style={{ borderColor: 'var(--border-rule)', color: 'var(--accent)' }}
        >
          Édition en cours de composition…
        </div>
      )}

      <div>
        {cardsToRender.map((card, idx) => (
          <BriefingCardItem key={`${card.title}-${idx}`} card={card} index={idx} />
        ))}
      </div>
    </section>
  )
}
