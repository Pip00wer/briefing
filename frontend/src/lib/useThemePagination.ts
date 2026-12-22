import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  OVERVIEW_PAGE_KEY,
  buildThemePageKeys,
  getAdjacentPageKeys,
  loadSavedThemePageKey,
  resolveActivePageKey,
  resolveHorizontalSwipe,
  resolveSlideDirection,
  saveThemePageKey,
  shouldIgnoreKeyboardNav,
  type SlideDirection,
  type ThemePageKey,
} from './themePagination'

interface UseThemePaginationOptions<K extends string | number> {
  sectionKeys: readonly K[]
  storageScope: string
}

interface GoToPageOptions {
  scrollToTop?: boolean
}

const INTERACTIVE_SWIPE_BLOCKLIST = 'button, a, input, textarea, select, [data-no-swipe]'

export function useThemePagination<K extends string | number>({
  sectionKeys,
  storageScope,
}: UseThemePaginationOptions<K>) {
  const pages = useMemo(() => buildThemePageKeys(sectionKeys), [sectionKeys])
  const isPaged = sectionKeys.length >= 2

  const [state, setState] = useState<{
    scope: string
    activeKey: ThemePageKey<K>
    slideDirection: SlideDirection
    hasNavigated: boolean
  }>(() => ({
    scope: storageScope,
    activeKey: loadSavedThemePageKey(storageScope, pages),
    slideDirection: null,
    hasNavigated: false,
  }))

  // Reset to the newly scoped theme's saved page (or overview) without animation.
  if (state.scope !== storageScope) {
    setState({
      scope: storageScope,
      activeKey: loadSavedThemePageKey(storageScope, pages),
      slideDirection: null,
      hasNavigated: false,
    })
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
  pagesRef.current = pages
  activeKeyRef.current = activeKey
  storageScopeRef.current = storageScope

  // Keep the active tab visible inside the horizontal tablist after navigation.
  useEffect(() => {
    if (!state.hasNavigated || !isPaged) return
    const tabEl = activeTabRef.current
    const navEl = tabsRef.current
    if (!tabEl || !navEl) return
    if (navEl.scrollWidth <= navEl.clientWidth) return
    tabEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
  }, [activeKey, isPaged, state.hasNavigated])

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
    setState({
      scope: storageScopeRef.current,
      activeKey: resolvedTarget,
      slideDirection: direction,
      hasNavigated: true,
    })

    if (options?.scrollToTop) {
      const navEl = tabsRef.current
      if (navEl && navEl.getBoundingClientRect().top < 0) {
        navEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
  }, [])

  const goPrev = useCallback(
    (options?: GoToPageOptions) => {
      const currentPages = pagesRef.current
      const { prev } = getAdjacentPageKeys(currentPages, activeKeyRef.current)
      if (prev !== null) {
        goToPage(prev, options)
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
      }
    },
    [goToPage],
  )

  // Keyboard navigation: ArrowLeft / ArrowRight when not typing in an input.
  useEffect(() => {
    if (!isPaged) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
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
  }, [isPaged, goNext, goPrev])

  const onTouchStart = useCallback(
    (event: React.TouchEvent<HTMLElement>) => {
      if (!isPaged || event.touches.length !== 1) {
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
    [isPaged],
  )

  const onTouchEnd = useCallback(
    (event: React.TouchEvent<HTMLElement>) => {
      const start = touchStartRef.current
      touchStartRef.current = null
      if (!isPaged || !start || event.changedTouches.length !== 1) return

      const touch = event.changedTouches[0]
      const swipe = resolveHorizontalSwipe(touch.clientX - start.x, touch.clientY - start.y)
      if (swipe === 'next') {
        goNext({ scrollToTop: true })
      } else if (swipe === 'prev') {
        goPrev({ scrollToTop: true })
      }
    },
    [isPaged, goNext, goPrev],
  )

  const touchHandlers = useMemo(
    () => ({ onTouchStart, onTouchEnd }),
    [onTouchStart, onTouchEnd],
  )

  const subtopicPosition =
    activeKey === OVERVIEW_PAGE_KEY ? 0 : Math.max(0, sectionKeys.indexOf(activeKey) + 1)

  return {
    isPaged,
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
