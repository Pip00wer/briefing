import { describe, expect, it } from 'vitest'
import {
  OVERVIEW_PAGE_KEY,
  buildThemePageKeys,
  buildThemePageStorageKey,
  getAdjacentPageKeys,
  loadSavedThemePageKey,
  resolveActivePageKey,
  resolveHorizontalSwipe,
  resolveSlideDirection,
  saveThemePageKey,
  shouldIgnoreKeyboardNav,
  type StorageLike,
} from '../themePagination'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}

describe('themePagination helpers', () => {
  it('builds page keys with overview only when there are at least 2 subtopics', () => {
    expect(buildThemePageKeys<number>([])).toEqual([])
    expect(buildThemePageKeys([10])).toEqual([10])
    expect(buildThemePageKeys([10, 20])).toEqual([OVERVIEW_PAGE_KEY, 10, 20])
    expect(buildThemePageKeys(['nat', 'inter', 'tech'])).toEqual([
      OVERVIEW_PAGE_KEY,
      'nat',
      'inter',
      'tech',
    ])
  })

  it('falls back to the first available page when the active subtopic disappears', () => {
    const pages = buildThemePageKeys([10, 20, 30])
    expect(resolveActivePageKey(pages, 20)).toBe(20)
    expect(resolveActivePageKey(pages, OVERVIEW_PAGE_KEY)).toBe(OVERVIEW_PAGE_KEY)
    expect(resolveActivePageKey(pages, 999)).toBe(OVERVIEW_PAGE_KEY)
    expect(resolveActivePageKey([], 10)).toBe(OVERVIEW_PAGE_KEY)
    expect(resolveActivePageKey([42], 99)).toBe(42)
  })

  it('computes adjacent page keys at start, middle, and end', () => {
    const pages = buildThemePageKeys([10, 20])
    expect(getAdjacentPageKeys(pages, OVERVIEW_PAGE_KEY)).toEqual({
      index: 0,
      total: 3,
      prev: null,
      next: 10,
    })
    expect(getAdjacentPageKeys(pages, 10)).toEqual({
      index: 1,
      total: 3,
      prev: OVERVIEW_PAGE_KEY,
      next: 20,
    })
    expect(getAdjacentPageKeys(pages, 20)).toEqual({
      index: 2,
      total: 3,
      prev: 10,
      next: null,
    })
  })

  it('resolves slide direction cleanly', () => {
    expect(resolveSlideDirection(0, 1)).toBe('next')
    expect(resolveSlideDirection(2, 0)).toBe('prev')
    expect(resolveSlideDirection(1, 1)).toBeNull()
    expect(resolveSlideDirection(-1, 1)).toBeNull()
  })

  it('detects only clear horizontal swipes (right-to-left => next)', () => {
    expect(resolveHorizontalSwipe(-80, 10)).toBe('next')
    expect(resolveHorizontalSwipe(80, -10)).toBe('prev')
    expect(resolveHorizontalSwipe(-30, 0)).toBeNull()
    expect(resolveHorizontalSwipe(-70, 60)).toBeNull()
    expect(resolveHorizontalSwipe(0, -120)).toBeNull()
  })

  it('ignores keyboard navigation when modifiers are active or focus is editable', () => {
    const noMods = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
    expect(shouldIgnoreKeyboardNav(null, noMods)).toBe(false)
    expect(shouldIgnoreKeyboardNav({ tagName: 'DIV' } as EventTarget, noMods)).toBe(false)
    expect(shouldIgnoreKeyboardNav({ tagName: 'BUTTON' } as EventTarget, noMods)).toBe(false)

    expect(shouldIgnoreKeyboardNav({ tagName: 'INPUT' } as EventTarget, noMods)).toBe(true)
    expect(shouldIgnoreKeyboardNav({ tagName: 'textarea' } as EventTarget, noMods)).toBe(true)
    expect(shouldIgnoreKeyboardNav({ tagName: 'SELECT' } as EventTarget, noMods)).toBe(true)
    expect(
      shouldIgnoreKeyboardNav({ tagName: 'DIV', isContentEditable: true } as EventTarget, noMods),
    ).toBe(true)

    expect(shouldIgnoreKeyboardNav(null, { ...noMods, metaKey: true })).toBe(true)
    expect(shouldIgnoreKeyboardNav(null, { ...noMods, ctrlKey: true })).toBe(true)
    expect(shouldIgnoreKeyboardNav(null, { ...noMods, altKey: true })).toBe(true)
    expect(shouldIgnoreKeyboardNav(null, { ...noMods, shiftKey: true })).toBe(true)
  })

  it('persists and restores page keys in session storage for numeric and string scopes', () => {
    const storage = createMemoryStorage()
    const numPages = buildThemePageKeys([11, 12, 13])
    const strPages = buildThemePageKeys(['nat', 'inter'])

    expect(loadSavedThemePageKey('private:1', numPages, storage)).toBe(OVERVIEW_PAGE_KEY)

    saveThemePageKey('private:1', 12, storage)
    expect(loadSavedThemePageKey('private:1', numPages, storage)).toBe(12)

    // Removed subtopic falls back to overview
    expect(loadSavedThemePageKey('private:1', buildThemePageKeys([11, 13]), storage)).toBe(
      OVERVIEW_PAGE_KEY,
    )

    saveThemePageKey('public:monde', 'inter', storage)
    expect(loadSavedThemePageKey('public:monde', strPages, storage)).toBe('inter')

    // Corrupted JSON falls back cleanly
    storage.setItem(buildThemePageStorageKey('public:broken'), '{bad-json')
    expect(loadSavedThemePageKey('public:broken', strPages, storage)).toBe(OVERVIEW_PAGE_KEY)
  })
})
