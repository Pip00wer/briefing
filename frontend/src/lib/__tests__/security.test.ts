import { describe, expect, it } from 'vitest'
import { extractHostname, sanitizeHttpUrl } from '../security'

describe('sanitizeHttpUrl', () => {
  it('accepts valid http and https URLs', () => {
    expect(sanitizeHttpUrl('https://example.com/article?id=1')).toBe(
      'https://example.com/article?id=1',
    )
    expect(sanitizeHttpUrl('  http://news.ycombinator.com/item?id=42  ')).toBe(
      'http://news.ycombinator.com/item?id=42',
    )
  })

  it('rejects dangerous or non-http schemes', () => {
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeHttpUrl('JAVASCRIPT:alert(document.cookie)')).toBeNull()
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(sanitizeHttpUrl('vbscript:msgbox(1)')).toBeNull()
    expect(sanitizeHttpUrl('file:///etc/passwd')).toBeNull()
    expect(sanitizeHttpUrl('/relative/path')).toBeNull()
    expect(sanitizeHttpUrl('')).toBeNull()
    expect(sanitizeHttpUrl(null)).toBeNull()
    expect(sanitizeHttpUrl(undefined)).toBeNull()
  })
})

describe('extractHostname', () => {
  it('returns clean hostname without www', () => {
    expect(extractHostname('https://www.lemonde.fr/tech/article')).toBe('lemonde.fr')
    expect(extractHostname('https://github.com/fastapi/fastapi')).toBe('github.com')
  })

  it('returns fallback for unsafe URLs', () => {
    expect(extractHostname('javascript:alert(1)')).toBe('Source')
  })
})
