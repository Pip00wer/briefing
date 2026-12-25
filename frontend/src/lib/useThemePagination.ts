import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  OVERVIEW_PAGE_KEY,
  buildThemePageKeys,
  getAdjacentPageKeys,
  resolveActivePageKey,
  resolveEntryPageKey,
  resolveHorizontalSwipe,
  resolveSlideDirection,
  saveThemePageKey,
  shouldIgnoreKeyboardNav,
  type SlideDirection,
  type ThemePageEntry,
  type ThemePageKey,
} from './themePagination'

interface UseThemePaginationOptions<K extends string | number> {
  sectionKeys: readonly K[]
  storageScope: string
  entry?: ThemePageEntry<K>
  initialSlideDirection?: SlideDirection
  disabled?: boolean
  onNavigatePrevBoundary?: () => void
  onNavigateNextBoundary?: () => void
}

interface GoToPageOptions {
  scrollToTop?: boolean
}

const INTERACTIVE_SWIPE_BLOCKLIST = 'button, a, input, textarea, select, [data-no-swipe]'

function isExplicitPageEntry<K extends string | number>(
  entry: ThemePageEntry<K>,
): entry is { page: ThemePageKey<K>; nonce?: number } {
  return typeof entry === 'object' && entry !== null
}

function needsPendingEntry<K extends string | number>(
  entry: ThemePageEntry<K>,
  pages: readonly ThemePageKey<K>[],
): boolean {
  if (entry === 'saved') return false
  if (pages.length === 0) return true
  if (isExplicitPageEntry(entry)) {
    return !pages.includes(entry.page)
  }
  return false
}

export function useThemePagination<K extends string | number>({
  sectionKeys,
  storageScope,
  entry = 'saved',
  initialSlideDirection = null,
  disabled = false,
  onNavigatePrevBoundary,
  onNavigateNextBoundary,
}: UseThemePaginationOptions<K>) {
  const pages = useMemo(() => buildThemePageKeys(sectionKeys), [sectionKeys])
  const isPaged = sectionKeys.length >= 2
  const hasBoundaryNav = Boolean(onNavigatePrevBoundary || onNavigateNextBoundary)
  const canNavigate = !disabled && (isPaged || hasBoundaryNav)

  const entryNonce = isExplicitPageEntry(entry) ? entry.nonce : undefined

  const [state, setState] = useState<{
    scope: string
    activeKey: ThemePageKey<K>
    slideDirection: SlideDirection
    hasNavigated: boolean
    pendingEntry: ThemePageEntry<K> | null
    appliedEntryNonce: number | undefined
  }>(() => ({
    scope: storageScope,
    activeKey: resolveEntryPageKey(storageScope, pages, entry),
    slideDirection: initialSlideDirection,
    hasNavigated: entry !== 'saved',
    pendingEntry: needsPendingEntry(entry, pages) ? entry : null,
    appliedEntryNonce: entryNonce,
  }))

  // Reset to the newly scoped theme's entry page (saved, start, end, or explicit page).
  if (state.scope !== storageScope) {
    setState({
      scope: storageScope,
      activeKey: resolveEntryPageKey(storageScope, pages, entry),
      slideDirection: initialSlideDirection,
      hasNavigated: entry !== 'saved',
      pendingEntry: needsPendingEntry(entry, pages) ? entry : null,
      appliedEntryNonce: entryNonce,
    })
  } else if (entryNonce !== undefined && entryNonce !== state.appliedEntryNonce) {
    setState({
      scope: storageScope,
      activeKey: resolveEntryPageKey(storageScope, pages, entry),
      slideDirection: initialSlideDirection,
      hasNavigated: true,
      pendingEntry: needsPendingEntry(entry, pages) ? entry : null,
      appliedEntryNonce: entryNonce,
    })
  } else if (
    state.pendingEntry !== null &&
    pages.length > 0 &&
    (!isExplicitPageEntry(state.pendingEntry) || pages.includes(state.pendingEntry.page))
  ) {
    setState((prev) => ({
      ...prev,
      activeKey: resolveEntryPageKey(storageScope, pages, prev.pendingEntry ?? 'saved'),
      pendingEntry: null,
    }))
  }

  const activeKey = resolveActivePageKey(pages, state.activeKey)
  const slideDirection = state.scope === storageScope ? state.slideDirection : null
  const { index: pageIndex, prev: prevKey, next: nextKey } = useMemo(
    () => getAdjacentPageKeys(pages, activeKey),
    [pages, activeKey],
  )

  const tabsRef = useRef<HTMLElement | null>(null)
  const activeTabRef = useRef<HTMLButtonElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)

  const pagesRef = useRef(pages)
  const activeKeyRef = useRef(activeKey)
  const storageScopeRef = useRef(storageScope)
  const onPrevBoundaryRef = useRef(onNavigatePrevBoundary)
  const onNextBoundaryRef = useRef(onNavigateNextBoundary)
  pagesRef.current = pages
  activeKeyRef.current = activeKey
  storageScopeRef.current = storageScope
  onPrevBoundaryRef.current = onNavigatePrevBoundary
  onNextBoundaryRef.current = onNavigateNextBoundary

  // Persist explicit cross-theme / direct entry position so returning later stays consistent.
  useEffect(() => {
    if (entry === 'saved' || pages.length === 0 || state.pendingEntry !== null) return
    saveThemePageKey(storageScope, activeKey)
  }, [storageScope, entry, activeKey, pages.length, state.pendingEntry])

  // Keep the active tab visible inside the horizontal tablist after navigation.
  useEffect(() => {
    if (disabled || !state.hasNavigated || !isPaged) return
    const tabEl = activeTabRef.current
    const navEl = tabsRef.current
    if (!tabEl || !navEl) return
    if (navEl.scrollWidth <= navEl.clientWidth) return
    tabEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
  }, [activeKey, disabled, isPaged, state.hasNavigated])

  const goToPage = useCallback((targetKey: ThemePageKey<K>, options?: GoToPageOptions) => {
    const currentPages = pagesRef.current
    if (currentPages.length === 0) return
    const resolvedTarget = resolveActivePageKey(currentPages, targetKey)
    const currentKey = resolveActivePageKey(currentPages, activeKeyRef.current)
    if (resolvedTarget === currentKey) return

    const currentIdx = currentPages.indexOf(currentKey)
    const targetIdx = currentPages.indexOf(resolvedTarget)
    const direction = resolveSlideDirection(currentIdx, targetIdx)

    saveThemePageKey(storageScopeRef.current, resolvedTarget)
    setState((prev) => ({
      scope: storageScopeRef.current,
      activeKey: resolvedTarget,
      slideDirection: direction,
      hasNavigated: true,
      pendingEntry: null,
      appliedEntryNonce: prev.appliedEntryNonce,
    }))

    if (options?.scrollToTop) {
      const navEl = tabsRef.current
      if (navEl && navEl.getBoundingClientRect().top < 0) {
        navEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } else if (!navEl && typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    }
  }, [])

  const goPrev = useCallback(
    (options?: GoToPageOptions) => {
      const currentPages = pagesRef.current
      const { prev } = getAdjacentPageKeys(currentPages, activeKeyRef.current)
      if (prev !== null) {
        goToPage(prev, options)
      } else {
        onPrevBoundaryRef.current?.()
      }
    },
    [goToPage],
  )

  const goNext = useCallback(
    (options?: GoToPageOptions) => {
      const currentPages = pagesRef.current
      const { next } = getAdjacentPageKeys(currentPages, activeKeyRef.current)
      if (next !== null) {
        goToPage(next, options)
      } else {
        onNextBoundaryRef.current?.()
      }
    },
    [goToPage],
  )

  // Keyboard navigation: ArrowLeft / ArrowRight when not typing in an input.
  useEffect(() => {
    if (!canNavigate) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (typeof document !== 'undefined' && document.querySelector('[data-modal-open="true"]')) {
        return
      }
      if (
        shouldIgnoreKeyboardNav(event.target, {
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        })
      ) {
        return
      }
      if (event.key === 'ArrowRight') {
        goNext()
      } else {
        goPrev()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canNavigate, goNext, goPrev])

  const onTouchStart = useCallback(
    (event: React.TouchEvent<HTMLElement>) => {
      if (!canNavigate || event.touches.length !== 1) {
        touchStartRef.current = null
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.closest(INTERACTIVE_SWIPE_BLOCKLIST)) {
        touchStartRef.current = null
        return
      }
      const touch = event.touches[0]
      touchStartRef.current = { x: touch.clientX, y: touch.clientY }
    },
    [canNavigate],
  )

  const onTouchEnd = useCallback(
    (event: React.TouchEvent<HTMLElement>) => {
      const start = touchStartRef.current
      touchStartRef.current = null
      if (!canNavigate || !start || event.changedTouches.length !== 1) return

      const touch = event.changedTouches[0]
      const swipe = resolveHorizontalSwipe(touch.clientX - start.x, touch.clientY - start.y)
      if (swipe === 'next') {
        goNext({ scrollToTop: true })
      } else if (swipe === 'prev') {
        goPrev({ scrollToTop: true })
      }
    },
    [canNavigate, goNext, goPrev],
  )

  const touchHandlers = useMemo(
    () => ({ onTouchStart, onTouchEnd }),
    [onTouchStart, onTouchEnd],
  )

  const subtopicPosition =
    activeKey === OVERVIEW_PAGE_KEY ? 0 : Math.max(0, sectionKeys.indexOf(activeKey) + 1)

  return {
    isPaged,
    canNavigate,
    pages,
    activeKey,
    slideDirection,
    pageIndex,
    subtopicPosition,
    totalSubtopics: sectionKeys.length,
    prevKey,
    nextKey,
    goToPage,
    goPrev,
    goNext,
    tabsRef,
    activeTabRef,
    touchHandlers,
  }
}
