import type { CSSProperties, ReactNode } from 'react'
import { extractHostname, sanitizeHttpUrl } from '../lib/security'

interface SafeExternalLinkProps {
  url: string
  label?: string
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

/**
 * Renders an external link strictly if and only if its protocol is http:// or https://.
 * Unsafe URLs are rendered as inert text to prevent XSS (javascript:, data:, etc.).
 */
export function SafeExternalLink({
  url,
  label,
  className = '',
  style,
  children,
}: SafeExternalLinkProps) {
  const safeUrl = sanitizeHttpUrl(url)
  const display = children ?? label ?? extractHostname(url)

  if (!safeUrl) {
    return (
      <span
        className={`cursor-not-allowed opacity-70 ${className}`}
        style={style}
        title="Lien invalide masqué"
      >
        {display}
      </span>
    )
  }

  return (
    <a
      href={safeUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      style={style}
    >
      {display}
    </a>
  )
}
