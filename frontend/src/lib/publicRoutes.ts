export type PublicRoute =
  | { kind: 'theme'; slug: string }
  | { kind: 'topic'; slug: string }

function decodeSlugSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * Parse a read-only public URL pathname into a theme or topic route.
 * `/p/theme/{slug}` is matched before `/p/{slug}` so "theme" is never ambiguous.
 */
export function parsePublicRoute(pathname: string): PublicRoute | null {
  if (pathname === '/p/theme' || pathname === '/p/theme/') {
    return null
  }
  const themeMatch = pathname.match(/^\/p\/theme\/([^/]+)\/?$/)
  if (themeMatch) {
    return { kind: 'theme', slug: decodeSlugSegment(themeMatch[1]) }
  }
  const topicMatch = pathname.match(/^\/p\/([^/]+)\/?$/)
  if (topicMatch) {
    return { kind: 'topic', slug: decodeSlugSegment(topicMatch[1]) }
  }
  return null
}
