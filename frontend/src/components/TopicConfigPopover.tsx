import { useEffect, useRef, useState } from 'react'
import type { ThemeRead, TopicDetailRead, TopicLanguage } from '../types/api'
import { CloseIcon, GlobeIcon, PencilIcon, TrashIcon } from './Icons'

interface TopicConfigPopoverProps {
  open: boolean
  onClose: () => void
  topic: TopicDetailRead
  themes: readonly ThemeRead[]
  parentTheme: ThemeRead | null
  updatingMeta: boolean
  isAnyRefreshRunning: boolean
  copiedPublicUrl: boolean
  onRename: (newName: string) => Promise<void>
  onTogglePublic: () => Promise<void>
  onChangeTheme: (themeId: number | null) => Promise<void>
  onChangeMaxCards: (maxCards: 3 | 5) => Promise<void>
  onChangeLanguage: (lang: TopicLanguage) => Promise<void>
  onSaveEditorialFocus: (focus: string | null) => Promise<void>
  onOpenPublicSlug: (slug: string) => void
  onCopyPublicUrl: () => void
  onDelete: () => Promise<void>
}

export function TopicConfigPopover({
  open,
  onClose,
  topic,
  themes,
  parentTheme,
  updatingMeta,
  isAnyRefreshRunning,
  copiedPublicUrl,
  onRename,
  onTogglePublic,
  onChangeTheme,
  onChangeMaxCards,
  onChangeLanguage,
  onSaveEditorialFocus,
  onOpenPublicSlug,
  onCopyPublicUrl,
  onDelete,
}: TopicConfigPopoverProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState(topic.name)
  const [editingFocus, setEditingFocus] = useState(false)
  const [focusInput, setFocusInput] = useState(topic.editorial_focus ?? '')
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    setEditingName(false)
    setNameInput(topic.name)
    setEditingFocus(false)
    setFocusInput(topic.editorial_focus ?? '')
    setConfirmDelete(false)
  }, [topic.id, open, topic.name, topic.editorial_focus])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const isParentPrivate = parentTheme !== null && !parentTheme.is_public

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = nameInput.trim()
    if (!trimmed) return
    await onRename(trimmed)
    setEditingName(false)
  }

  const handleFocusSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await onSaveEditorialFocus(focusInput.trim() || null)
    setEditingFocus(false)
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Configuration du sujet"
      data-modal-open="true"
      className="kiosque-pop absolute top-11 right-0 z-40 w-[310px] max-w-[calc(100vw-2rem)] rounded-xl border p-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--popover-shadow)',
      }}
    >
      <div className="mb-3 flex items-center justify-between">
        <span
          className="font-mono text-[10px] font-semibold uppercase tracking-widest"
          style={{ color: 'var(--accent)' }}
        >
          Configuration du sujet
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer la configuration"
          className="rounded p-1 transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          style={{ color: 'var(--ink-muted)' }}
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="space-y-2.5 text-xs">
        {/* Theme attachment */}
        {themes.length > 0 && (
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="cfg-topic-theme" style={{ color: 'var(--ink-secondary)' }}>
              Thème
            </label>
            <select
              id="cfg-topic-theme"
              disabled={updatingMeta}
              value={topic.theme_id === null ? '' : String(topic.theme_id)}
              onChange={(e) =>
                void onChangeTheme(e.target.value ? Number(e.target.value) : null)
              }
              className="max-w-[165px] rounded-md border px-2 py-1 text-xs outline-none"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-paper)',
                color: 'var(--ink-primary)',
              }}
            >
              <option value="">Sans thème</option>
              {themes.map((t) => (
                <option key={t.id} value={String(t.id)}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Density */}
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: 'var(--ink-secondary)' }}>Densité</span>
          <div
            className="inline-flex overflow-hidden rounded-md border p-0.5"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-paper)',
            }}
          >
            <button
              type="button"
              disabled={updatingMeta}
              onClick={() => void onChangeMaxCards(3)}
              aria-pressed={topic.max_cards <= 3}
              className="rounded px-2 py-0.5 font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor:
                  topic.max_cards <= 3 ? 'var(--ink-primary)' : 'transparent',
                color: topic.max_cards <= 3 ? 'var(--bg-paper)' : 'var(--ink-muted)',
              }}
            >
              Concis (1–3)
            </button>
            <button
              type="button"
              disabled={updatingMeta}
              onClick={() => void onChangeMaxCards(5)}
              aria-pressed={topic.max_cards > 3}
              className="rounded px-2 py-0.5 font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor:
                  topic.max_cards > 3 ? 'var(--ink-primary)' : 'transparent',
                color: topic.max_cards > 3 ? 'var(--bg-paper)' : 'var(--ink-muted)',
              }}
            >
              Standard (1–5)
            </button>
          </div>
        </div>

        {/* Language */}
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: 'var(--ink-secondary)' }}>Langue</span>
          <div
            role="group"
            aria-label="Langue de synthèse"
            className="inline-flex overflow-hidden rounded-md border p-0.5"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-paper)',
            }}
          >
            {(['fr', 'en'] as const).map((langOpt) => {
              const selected = (topic.language ?? 'fr') === langOpt
              return (
                <button
                  key={langOpt}
                  type="button"
                  disabled={updatingMeta}
                  onClick={() => void onChangeLanguage(langOpt)}
                  aria-pressed={selected}
                  className="rounded px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase transition-colors cursor-pointer"
                  style={{
                    backgroundColor: selected ? 'var(--ink-primary)' : 'transparent',
                    color: selected ? 'var(--bg-paper)' : 'var(--ink-muted)',
                  }}
                >
                  {langOpt}
                </button>
              )
            })}
          </div>
        </div>

        {/* Visibility */}
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: 'var(--ink-secondary)' }}>Visibilité</span>
          <button
            type="button"
            disabled={updatingMeta}
            onClick={() => void onTogglePublic()}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
            style={{
              borderColor: topic.is_public ? 'var(--accent)' : 'var(--border-strong)',
              backgroundColor: topic.is_public ? 'var(--accent-soft)' : 'var(--bg-paper)',
              color: topic.is_public ? 'var(--accent)' : 'var(--ink-secondary)',
            }}
          >
            <GlobeIcon className="h-3 w-3" />
            <span>{topic.is_public ? 'Public' : 'Privé'}</span>
          </button>
        </div>

        {topic.is_public && (
          <div
            className="rounded-lg border px-2.5 py-2 text-[11px]"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-muted)',
            }}
          >
            {isParentPrivate && parentTheme ? (
              <span>
                Masqué tant que le thème « {parentTheme.name} » reste privé.
              </span>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenPublicSlug(topic.slug)
                  }}
                  className="font-mono underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                >
                  /p/{topic.slug}
                </button>
                <button
                  type="button"
                  onClick={onCopyPublicUrl}
                  className="font-medium hover:text-[var(--accent)] cursor-pointer"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {copiedPublicUrl ? 'Copié ✓' : 'Copier'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="my-3 h-px" style={{ backgroundColor: 'var(--border-rule)' }} />

      {/* Editorial focus */}
      <div className="text-xs">
        {editingFocus ? (
          <form onSubmit={handleFocusSubmit} className="space-y-2">
            <div className="flex items-center justify-between">
              <label
                htmlFor="cfg-editorial-focus"
                className="font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Consigne éditoriale
              </label>
              <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                {focusInput.length}/300
              </span>
            </div>
            <textarea
              id="cfg-editorial-focus"
              rows={3}
              autoFocus
              maxLength={300}
              value={focusInput}
              onChange={(e) => setFocusInput(e.target.value)}
              placeholder="Ex. Focus technique & business, ignorer les rumeurs…"
              className="w-full resize-none rounded-lg border px-2.5 py-1.5 text-xs leading-relaxed outline-none"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-paper)',
                color: 'var(--ink-primary)',
              }}
            />
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={updatingMeta}
                className="kiosque-cta rounded-md px-2.5 py-1 text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                Enregistrer
              </button>
              {topic.editorial_focus && (
                <button
                  type="button"
                  disabled={updatingMeta}
                  onClick={() => {
                    void onSaveEditorialFocus(null)
                    setEditingFocus(false)
                  }}
                  className="rounded-md border px-2 py-1 text-xs cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--danger)' }}
                >
                  Effacer
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditingFocus(false)}
                className="ml-auto text-xs cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
              >
                Annuler
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setFocusInput(topic.editorial_focus ?? '')
              setEditingFocus(true)
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <div className="min-w-0">
              <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                Consigne éditoriale
              </div>
              {topic.editorial_focus && (
                <div
                  className="mt-0.5 truncate text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  « {topic.editorial_focus} »
                </div>
              )}
            </div>
            <span className="shrink-0 font-medium" style={{ color: 'var(--accent)' }}>
              {topic.editorial_focus ? 'Modifier' : '+ Ajouter'}
            </span>
          </button>
        )}
      </div>

      <div className="my-2.5 h-px" style={{ backgroundColor: 'var(--border-rule)' }} />

      {/* Rename */}
      {editingName ? (
        <form onSubmit={handleRenameSubmit} className="mb-2 flex items-center gap-1.5">
          <input
            type="text"
            required
            autoFocus
            maxLength={120}
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            className="min-w-0 flex-1 rounded-md border px-2 py-1 text-xs outline-none"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          />
          <button
            type="submit"
            className="kiosque-cta rounded-md px-2.5 py-1 text-xs font-bold cursor-pointer"
          >
            OK
          </button>
          <button
            type="button"
            onClick={() => setEditingName(false)}
            className="text-xs cursor-pointer"
            style={{ color: 'var(--ink-muted)' }}
          >
            ✕
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            setNameInput(topic.name)
            setEditingName(true)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          style={{ color: 'var(--ink-primary)' }}
        >
          <PencilIcon className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
          <span>Renommer le sujet</span>
        </button>
      )}

      {/* Delete */}
      {confirmDelete ? (
        <div
          className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs"
          style={{
            borderColor: 'var(--danger)',
            backgroundColor: 'var(--danger-soft)',
          }}
        >
          <span className="font-medium" style={{ color: 'var(--danger)' }}>
            Supprimer ?
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isAnyRefreshRunning}
              onClick={() => {
                void onDelete()
                onClose()
              }}
              className="rounded px-2 py-0.5 text-xs font-bold text-white disabled:opacity-45 cursor-pointer"
              style={{ backgroundColor: 'var(--danger)' }}
            >
              Confirmer
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="text-xs cursor-pointer"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Annuler
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={isAnyRefreshRunning}
          onClick={() => setConfirmDelete(true)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--danger-soft)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          style={{ color: 'var(--danger)' }}
        >
          <TrashIcon className="h-3.5 w-3.5" />
          <span>Supprimer le sujet</span>
        </button>
      )}
    </div>
  )
}
