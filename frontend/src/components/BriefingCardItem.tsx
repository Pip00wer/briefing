import { useState } from 'react'
import { extractHostname } from '../lib/security'
import type { BriefingCard } from '../types/api'
import { CheckIcon, ExternalLinkIcon, LockIcon, MinusIcon, PlusIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface BriefingCardItemProps {
  card: BriefingCard
  index: number
  isRead?: boolean
  onToggleRead?: () => void
  expanded?: boolean
  onToggleExpand?: () => void
  fullWidth?: boolean
  alignSelfStart?: boolean
}

export function BriefingCardItem({
  card,
  index,
  isRead = false,
  onToggleRead,
  expanded: controlledExpanded,
  onToggleExpand,
  fullWidth = false,
  alignSelfStart = false,
}: BriefingCardItemProps) {
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(false)
  const expanded = controlledExpanded ?? uncontrolledExpanded
  const handleToggleExpand = onToggleExpand ?? (() => setUncontrolledExpanded((prev) => !prev))
  const issueNumber = String(index + 1).padStart(2, '0')
  const hasAnyPaywall = card.has_paywall || card.sources.some((s) => s.is_paywalled)

  return (
    <article
      className={`kiosque-card flex flex-col justify-between p-4 sm:p-5 ${
        fullWidth ? 'md:col-span-2' : ''
      } ${alignSelfStart ? 'md:self-start' : ''} ${isRead ? 'opacity-55' : ''}`}
      style={{
        borderColor: expanded ? 'var(--accent)' : undefined,
      }}
    >
      <div>
        <header className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span
                className="font-mono text-[11px] font-semibold tracking-wider select-none"
                style={{ color: 'var(--accent)' }}
              >
                {issueNumber}
              </span>

              {hasAnyPaywall && (
                <span
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                  title="Article protégé par un paywall — synthèse fondée uniquement sur les extraits publics."
                >
                  <LockIcon className="h-2.5 w-2.5" />
                  <span>Paywall</span>
                </span>
              )}
            </div>

            <h3 className="font-display text-base leading-snug font-bold sm:text-[17px]">
              {card.title}
            </h3>
          </div>

          {onToggleRead && (
            <button
              type="button"
              onClick={onToggleRead}
              aria-pressed={isRead}
              title={isRead ? 'Marquer comme non lu' : 'Marquer comme lu'}
              aria-label={isRead ? 'Marquer comme non lu' : 'Marquer comme lu'}
              className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border transition-all duration-150 hover:border-[var(--accent)] cursor-pointer"
              style={{
                borderColor: isRead ? 'var(--accent-acid)' : 'var(--border-strong)',
                backgroundColor: isRead ? 'var(--accent-acid)' : 'transparent',
                color: isRead ? 'var(--accent-acid-ink)' : 'transparent',
              }}
            >
              <CheckIcon className="h-3 w-3" />
            </button>
          )}
        </header>

        <ul
          className="mb-4 space-y-2 text-[13.5px] leading-relaxed"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {card.bullets.map((bullet, bulletIdx) => (
            <li
              key={bulletIdx}
              className="relative pl-3.5 before:absolute before:top-[0.62em] before:left-0 before:h-1 before:w-1 before:rounded-full before:bg-[var(--accent)]"
            >
              {bullet}
            </li>
          ))}
        </ul>

        {expanded && card.deep_dive && (
          <div
            className="kiosque-pop mb-4 rounded-lg border p-4 text-[13.5px] leading-relaxed whitespace-pre-line"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            {card.deep_dive}
          </div>
        )}
      </div>

      <footer
        className="flex flex-wrap items-center justify-between gap-2.5 border-t border-dashed pt-3"
        style={{ borderColor: 'var(--border-rule)' }}
      >
        <button
          type="button"
          onClick={handleToggleExpand}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] font-semibold transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
          style={{
            borderColor: expanded ? 'var(--accent)' : 'var(--border-strong)',
            backgroundColor: expanded ? 'var(--accent-soft)' : 'var(--bg-paper)',
            color: expanded ? 'var(--accent)' : 'var(--ink-primary)',
          }}
        >
          {expanded ? <MinusIcon className="h-3 w-3" /> : <PlusIcon className="h-3 w-3" />}
          <span>{expanded ? 'Réduire' : 'Approfondir'}</span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
          {card.sources.map((src, srcIdx) => (
            <span key={`${src.url}-${srcIdx}`} className="inline-flex items-center gap-1">
              <SafeExternalLink
                url={src.url}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors hover:text-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                {src.is_paywalled && (
                  <span title="Source sous paywall" aria-label="Source sous paywall">
                    🔒
                  </span>
                )}
                <span className="max-w-[140px] truncate">
                  {src.title || extractHostname(src.url)}
                </span>
                <ExternalLinkIcon className="h-2.5 w-2.5 shrink-0" />
              </SafeExternalLink>
              {src.type === 'github_release' && (
                <span
                  className="rounded px-1.5 py-0.5 text-[9.5px] uppercase tracking-wider"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  Release
                </span>
              )}
            </span>
          ))}
        </div>
      </footer>
    </article>
  )
}
