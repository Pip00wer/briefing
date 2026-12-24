import { useEffect, type ReactNode } from 'react'
import { CloseIcon } from './Icons'

interface SlideOverDrawerProps {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string
  side?: 'left' | 'right'
  widthClass?: string
  children: ReactNode
}

export function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  side = 'right',
  widthClass = 'max-w-lg',
  children,
}: SlideOverDrawerProps) {
  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const isLeft = side === 'left'

  return (
    <div
      className="fixed inset-0 z-50 flex"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-modal-open="true"
    >
      <div
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className={`relative z-10 flex h-full w-full flex-col border ${widthClass} ${
          isLeft
            ? 'mr-auto border-r kiosque-drawer-left'
            : 'ml-auto border-l kiosque-drawer-right'
        }`}
        style={{
          backgroundColor: 'var(--bg-paper)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--popover-shadow)',
        }}
      >
        <header
          className="flex shrink-0 items-center justify-between gap-3 border-b px-5 py-4"
          style={{
            backgroundColor: 'var(--bg-nav)',
            borderColor: 'var(--border-rule)',
          }}
        >
          <div className="min-w-0">
            <h2 className="font-display truncate text-lg font-bold tracking-tight">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={`Fermer ${title}`}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors hover:border-[var(--ink-primary)] cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-secondary)',
            }}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
      </div>
    </div>
  )
}
