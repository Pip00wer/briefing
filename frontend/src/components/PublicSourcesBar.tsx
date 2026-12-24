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
      <span className="font-mono text-[10.5px] uppercase tracking-wider">Sources :</span>
      {sources.map((src) => (
        <SafeExternalLink
          key={src.id}
          url={src.url}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] transition-colors hover:text-[var(--accent)]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>{src.title || extractHostname(src.url)}</span>
          <ExternalLinkIcon className="h-2.5 w-2.5" />
        </SafeExternalLink>
      ))}
    </div>
  )
}
