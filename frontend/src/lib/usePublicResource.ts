import { useEffect, useRef, useState } from 'react'
import { ApiError } from './api'

interface UsePublicResourceOptions<TData extends { slug: string }, TCloned> {
  slug: string
  fetchResource: (slug: string) => Promise<TData>
  cloneResource: (slug: string) => Promise<TCloned>
  notFoundMessage: string
  loadErrorMessage: string
  authCloneMessage: string
  cloneErrorMessage: string
  onCloned?: (cloned: TCloned) => void
}

export function usePublicResource<TData extends { slug: string }, TCloned>({
  slug,
  fetchResource,
  cloneResource,
  notFoundMessage,
  loadErrorMessage,
  authCloneMessage,
  cloneErrorMessage,
  onCloned,
}: UsePublicResourceOptions<TData, TCloned>) {
  const [data, setData] = useState<TData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cloning, setCloning] = useState(false)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const [clonedItem, setClonedItem] = useState<TCloned | null>(null)

  const mountedRef = useRef(true)
  const activeSlugRef = useRef(slug)
  activeSlugRef.current = slug

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setData(null)
    setLoading(true)
    setError(null)
    setCloning(false)
    setCloneError(null)
    setClonedItem(null)

    fetchResource(slug)
      .then((res) => {
        if (!active) return
        setData(res)
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ApiError && err.status === 404) {
          setError(notFoundMessage)
        } else {
          setError(err instanceof Error ? err.message : loadErrorMessage)
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [slug, fetchResource, notFoundMessage, loadErrorMessage])

  const handleClone = async () => {
    if (!data || cloning) return
    const requestSlug = slug
    const targetResourceSlug = data.slug
    setCloning(true)
    setCloneError(null)
    try {
      const cloned = await cloneResource(targetResourceSlug)
      if (!mountedRef.current || activeSlugRef.current !== requestSlug) {
        return
      }
      if (onCloned) {
        onCloned(cloned)
      } else {
        setClonedItem(cloned)
      }
    } catch (err) {
      if (!mountedRef.current || activeSlugRef.current !== requestSlug) {
        return
      }
      if (err instanceof ApiError && err.status === 401) {
        setCloneError(authCloneMessage)
      } else if (err instanceof ApiError && err.status === 404) {
        setCloneError(notFoundMessage)
      } else {
        setCloneError(err instanceof Error ? err.message : cloneErrorMessage)
      }
    } finally {
      if (mountedRef.current && activeSlugRef.current === requestSlug) {
        setCloning(false)
      }
    }
  }

  return {
    data,
    loading,
    error,
    cloning,
    cloneError,
    clonedItem,
    handleClone,
  }
}
