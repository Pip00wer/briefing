import { useEffect, useMemo, useRef, useState } from 'react'
import { attachKeywordSource, attachSource, detachSource, discoverSources } from '../lib/api'
import { formatShortDate, sanitizeHttpUrl } from '../lib/security'
import type { DiscoveredSource, KeywordLang, SourceRead } from '../types/api'
import { ExternalLinkIcon, PlusIcon, SearchIcon, TrashIcon } from './Icons'
import { SafeExternalLink } from './SafeExternalLink'

type SourceInputMode = 'url' | 'keyword' | 'discover'

interface SourcesPanelProps {
  topicId: number
  topicName?: string
  sources: SourceRead[]
  onSourcesChanged: () => Promise<void>
}

export function SourcesPanel({
  topicId,
  topicName,
  sources,
  onSourcesChanged,
}: SourcesPanelProps) {
  const [mode, setMode] = useState<SourceInputMode>('url')
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [keyword, setKeyword] = useState('')
  const [discoverQuery, setDiscoverQuery] = useState('')
  const [lang, setLang] = useState<KeywordLang>('fr')
  const [isPrivate, setIsPrivate] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [removingId, setRemovingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [discovering, setDiscovering] = useState(false)
  const [discoverNotice, setDiscoverNotice] = useState<string | null>(null)
  const [lastDiscoverQuery, setLastDiscoverQuery] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<DiscoveredSource[]>([])
  const [attachingUrl, setAttachingUrl] = useState<string | null>(null)
  const activeTopicIdRef = useRef(topicId)
  activeTopicIdRef.current = topicId

  useEffect(() => {
    setDiscoverQuery('')
    setDiscoverNotice(null)
    setLastDiscoverQuery(null)
    setSuggestions([])
    setAttachingUrl(null)
    setError(null)
  }, [topicId])

  const attachedUrlSet = useMemo(() => new Set(sources.map((src) => src.url)), [sources])

  const availableSuggestions = useMemo(
    () =>
      suggestions.filter((item) => {
        const safe = sanitizeHttpUrl(item.url)
        return safe !== null && !attachedUrlSet.has(item.url)
      }),
    [suggestions, attachedUrlSet],
  )

  const handleModeChange = (nextMode: SourceInputMode) => {
    setMode(nextMode)
    setError(null)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (mode === 'discover') {
      const trimmedQuery = discoverQuery.trim()
      if (!trimmedQuery && !topicName?.trim()) {
        setError('Veuillez saisir un sujet ou des mots-clés pour lancer la recherche.')
        return
      }

      setDiscovering(true)
      setDiscoverNotice(null)
      const requestTopicId = topicId
      try {
        const result = await discoverSources(requestTopicId, {
          query: trimmedQuery || undefined,
          lang,
        })
        if (activeTopicIdRef.current !== requestTopicId) {
          return
        }
        setSuggestions(result.suggestions)
        setDiscoverNotice(result.notice)
        setLastDiscoverQuery(result.query)
      } catch (err) {
        if (activeTopicIdRef.current !== requestTopicId) {
          return
        }
        setError(err instanceof Error ? err.message : 'Impossible de rechercher des sources.')
      } finally {
        if (activeTopicIdRef.current === requestTopicId) {
          setDiscovering(false)
        }
      }
      return
    }

    if (mode === 'keyword') {
      const trimmedKeyword = keyword.trim()
      if (!trimmedKeyword) {
        setError('Veuillez saisir un mot-clé ou un sujet à suivre.')
        return
      }

      setSubmitting(true)
      try {
        await attachKeywordSource(topicId, {
          query: trimmedKeyword,
          lang,
          is_private: isPrivate,
        })
        setKeyword('')
        setIsPrivate(false)
        await onSourcesChanged()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Impossible d’ajouter cette source.')
      } finally {
        setSubmitting(false)
      }
      return
    }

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

  const handleAttachSuggested = async (suggestion: DiscoveredSource) => {
    const validated = sanitizeHttpUrl(suggestion.url)
    if (!validated) {
      setError('URL proposée invalide.')
      return
    }

    setError(null)
    setAttachingUrl(suggestion.url)
    try {
      await attachSource(topicId, {
        url: validated,
        title: suggestion.title,
        is_private: isPrivate,
      })
      setSuggestions((prev) => prev.filter((item) => item.url !== suggestion.url))
      await onSourcesChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’attacher cette source.')
    } finally {
      setAttachingUrl(null)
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

  const modeDescription =
    mode === 'discover'
      ? 'Recherche assistée de flux RSS/Atom, newsletters et dépôts GitHub publics'
      : mode === 'keyword'
        ? 'Suivi d’actualités par mot-clé via Google News RSS'
        : 'Flux RSS/Atom ou URL de dépôt GitHub (convertie en releases)'

  return (
    <section
      className="mb-6 rounded-xl border p-5"
      style={{
        borderColor: 'var(--border-rule)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-editorial text-lg font-semibold">Sources du sujet</h2>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {modeDescription}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Mode d’ajout de source"
          className="inline-flex flex-wrap rounded-lg border p-0.5 text-xs"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-paper)',
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'url'}
            onClick={() => handleModeChange('url')}
            className="rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: mode === 'url' ? 'var(--accent-soft)' : 'transparent',
              color: mode === 'url' ? 'var(--accent)' : 'var(--ink-muted)',
            }}
          >
            URL RSS
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'keyword'}
            onClick={() => handleModeChange('keyword')}
            className="rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: mode === 'keyword' ? 'var(--accent-soft)' : 'transparent',
              color: mode === 'keyword' ? 'var(--accent)' : 'var(--ink-muted)',
            }}
          >
            Mot-clé
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'discover'}
            onClick={() => handleModeChange('discover')}
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: mode === 'discover' ? 'var(--accent-soft)' : 'transparent',
              color: mode === 'discover' ? 'var(--accent)' : 'var(--ink-muted)',
            }}
          >
            <SearchIcon className="h-3 w-3" />
            <span>Découvrir des sources</span>
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mb-5 grid gap-3 sm:grid-cols-12">
        {mode === 'url' ? (
          <>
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
          </>
        ) : mode === 'keyword' ? (
          <>
            <div className="sm:col-span-8">
              <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Mot-clé ou sujet
              </label>
              <input
                type="text"
                required
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="ex. émulation GTA VI"
                maxLength={200}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-paper)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            <div className="sm:col-span-2">
              <span className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Langue
              </span>
              <div
                role="group"
                aria-label="Langue Google News"
                className="grid grid-cols-2 rounded-lg border p-0.5 text-xs"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-paper)',
                }}
              >
                {(['fr', 'en'] as const).map((option) => {
                  const isSelected = lang === option
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setLang(option)}
                      className="rounded-md py-1.5 font-medium uppercase transition-colors cursor-pointer"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        color: isSelected ? 'var(--accent)' : 'var(--ink-muted)',
                      }}
                    >
                      {option.toUpperCase()}
                    </button>
                  )
                })}
              </div>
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
          </>
        ) : (
          <>
            <div className="sm:col-span-7">
              <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Sujet ou mots-clés pour découvrir des sources
              </label>
              <input
                type="text"
                value={discoverQuery}
                onChange={(e) => setDiscoverQuery(e.target.value)}
                placeholder={
                  topicName
                    ? `Par défaut : ${topicName}`
                    : 'Ex. cybersécurité, Rust, climat, IA ouverte…'
                }
                maxLength={200}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-paper)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            <div className="sm:col-span-2">
              <span className="mb-1 block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Langue
              </span>
              <div
                role="group"
                aria-label="Langue des sources recherchées"
                className="grid grid-cols-2 rounded-lg border p-0.5 text-xs"
                style={{
                  borderColor: 'var(--border-rule)',
                  backgroundColor: 'var(--bg-paper)',
                }}
              >
                {(['fr', 'en'] as const).map((option) => {
                  const isSelected = lang === option
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setLang(option)}
                      className="rounded-md py-1.5 font-medium uppercase transition-colors cursor-pointer"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        color: isSelected ? 'var(--accent)' : 'var(--ink-muted)',
                      }}
                    >
                      {option.toUpperCase()}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex items-end sm:col-span-3">
              <button
                type="submit"
                disabled={discovering}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-white transition-opacity disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <SearchIcon className="h-3.5 w-3.5" />
                <span>{discovering ? 'Recherche…' : 'Découvrir des sources'}</span>
              </button>
            </div>
          </>
        )}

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

      {mode === 'discover' && lastDiscoverQuery !== null && (
        <div
          className="mb-5 rounded-lg border p-4"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-paper)',
          }}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
              Suggestions pour « {lastDiscoverQuery} »
            </h3>
            <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              {availableSuggestions.length} proposition{availableSuggestions.length > 1 ? 's' : ''}
            </span>
          </div>

          {discoverNotice && (
            <p
              className="mb-3 rounded-md border px-3 py-2 text-xs"
              style={{
                borderColor: 'var(--border-rule)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              {discoverNotice}
            </p>
          )}

          {availableSuggestions.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
              Aucune nouvelle source publique trouvée pour cette recherche. Essayez d’autres
              mots-clés ou l’onglet « Mot-clé » (Google News RSS).
            </p>
          ) : (
            <ul className="divide-y" style={{ borderColor: 'var(--border-rule)' }}>
              {availableSuggestions.map((item) => {
                const isAttaching = attachingUrl === item.url
                return (
                  <li
                    key={item.url}
                    className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    style={{ borderColor: 'var(--border-rule)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">{item.title}</span>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          {item.type === 'github_release' ? 'GitHub Releases' : 'RSS / Atom'}
                        </span>
                      </div>

                      {item.description && (
                        <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                          {item.description}
                        </p>
                      )}

                      <div className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                        <SafeExternalLink
                          url={item.url}
                          className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[11px] underline decoration-[var(--border-rule)] underline-offset-2 hover:text-[var(--accent)]"
                        >
                          <span className="truncate">{item.url}</span>
                          <ExternalLinkIcon className="h-3 w-3 shrink-0" />
                        </SafeExternalLink>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleAttachSuggested(item)}
                      disabled={isAttaching}
                      className="inline-flex shrink-0 items-center justify-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      style={{
                        borderColor: 'var(--accent)',
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      <span>{isAttaching ? 'Ajout…' : 'Attacher'}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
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
