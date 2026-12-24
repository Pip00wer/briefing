import { useEffect, useRef, useState } from 'react'
import type { ThemeDetailRead } from '../types/api'
import { CloseIcon, GlobeIcon, MenuIcon, PencilIcon, TrashIcon } from './Icons'

interface ThemeConfigPopoverProps {
  open: boolean
  onClose: () => void
  theme: ThemeDetailRead
  updatingMeta: boolean
  isAnyRefreshRunning: boolean
  copiedPublicUrl: boolean
  hasPrivateSubtopics: boolean
  onRename: (newName: string) => Promise<void>
  onTogglePublic: (applyToSubtopics: boolean) => Promise<void>
  onOpenPublicThemeSlug?: (slug: string) => void
  onCopyPublicUrl: () => void
  onOpenOrganizer?: () => void
  onDelete: (deleteSubtopics: boolean) => Promise<void>
}

export function ThemeConfigPopover({
  open,
  onClose,
  theme,
  updatingMeta,
  isAnyRefreshRunning,
  copiedPublicUrl,
  hasPrivateSubtopics,
  onRename,
  onTogglePublic,
  onOpenPublicThemeSlug,
  onCopyPublicUrl,
  onOpenOrganizer,
  onDelete,
}: ThemeConfigPopoverProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState(theme.name)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    setEditingName(false)
    setNameInput(theme.name)
    setConfirmDelete(false)
  }, [theme.id, theme.name, open])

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

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = nameInput.trim()
    if (!trimmed) return
    await onRename(trimmed)
    setEditingName(false)
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Paramètres du thème"
      data-modal-open="true"
      className="kiosque-pop absolute top-11 right-0 z-40 w-[300px] max-w-[calc(100vw-2rem)] rounded-xl border p-4"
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
          Paramètres du thème
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer les paramètres"
          className="rounded p-1 transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          style={{ color: 'var(--ink-muted)' }}
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="space-y-2.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: 'var(--ink-secondary)' }}>Visibilité</span>
          <button
            type="button"
            disabled={updatingMeta}
            onClick={() => void onTogglePublic(false)}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
            style={{
              borderColor: theme.is_public ? 'var(--accent)' : 'var(--border-strong)',
              backgroundColor: theme.is_public ? 'var(--accent-soft)' : 'var(--bg-paper)',
              color: theme.is_public ? 'var(--accent)' : 'var(--ink-secondary)',
            }}
          >
            <GlobeIcon className="h-3 w-3" />
            <span>{theme.is_public ? 'Public' : 'Privé'}</span>
          </button>
        </div>

        {theme.is_public && (
          <div
            className="space-y-1.5 rounded-lg border px-2.5 py-2 text-[11px]"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-paper)',
              color: 'var(--ink-muted)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              {onOpenPublicThemeSlug && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenPublicThemeSlug(theme.slug)
                  }}
                  className="truncate font-mono underline underline-offset-4 hover:text-[var(--accent)] cursor-pointer"
                >
                  /p/theme/{theme.slug}
                </button>
              )}
              <button
                type="button"
                onClick={onCopyPublicUrl}
                className="shrink-0 font-medium hover:text-[var(--accent)] cursor-pointer"
                style={{ color: 'var(--ink-primary)' }}
              >
                {copiedPublicUrl ? 'Copié ✓' : 'Copier'}
              </button>
            </div>

            {hasPrivateSubtopics && (
              <button
                type="button"
                disabled={updatingMeta}
                onClick={() => void onTogglePublic(true)}
                className="block w-full pt-1 text-left font-medium underline underline-offset-4 cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                Rendre toutes les rubriques publiques
              </button>
            )}
          </div>
        )}
      </div>

      <div className="my-3 h-px" style={{ backgroundColor: 'var(--border-rule)' }} />

      {onOpenOrganizer && (
        <button
          type="button"
          onClick={() => {
            onClose()
            onOpenOrganizer()
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          style={{ color: 'var(--ink-primary)' }}
        >
          <MenuIcon className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
          <span>Réorganiser (Sommaire)</span>
        </button>
      )}

      {editingName ? (
        <form onSubmit={handleRenameSubmit} className="my-1.5 flex items-center gap-1.5">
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
            disabled={updatingMeta}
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
            setNameInput(theme.name)
            setEditingName(true)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          style={{ color: 'var(--ink-primary)' }}
        >
          <PencilIcon className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
          <span>Renommer le thème</span>
        </button>
      )}

      {confirmDelete ? (
        <div
          className="mt-2 space-y-2 rounded-lg border p-2.5 text-xs"
          style={{
            borderColor: 'var(--danger)',
            backgroundColor: 'var(--danger-soft)',
          }}
        >
          <div className="font-medium" style={{ color: 'var(--danger)' }}>
            Supprimer « {theme.name} » ?
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={isAnyRefreshRunning || updatingMeta}
              onClick={() => {
                void onDelete(false)
                onClose()
              }}
              className="rounded border px-2 py-1 text-[11px] font-medium disabled:opacity-45 cursor-pointer"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-primary)',
              }}
            >
              Détacher les rubriques
            </button>
            {theme.sections.length > 0 && (
              <button
                type="button"
                disabled={isAnyRefreshRunning || updatingMeta}
                onClick={() => {
                  void onDelete(true)
                  onClose()
                }}
                className="rounded px-2 py-1 text-[11px] font-bold text-white disabled:opacity-45 cursor-pointer"
                style={{ backgroundColor: 'var(--danger)' }}
              >
                Tout supprimer
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="ml-auto text-[11px] cursor-pointer"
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
          <span>Supprimer le thème</span>
        </button>
      )}
    </div>
  )
}
