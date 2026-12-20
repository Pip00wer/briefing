import { useState } from 'react'
import { extractHostname } from '../lib/security'
import type { BriefingCard } from '../types/api'
import { ExternalLinkIcon, LockIcon, MinusIcon, PlusIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface BriefingCardItemProps {
  card: BriefingCard
  index: number
}

export function BriefingCardItem({ card, index }: BriefingCardItemProps) {
  const [expanded, setExpanded] = useState(false)
  const issueNumber = String(index + 1).padStart(2, '0')
  const hasAnyPaywall = card.has_paywall || card.sources.some((s) => s.is_paywalled)

  return (
    <article
      className="border-b py-7 first:pt-2 last:border-b-0"
      style={{ borderColor: 'var(--border-rule)' }}
    >
      <header className="mb-3 flex items-start justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <span
            className="font-editorial text-sm tracking-widest select-none"
            style={{ color: 'var(--accent)' }}
          >
            {issueNumber}
          </span>
          <h3 className="font-editorial text-xl leading-snug font-semibold sm:text-2xl">
            {card.title}
          </h3>
        </div>

        {hasAnyPaywall && (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-secondary)',
            }}
            title="Article protégé par un paywall — synthèse fondée uniquement sur les extraits publics."
          >
            <LockIcon className="h-3 w-3" />
            <span>🔒 Paywall</span>
          </span>
        )}
      </header>

      <ul className="mb-4 space-y-2 pl-7 text-[15px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
        {card.bullets.map((bullet, bulletIdx) => (
          <li key={bulletIdx} className="relative pl-3 before:absolute before:top-[0.65em] before:left-0 before:h-1 before:w-1 before:rounded-full before:bg-[var(--accent)]">
            {bullet}
          </li>
        ))}
      </ul>

      <div className="pl-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:opacity-85 cursor-pointer"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: expanded ? 'var(--accent-soft)' : 'var(--bg-surface)',
              color: expanded ? 'var(--accent)' : 'var(--ink-primary)',
            }}
          >
            {expanded ? <MinusIcon className="h-3.5 w-3.5" /> : <PlusIcon className="h-3.5 w-3.5" />}
            <span>{expanded ? 'Réduire' : 'Approfondir'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
            {card.sources.map((src, srcIdx) => (
              <span key={`${src.url}-${srcIdx}`} className="inline-flex items-center gap-1">
                {src.is_paywalled && (
                  <span title="Source sous paywall" aria-label="Source sous paywall">
                    🔒
                  </span>
                )}
                <SafeExternalLink
                  url={src.url}
                  className="inline-flex items-center gap-1 underline decoration-[var(--border-rule)] underline-offset-4 transition-colors hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                >
                  <span>{src.title || extractHostname(src.url)}</span>
                  <ExternalLinkIcon className="h-3 w-3 shrink-0" />
                </SafeExternalLink>
                {src.type === 'github_release' && (
                  <span
                    className="rounded px-1 py-0.2 text-[10px] uppercase tracking-wider"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    Release
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>

        {expanded && (
          <div
            className="mt-4 rounded-lg border p-4 text-sm leading-relaxed whitespace-pre-line"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            {card.deep_dive}
          </div>
        )}
      </div>
    </article>
  )
}
