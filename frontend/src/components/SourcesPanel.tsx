import { useState } from 'react'
import { attachSource, detachSource } from '../lib/api'
import { formatShortDate, sanitizeHttpUrl } from '../lib/security'
import type { SourceRead } from '../types/api'
import { ExternalLinkIcon, TrashIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

interface SourcesPanelProps {
  topicId: number
  sources: SourceRead[]
  onSourcesChanged: () => Promise<void>
}

export function SourcesPanel({ topicId, sources, onSourcesChanged }: SourcesPanelProps) {
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [removingId, setRemovingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const validated = sanitizeHttpUrl(url)
    if (!validated) {
      setError('Veuillez saisir une URL valide commençant par http:// ou https://.')
      return
    }

    setSubmitting(true)
    try {
      await attachSource(topicId, {
        url: validated,
        title: title.trim() || undefined,
        is_private: isPrivate,
      })
      setUrl('')
      setTitle('')
      setIsPrivate(false)
      await onSourcesChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’ajouter cette source.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDetach = async (sourceId: number) => {
    setError(null)
    setRemovingId(sourceId)
    try {
      await detachSource(topicId, sourceId)
      await onSourcesChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de retirer cette source.')
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <section
      className="mb-6 rounded-xl border p-5"
      style={{
        borderColor: 'var(--border-rule)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-editorial text-lg font-semibold">Sources du sujet</h2>
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Flux RSS/Atom ou URL de dépôt GitHub (convertie en releases)
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mb-5 grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-6">
          <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            URL du flux ou dépôt GitHub
          </label>
          <input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/fastapi/fastapi ou https://blog.exemple.fr/feed.xml"
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          />
        </div>

        <div className="sm:col-span-4">
          <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            Nom (optionnel)
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Ex. FastAPI Releases"
            maxLength={255}
            className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          />
        </div>

        <div className="flex items-end sm:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg px-3 py-2 text-sm font-medium text-white transition-opacity disabled:opacity-50 cursor-pointer"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {submitting ? 'Ajout…' : 'Ajouter'}
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs sm:col-span-12 cursor-pointer" style={{ color: 'var(--ink-secondary)' }}>
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(e) => setIsPrivate(e.target.checked)}
            className="rounded border"
          />
          <span>Source privée (masquée sur la page publique partagée)</span>
        </label>
      </form>

      {error && (
        <p className="mb-4 text-xs font-medium" style={{ color: 'var(--accent)' }}>
          {error}
        </p>
      )}

      {sources.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Aucune source attachée pour le moment.
        </p>
      ) : (
        <ul className="divide-y" style={{ borderColor: 'var(--border-rule)' }}>
          {sources.map((src) => (
            <li
              key={src.id}
              className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
              style={{ borderColor: 'var(--border-rule)' }}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {src.title || src.url}
                  </span>
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    {src.type === 'github_release' ? 'GitHub Releases' : 'RSS / Atom'}
                  </span>
                  {src.is_private && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      Privée
                    </span>
                  )}
                </div>

                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                  <SafeExternalLink
                    url={src.url}
                    className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[11px] underline decoration-[var(--border-rule)] underline-offset-2 hover:text-[var(--accent)]"
                  >
                    <span className="truncate">{src.url}</span>
                    <ExternalLinkIcon className="h-3 w-3 shrink-0" />
                  </SafeExternalLink>
                  {src.last_fetched_at && (
                    <span>Collectée le {formatShortDate(src.last_fetched_at)}</span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleDetach(src.id)}
                disabled={removingId === src.id}
                title="Retirer cette source"
                aria-label={`Retirer ${src.title || src.url}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors hover:opacity-80 disabled:opacity-50 cursor-pointer"
                style={{
                  borderColor: 'var(--border-rule)',
                  color: 'var(--ink-muted)',
                }}
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>{removingId === src.id ? 'Retrait…' : 'Retirer'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
