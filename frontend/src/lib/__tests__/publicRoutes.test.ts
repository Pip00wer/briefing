import { describe, expect, it } from 'vitest'
import { parsePublicRoute } from '../publicRoutes'

describe('parsePublicRoute', () => {
  it('parses public theme routes including trailing slash and URI-encoded slugs', () => {
    expect(parsePublicRoute('/p/theme/actualite-politique')).toEqual({
      kind: 'theme',
      slug: 'actualite-politique',
    })
    expect(parsePublicRoute('/p/theme/actualite-politique/')).toEqual({
      kind: 'theme',
      slug: 'actualite-politique',
    })
    expect(parsePublicRoute('/p/theme/tech%20%26%20ia')).toEqual({
      kind: 'theme',
      slug: 'tech & ia',
    })
  })

  it('parses public topic routes including trailing slash and URI-encoded slugs', () => {
    expect(parsePublicRoute('/p/veille-ia')).toEqual({
      kind: 'topic',
      slug: 'veille-ia',
    })
    expect(parsePublicRoute('/p/veille-ia/')).toEqual({
      kind: 'topic',
      slug: 'veille-ia',
    })
    expect(parsePublicRoute('/p/veille%2Fia')).toEqual({
      kind: 'topic',
      slug: 'veille/ia',
    })
  })

  it('returns null for non-public or malformed paths', () => {
    expect(parsePublicRoute('/')).toBeNull()
    expect(parsePublicRoute('/p/')).toBeNull()
    expect(parsePublicRoute('/p/theme')).toBeNull()
    expect(parsePublicRoute('/p/theme/')).toBeNull()
    expect(parsePublicRoute('/p/theme/foo/bar')).toBeNull()
    expect(parsePublicRoute('/topics/1')).toBeNull()
  })

  it('falls back cleanly when a slug contains invalid percent-encoding', () => {
    expect(parsePublicRoute('/p/theme/%E0%A4%A')).toEqual({
      kind: 'theme',
      slug: '%E0%A4%A',
    })
  })
})
