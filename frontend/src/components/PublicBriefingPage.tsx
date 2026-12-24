import { clonePublicTopic, getPublicTopicBriefing } from '../lib/api'
import { usePublicResource } from '../lib/usePublicResource'
import type { PublicTopicBriefingRead, TopicDetailRead } from '../types/api'
import { BriefingView } from './BriefingView'
import { CopyIcon, GlobeIcon } from './Icons'
import { PublicSourcesBar } from './PublicSourcesBar'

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
  const {
    data,
    loading,
    error,
    cloning,
    cloneError,
    clonedItem: clonedTopic,
    handleClone,
  } = usePublicResource<PublicTopicBriefingRead, TopicDetailRead>({
    slug,
    fetchResource: getPublicTopicBriefing,
    cloneResource: clonePublicTopic,
    notFoundMessage: 'Cette édition publique est introuvable ou n’est plus partagée.',
    loadErrorMessage: 'Impossible de charger cette édition publique.',
    authCloneMessage: 'Authentification requise pour cloner ce sujet dans votre espace.',
    cloneErrorMessage: 'Impossible de cloner ce sujet.',
    onCloned: onTopicCloned,
  })

  return (
    <div>
      {loading && (
        <div
          className="rounded-xl border px-6 py-14 text-center text-sm"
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
          className="rounded-xl border px-6 py-14 text-center"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <p className="font-display text-xl font-bold">{error}</p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="mt-4 rounded-lg border px-4 py-2 text-xs font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            Retour à l’accueil
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <div>
          <header className="mb-6">
            <div className="mb-1.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider">
              <span
                className="inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--accent)',
                }}
              >
                <GlobeIcon className="h-3 w-3" />
                <span>Édition publique</span>
              </span>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-4">
              <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
                {data.name}
              </h1>

              <button
                type="button"
                onClick={handleClone}
                disabled={cloning}
                className="kiosque-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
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
                  borderColor: 'var(--danger)',
                  backgroundColor: 'var(--danger-soft)',
                  color: 'var(--danger)',
                }}
              >
                {cloneError}
              </div>
            )}

            {clonedTopic && (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--accent-border)',
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--ink-primary)',
                }}
              >
                <span>
                  Sujet « {clonedTopic.name} » cloné ({clonedTopic.source_count} source
                  {clonedTopic.source_count > 1 ? 's' : ''}).
                </span>
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="font-semibold underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                >
                  Ouvrir mon espace
                </button>
              </div>
            )}

            <PublicSourcesBar
              sources={data.sources}
              className="mt-3.5 flex flex-wrap items-center gap-2 text-xs"
              style={{ color: 'var(--ink-muted)' }}
            />
          </header>

          <BriefingView topicName={data.name} briefing={data.briefing} />
        </div>
      )}
    </div>
  )
}
