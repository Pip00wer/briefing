export const OVERVIEW_PAGE_KEY = 'overview' as const

export type ThemePageKey<K extends string | number = string | number> =
  | typeof OVERVIEW_PAGE_KEY
  | K

export type SlideDirection = 'next' | 'prev' | null

export type ThemePageEntry<K extends string | number = string | number> =
  | 'saved'
  | 'start'
  | 'end'
  | { page: ThemePageKey<K>; nonce?: number }

export const THEME_PAGE_STORAGE_PREFIX = 'briefing-theme-page:'

export interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export interface KeyboardModifiers {
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export interface AdjacentPages<K extends string | number> {
  index: number
  total: number
  prev: ThemePageKey<K> | null
  next: ThemePageKey<K> | null
}

export function buildThemePageKeys<K extends string | number>(
  sectionKeys: readonly K[],
): ThemePageKey<K>[] {
  if (sectionKeys.length === 0) return []
  if (sectionKeys.length === 1) return [sectionKeys[0]]
  return [OVERVIEW_PAGE_KEY, ...sectionKeys]
}

export function resolveActivePageKey<K extends string | number>(
  pages: readonly ThemePageKey<K>[],
  activeKey: ThemePageKey<K> | null | undefined,
): ThemePageKey<K> {
  if (pages.length === 0) return OVERVIEW_PAGE_KEY
  if (activeKey !== null && activeKey !== undefined && pages.includes(activeKey)) {
    return activeKey
  }
  return pages[0]
}

export function getAdjacentPageKeys<K extends string | number>(
  pages: readonly ThemePageKey<K>[],
  activeKey: ThemePageKey<K>,
): AdjacentPages<K> {
  const rawIndex = pages.indexOf(activeKey)
  const index = rawIndex === -1 ? 0 : rawIndex
  return {
    index,
    total: pages.length,
    prev: index > 0 ? pages[index - 1] : null,
    next: index >= 0 && index < pages.length - 1 ? pages[index + 1] : null,
  }
}

export function resolveSlideDirection(
  currentIndex: number,
  targetIndex: number,
): SlideDirection {
  if (currentIndex < 0 || targetIndex < 0 || currentIndex === targetIndex) {
    return null
  }
  return targetIndex > currentIndex ? 'next' : 'prev'
}

export function resolveHorizontalSwipe(
  dx: number,
  dy: number,
  minDistance = 48,
  axisRatio = 1.4,
): Exclude<SlideDirection, null> | null {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < minDistance) return null
  if (absX <= absY * axisRatio) return null
  return dx < 0 ? 'next' : 'prev'
}

export function shouldIgnoreKeyboardNav(
  target: EventTarget | null,
  modifiers: KeyboardModifiers,
): boolean {
  if (modifiers.metaKey || modifiers.ctrlKey || modifiers.altKey || modifiers.shiftKey) {
    return true
  }
  if (!target || typeof target !== 'object') {
    return false
  }
  const el = target as { tagName?: unknown; isContentEditable?: unknown }
  if (el.isContentEditable === true) {
    return true
  }
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true
    }
  }
  return false
}

export function buildThemePageStorageKey(scope: string): string {
  return `${THEME_PAGE_STORAGE_PREFIX}${scope}`
}

export function getThemeTabId(idPrefix: string, key: string | number): string {
  return `${idPrefix}-tab-${String(key)}`
}

export function getThemePanelId(idPrefix: string, key: string | number): string {
  return `${idPrefix}-panel-${String(key)}`
}

export function loadSavedThemePageKey<K extends string | number>(
  scope: string,
  pages: readonly ThemePageKey<K>[],
  storage?: StorageLike | null,
): ThemePageKey<K> {
  const fallback = pages.length > 0 ? pages[0] : OVERVIEW_PAGE_KEY
  const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null)
  if (!store || pages.length === 0) return fallback

  try {
    const raw = store.getItem(buildThemePageStorageKey(scope))
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'string' && typeof parsed !== 'number') {
      return fallback
    }
    return resolveActivePageKey(pages, parsed as ThemePageKey<K>)
  } catch {
    return fallback
  }
}

export function resolveEntryPageKey<K extends string | number>(
  scope: string,
  pages: readonly ThemePageKey<K>[],
  entry: ThemePageEntry<K> = 'saved',
  storage?: StorageLike | null,
): ThemePageKey<K> {
  if (pages.length === 0) return OVERVIEW_PAGE_KEY
  if (entry === 'start') return pages[0]
  if (entry === 'end') return pages[pages.length - 1]
  if (typeof entry === 'object' && entry !== null) {
    return resolveActivePageKey(pages, entry.page)
  }
  return loadSavedThemePageKey(scope, pages, storage)
}

export function saveThemePageKey<K extends string | number>(
  scope: string,
  key: ThemePageKey<K>,
  storage?: StorageLike | null,
): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null)
  if (!store) return

  try {
    store.setItem(buildThemePageStorageKey(scope), JSON.stringify(key))
  } catch {
    // Ignore storage quota or access errors
  }
}
