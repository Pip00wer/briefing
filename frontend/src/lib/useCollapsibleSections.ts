import { useCallback, useEffect, useState } from 'react'

export function useCollapsibleSections<K>(allKeys: readonly K[], resetKey?: unknown) {
  const [collapsedKeys, setCollapsedKeys] = useState<Set<K>>(() => new Set())

  useEffect(() => {
    setCollapsedKeys(new Set())
  }, [resetKey])

  const toggleSection = useCallback((key: K) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }, [])

  const expandSection = useCallback((key: K) => {
    setCollapsedKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])

  const areAllCollapsed =
    allKeys.length > 0 && allKeys.every((key) => collapsedKeys.has(key))

  const toggleAllSections = useCallback(() => {
    setCollapsedKeys((prev) => {
      const everyCollapsed = allKeys.length > 0 && allKeys.every((key) => prev.has(key))
      return everyCollapsed ? new Set() : new Set(allKeys)
    })
  }, [allKeys])

  return {
    collapsedKeys,
    toggleSection,
    expandSection,
    areAllCollapsed,
    toggleAllSections,
  }
}
