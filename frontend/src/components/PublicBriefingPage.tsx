import { useEffect, useState } from 'react'
import { ApiError, getPublicTopicBriefing } from '../lib/api'
import { extractHostname } from '../lib/security'
import type { PublicTopicBriefingRead } from '../types/api'
import { BriefingView } from './BriefingView'
import { ExternalLinkIcon, GlobeIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface PublicBriefingPageProps {
  slug: string
  onNavigateHome: () => void
}

export function PublicBriefingPage({ slug, onNavigateHome }: PublicBriefingPageProps) {
  const [data, setData] = useState<PublicTopicBriefingRead | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)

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
            <h1 className="font-editorial text-3xl font-bold tracking-tight sm:text-4xl">
              {data.name}
            </h1>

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
