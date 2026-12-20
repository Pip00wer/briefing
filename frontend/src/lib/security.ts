/**
 * Strict client-side security & formatting helpers.
 * All external URLs from RSS feeds or LLM outputs must pass sanitizeHttpUrl
 * before being rendered as clickable links.
 */

export function sanitizeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.href
  } catch {
    return null
  }
}

export function extractHostname(rawUrl: string): string {
  const safe = sanitizeHttpUrl(rawUrl)
  if (!safe) {
    return 'Source'
  }
  try {
    return new URL(safe).hostname.replace(/^www\./, '')
  } catch {
    return 'Source'
  }
}

const EDITION_DATE_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

export function formatEditionDate(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return isoString
  }
  return EDITION_DATE_FORMATTER.format(date)
}

export function formatShortDate(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return isoString
  }
  return SHORT_DATE_FORMATTER.format(date)
}
