import { extractHostname } from '../lib/security'
import type { PublicSourceRead } from '../types/api'
import { ExternalLinkIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface PublicSourcesBarProps {
  sources: readonly PublicSourceRead[]
  className?: string
  style?: React.CSSProperties
}

export function PublicSourcesBar({ sources, className, style }: PublicSourcesBarProps) {
  if (sources.length === 0) return null

  return (
    <div className={className} style={style}>
      <span>Sources publiques :</span>
      {sources.map((src) => (
        <SafeExternalLink
          key={src.id}
          url={src.url}
          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 transition-colors hover:text-[var(--accent)]"
        >
          <span>{src.title || extractHostname(src.url)}</span>
          <ExternalLinkIcon className="h-3 w-3" />
        </SafeExternalLink>
      ))}
    </div>
  )
}
