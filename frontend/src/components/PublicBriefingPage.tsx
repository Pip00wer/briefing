import { useEffect, useState } from 'react'
import { ApiError, clonePublicTopic, getPublicTopicBriefing } from '../lib/api'
import { extractHostname } from '../lib/security'
import type { PublicTopicBriefingRead, TopicDetailRead } from '../types/api'
import { BriefingView } from './BriefingView'
import { CopyIcon, ExternalLinkIcon, GlobeIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface PublicBriefingPageProps {
  slug: string
  onNavigateHome: () => void
  onTopicCloned?: (topic: TopicDetailRead) => void
}

export function PublicBriefingPage({
  slug,
  onNavigateHome,
  onTopicCloned,
}: PublicBriefingPageProps) {
  const [data, setData] = useState<PublicTopicBriefingRead | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cloning, setCloning] = useState(false)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const [clonedTopic, setClonedTopic] = useState<TopicDetailRead | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setCloning(false)
    setCloneError(null)
    setClonedTopic(null)

    getPublicTopicBriefing(slug)
      .then((res) => {
        if (!active) return
        setData(res)
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ApiError && err.status === 404) {
          setError('Cette édition publique est introuvable ou n’est plus partagée.')
        } else {
          setError(err instanceof Error ? err.message : 'Impossible de charger cette édition publique.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [slug])

  const handleClone = async () => {
    if (!data || cloning) return
    setCloning(true)
    setCloneError(null)
    try {
      const cloned = await clonePublicTopic(data.slug)
      if (onTopicCloned) {
        onTopicCloned(cloned)
      } else {
        setClonedTopic(cloned)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCloneError('Authentification requise pour cloner ce sujet dans votre espace.')
      } else if (err instanceof ApiError && err.status === 404) {
        setCloneError('Ce sujet public est introuvable ou n’est plus partagé.')
      } else {
        setCloneError(err instanceof Error ? err.message : 'Impossible de cloner ce sujet.')
      }
    } finally {
      setCloning(false)
    }
  }

  return (
    <div>
      <div
        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
        style={{
          borderColor: 'var(--border-rule)',
          backgroundColor: 'var(--bg-subtle)',
          color: 'var(--ink-secondary)',
        }}
      >
        <div className="flex items-center gap-2">
          <GlobeIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
          <span>Édition publique en lecture seule</span>
        </div>
        <button
          type="button"
          onClick={onNavigateHome}
          className="font-medium underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
        >
          Ouvrir mon espace Briefing
        </button>
      </div>

      {loading && (
        <div
          className="rounded-xl border px-6 py-12 text-center text-sm"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Chargement de l’édition partagée…
        </div>
      )}

      {!loading && error && (
        <div
          className="rounded-xl border px-6 py-12 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <p className="font-editorial text-xl font-medium">{error}</p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="mt-4 rounded-lg border px-4 py-2 text-sm font-medium cursor-pointer"
            style={{ borderColor: 'var(--border-rule)' }}
          >
            Retour à l’accueil
          </button>
        </div>
      )}

      {!loading && data && (
        <div>
          <header className="mb-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
                {data.name}
              </h1>

              <button
                type="button"
                onClick={handleClone}
                disabled={cloning}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <CopyIcon className="h-3.5 w-3.5" />
                <span>{cloning ? 'Clonage…' : 'Cloner ce sujet'}</span>
              </button>
            </div>

            {cloneError && (
              <div
                role="alert"
                className="mt-3 rounded-xl border px-4 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--accent)',
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {cloneError}
              </div>
            )}

            {clonedTopic && (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <span>
                  Sujet « {clonedTopic.name} » cloné ({clonedTopic.source_count} source
                  {clonedTopic.source_count > 1 ? 's' : ''}).
                </span>
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="font-medium underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                >
                  Ouvrir mon espace
                </button>
              </div>
            )}

            {data.sources.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
                <span>Sources publiques :</span>
                {data.sources.map((src) => (
                  <SafeExternalLink
                    key={src.id}
                    url={src.url}
                    className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 transition-colors hover:text-[var(--accent)]"
                  >
                    <span>{src.title || extractHostname(src.url)}</span>
                    <ExternalLinkIcon className="h-3 w-3" />
                  </SafeExternalLink>
                ))}
              </div>
            )}
          </header>

          <BriefingView topicName={data.name} briefing={data.briefing} />
        </div>
      )}
    </div>
  )
}
