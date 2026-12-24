import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  getModelsOverview,
  resetModelSelection,
  updateModelLimits,
  updateModelSelection,
} from '../lib/api'
import type { AIModelInfoRead, AIModelsOverviewRead } from '../types/api'
import { AlertTriangleIcon, RefreshIcon } from './Icons'

interface ModelsPanelProps {
  embedded?: boolean
  onClose: () => void
  onOverviewUpdated?: (overview: AIModelsOverviewRead) => void
}

const NUMBER_FORMATTER = new Intl.NumberFormat('fr-FR')

function formatCount(value: number): string {
  return NUMBER_FORMATTER.format(value)
}

function parseOptionalLimit(raw: string): { value: number | null; valid: boolean } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { value: null, valid: true }
  }
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, valid: false }
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { value: null, valid: false }
  }
  return { value: parsed, valid: true }
}

interface UsageGaugeProps {
  label: string
  used: number
  limit: number | null
}

function UsageGauge({ label, used, limit }: UsageGaugeProps) {
  const ratio = limit ? Math.min(100, Math.round((used / limit) * 100)) : null
  const isExceeded = limit !== null && used >= limit
  const isHigh = limit !== null && !isExceeded && used / limit >= 0.8

  const barColor = isExceeded
    ? '#b91c1c'
    : isHigh
      ? '#b45309'
      : 'var(--accent)'

  return (
    <div
      className="rounded-lg border px-3 py-2"
      style={{
        borderColor: 'var(--border-rule)',
        backgroundColor: 'var(--bg-paper)',
      }}
    >
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium" style={{ color: 'var(--ink-muted)' }}>
          {label}
        </span>
        <span
          className="font-mono font-medium"
          style={{ color: isExceeded ? '#b91c1c' : 'var(--ink-primary)' }}
        >
          {formatCount(used)}
          {limit !== null ? ` / ${formatCount(limit)}` : ''}
        </span>
      </div>

      {ratio !== null ? (
        <div
          className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${ratio}%`,
              backgroundColor: barColor,
            }}
          />
        </div>
      ) : (
        <p className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          Aucun plafond saisi
        </p>
      )}
    </div>
  )
}

function isModelAtOrAboveAnyLimit(model: AIModelInfoRead | undefined): boolean {
  if (!model) return false
  return (
    (model.rpm_limit !== null && model.usage.rpm_used >= model.rpm_limit) ||
    (model.tpm_limit !== null && model.usage.tpm_used >= model.tpm_limit) ||
    (model.rpd_limit !== null && model.usage.rpd_used >= model.rpd_limit)
  )
}

export function ModelsPanel({ embedded = false, onClose, onOverviewUpdated }: ModelsPanelProps) {
  const [overview, setOverview] = useState<AIModelsOverviewRead | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshingList, setRefreshingList] = useState(false)
  const [savingSelection, setSavingSelection] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  const [selectedPrimary, setSelectedPrimary] = useState('')
  const [selectedFallback, setSelectedFallback] = useState('')

  // Inline limit editor state
  const [editingModelId, setEditingModelId] = useState<string | null>(null)
  const [rpmInput, setRpmInput] = useState('')
  const [tpmInput, setTpmInput] = useState('')
  const [rpdInput, setRpdInput] = useState('')
  const [savingLimits, setSavingLimits] = useState(false)

  const applyOverview = useCallback(
    (data: AIModelsOverviewRead) => {
      setOverview(data)
      setSelectedPrimary(data.primary_model)
      setSelectedFallback(data.fallback_model ?? '')
      onOverviewUpdated?.(data)
    },
    [onOverviewUpdated],
  )

  const loadModels = useCallback(
    async (forceRefresh = false) => {
      setError(null)
      if (forceRefresh) {
        setRefreshingList(true)
      } else {
        setLoading(true)
      }
      try {
        const data = await getModelsOverview(forceRefresh)
        applyOverview(data)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Impossible de charger les modèles IA.')
      } finally {
        setLoading(false)
        setRefreshingList(false)
      }
    },
    [applyOverview],
  )

  useEffect(() => {
    void loadModels(false)
  }, [loadModels])

  const activePrimaryInfo = useMemo(
    () => overview?.models.find((m) => m.id === overview.primary_model),
    [overview],
  )

  const activePrimaryAtLimit = isModelAtOrAboveAnyLimit(activePrimaryInfo)

  const hasCustomOverride = Boolean(
    overview &&
      (overview.configured_primary_model !== null || overview.configured_fallback_model !== null),
  )

  const selectionDirty = Boolean(
    overview &&
      (selectedPrimary !== overview.primary_model ||
        selectedFallback !== (overview.fallback_model ?? '')),
  )

  const handleSaveSelection = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedPrimary) return
    setError(null)
    setFeedback(null)
    setSavingSelection(true)
    try {
      const normalizedFallback =
        selectedFallback && selectedFallback !== selectedPrimary ? selectedFallback : null
      const updated = await updateModelSelection({
        primary_model: selectedPrimary,
        fallback_model: normalizedFallback,
      })
      applyOverview(updated)
      setFeedback('Sélection de modèles enregistrée.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’enregistrer la sélection.')
    } finally {
      setSavingSelection(false)
    }
  }

  const handleResetSelection = async () => {
    setError(null)
    setFeedback(null)
    setSavingSelection(true)
    try {
      const updated = await resetModelSelection()
      applyOverview(updated)
      setFeedback('Sélection réinitialisée sur la configuration .env.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de réinitialiser la sélection.')
    } finally {
      setSavingSelection(false)
    }
  }

  const startEditingLimits = (model: AIModelInfoRead) => {
    setError(null)
    setFeedback(null)
    setEditingModelId(model.id)
    setRpmInput(model.rpm_limit !== null ? String(model.rpm_limit) : '')
    setTpmInput(model.tpm_limit !== null ? String(model.tpm_limit) : '')
    setRpdInput(model.rpd_limit !== null ? String(model.rpd_limit) : '')
  }

  const cancelEditingLimits = () => {
    setEditingModelId(null)
    setRpmInput('')
    setTpmInput('')
    setRpdInput('')
  }

  const handleSaveLimits = async (e: React.FormEvent, modelId: string) => {
    e.preventDefault()
    const rpm = parseOptionalLimit(rpmInput)
    const tpm = parseOptionalLimit(tpmInput)
    const rpd = parseOptionalLimit(rpdInput)
    if (!rpm.valid || !tpm.valid || !rpd.valid) {
      setError('Les plafonds RPM, TPM et RPD doivent être des entiers positifs (ou vides).')
      return
    }

    setError(null)
    setFeedback(null)
    setSavingLimits(true)
    try {
      const updated = await updateModelLimits(modelId, {
        rpm_limit: rpm.value,
        tpm_limit: tpm.value,
        rpd_limit: rpd.value,
      })
      applyOverview(updated)
      setEditingModelId(null)
      setFeedback(`Plafonds mis à jour pour ${modelId}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’enregistrer les plafonds.')
    } finally {
      setSavingLimits(false)
    }
  }

  const handleClearLimits = async (modelId: string) => {
    setError(null)
    setFeedback(null)
    setSavingLimits(true)
    try {
      const updated = await updateModelLimits(modelId, {
        rpm_limit: null,
        tpm_limit: null,
        rpd_limit: null,
      })
      applyOverview(updated)
      setEditingModelId(null)
      setFeedback(`Plafonds effacés pour ${modelId}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’effacer les plafonds.')
    } finally {
      setSavingLimits(false)
    }
  }

  const sourceLabel =
    overview?.list_source === 'api'
      ? 'Liste actualisée via l’API Gemini'
      : overview?.list_source === 'cache'
        ? 'Liste issue du cache API récent'
        : 'Liste de repli (.env / base locale)'

  return (
    <section aria-label="Modèles IA et consommation">
      <div
        className={`mb-5 flex flex-wrap items-center justify-between gap-3 ${
          embedded ? '' : 'border-b pb-4'
        }`}
        style={embedded ? undefined : { borderColor: 'var(--border-rule)' }}
      >
        {!embedded ? (
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Modèles IA &amp; Quotas
            </h1>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Modèles Gemini disponibles via votre clé API · Suivi local RPM / TPM / RPD
            </p>
          </div>
        ) : (
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Modèles Gemini disponibles · Suivi local RPM / TPM / RPD
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadModels(true)}
            disabled={loading || refreshingList}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity disabled:opacity-50 cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--ink-primary)',
            }}
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${refreshingList ? 'animate-spin' : ''}`} />
            <span>{refreshingList ? 'Actualisation…' : 'Actualiser la liste'}</span>
          </button>

          {!embedded && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-3.5 py-1.5 text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-secondary)',
              }}
            >
              Retour aux briefings
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          className="mb-4 rounded-xl border px-4 py-3 text-sm"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          {error}
        </div>
      )}

      {feedback && (
        <div
          className="mb-4 rounded-xl border px-4 py-2.5 text-xs font-medium"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-subtle)',
            color: 'var(--ink-primary)',
          }}
        >
          {feedback}
        </div>
      )}

      {loading && !overview ? (
        <div
          className="rounded-xl border p-6 text-sm"
          style={{
            borderColor: 'var(--border-rule)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Interrogation de l’API Gemini pour lister vos modèles disponibles…
        </div>
      ) : overview ? (
        <div className="space-y-6">
          {overview.notice && (
            <div
              className="flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs"
              style={{
                borderColor: 'var(--border-rule)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
              <span>{overview.notice}</span>
            </div>
          )}

          {activePrimaryAtLimit && (
            <div
              className="flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs"
              style={{
                borderColor: 'var(--accent)',
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Le modèle principal <strong>{overview.primary_model}</strong> a atteint au moins un
                des plafonds locaux configurés (affichage informatif : les appels restent autorisés
                et basculeront sur le modèle de secours uniquement si Google renvoie 429/503).
              </span>
            </div>
          )}

          {/* Global Selection Card */}
          <form
            onSubmit={handleSaveSelection}
            className="rounded-xl border p-5"
            style={{
              borderColor: 'var(--border-rule)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-editorial text-lg font-semibold">
                  Sélection active (synthèse &amp; découverte)
                </h2>
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {sourceLabel} · Défaut .env : <code className="font-mono">{overview.env_primary_model}</code>
                  {overview.env_fallback_model ? (
                    <>
                      {' '}
                      / fallback <code className="font-mono">{overview.env_fallback_model}</code>
                    </>
                  ) : null}
                </p>
              </div>

              {hasCustomOverride && (
                <button
                  type="button"
                  onClick={handleResetSelection}
                  disabled={savingSelection}
                  className="rounded-lg border px-2.5 py-1 text-xs font-medium disabled:opacity-50 cursor-pointer"
                  style={{
                    borderColor: 'var(--border-rule)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  Réinitialiser (.env)
                </button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label
                  htmlFor="ai-primary-model"
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Modèle principal
                </label>
                <select
                  id="ai-primary-model"
                  value={selectedPrimary}
                  onChange={(e) => {
                    const nextPrimary = e.target.value
                    setSelectedPrimary(nextPrimary)
                    if (selectedFallback === nextPrimary) {
                      setSelectedFallback('')
                    }
                  }}
                  className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-paper)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  {overview.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.display_name} ({m.id})
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-5">
                <label
                  htmlFor="ai-fallback-model"
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Modèle de secours (fallback sur 503 / 429)
                </label>
                <select
                  id="ai-fallback-model"
                  value={selectedFallback}
                  onChange={(e) => setSelectedFallback(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                  style={{
                    borderColor: 'var(--border-rule)',
                    backgroundColor: 'var(--bg-paper)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <option value="">Aucun modèle de secours</option>
                  {overview.models
                    .filter((m) => m.id !== selectedPrimary)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.display_name} ({m.id})
                      </option>
                    ))}
                </select>
              </div>

              <div className="flex items-end sm:col-span-2">
                <button
                  type="submit"
                  disabled={savingSelection || !selectionDirty}
                  className="kiosque-cta w-full rounded-lg px-3 py-2 text-xs font-bold disabled:opacity-45 cursor-pointer"
                >
                  {savingSelection ? 'Enreg…' : 'Enregistrer'}
                </button>
              </div>
            </div>
          </form>

          {/* Models & Consumption List */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-editorial text-lg font-semibold">
                Modèles compatibles ({overview.models.length})
              </h2>
              <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                RPD réinitialisé à minuit heure du Pacifique (US)
              </span>
            </div>

            {overview.models.map((model) => {
              const isPrimary = model.id === overview.primary_model
              const isFallback = model.id === overview.fallback_model
              const isEditing = editingModelId === model.id

              return (
                <article
                  key={model.id}
                  className="rounded-xl border p-4"
                  style={{
                    borderColor: isPrimary ? 'var(--accent)' : 'var(--border-rule)',
                    backgroundColor: 'var(--bg-surface)',
                  }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold">{model.display_name}</h3>
                        <code
                          className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          {model.id}
                        </code>
                        {isPrimary && (
                          <span
                            className="rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
                            style={{
                              backgroundColor: 'var(--accent-acid)',
                              color: 'var(--accent-acid-ink)',
                            }}
                          >
                            Principal
                          </span>
                        )}
                        {isFallback && (
                          <span
                            className="rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              color: 'var(--accent)',
                            }}
                          >
                            Secours
                          </span>
                        )}
                        {model.thinking_supported && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider"
                            style={{
                              backgroundColor: 'var(--bg-subtle)',
                              color: 'var(--ink-muted)',
                            }}
                          >
                            Thinking
                          </span>
                        )}
                        {!model.from_api && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: 'var(--bg-subtle)',
                              color: 'var(--ink-muted)',
                            }}
                          >
                            Hors liste API
                          </span>
                        )}
                      </div>

                      {model.description && (
                        <p
                          className="mt-1 line-clamp-2 text-xs leading-relaxed"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {model.description}
                        </p>
                      )}

                      <div
                        className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {model.input_token_limit !== null && (
                          <span>Entrée max : {formatCount(model.input_token_limit)} tok</span>
                        )}
                        {model.output_token_limit !== null && (
                          <span>Sortie max : {formatCount(model.output_token_limit)} tok</span>
                        )}
                        <span>
                          24 h : {formatCount(model.usage.total_requests_24h)} req ·{' '}
                          {formatCount(model.usage.total_tokens_24h)} tok ·{' '}
                          {formatCount(model.usage.ok_24h)} OK
                          {model.usage.unavailable_24h > 0
                            ? ` · ${formatCount(model.usage.unavailable_24h)}× 503`
                            : ''}
                          {model.usage.rate_limited_24h > 0
                            ? ` · ${formatCount(model.usage.rate_limited_24h)}× 429`
                            : ''}
                          {model.usage.error_24h > 0
                            ? ` · ${formatCount(model.usage.error_24h)} err`
                            : ''}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        isEditing ? cancelEditingLimits() : startEditingLimits(model)
                      }
                      className="shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-paper)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {isEditing ? 'Fermer' : 'Plafonds'}
                    </button>
                  </div>

                  <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
                    <UsageGauge label="RPM (60 s)" used={model.usage.rpm_used} limit={model.rpm_limit} />
                    <UsageGauge label="TPM (60 s)" used={model.usage.tpm_used} limit={model.tpm_limit} />
                    <UsageGauge label="RPD (jour US)" used={model.usage.rpd_used} limit={model.rpd_limit} />
                  </div>

                  {isEditing && (
                    <form
                      onSubmit={(e) => void handleSaveLimits(e, model.id)}
                      className="mt-3 grid gap-2.5 rounded-lg border p-3 sm:grid-cols-12"
                      style={{
                        borderColor: 'var(--border-rule)',
                        backgroundColor: 'var(--bg-paper)',
                      }}
                    >
                      <div className="sm:col-span-3">
                        <label
                          className="mb-1 block text-[11px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Plafond RPM
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={rpmInput}
                          onChange={(e) => setRpmInput(e.target.value)}
                          placeholder="Illimité"
                          className="w-full rounded-md border px-2.5 py-1.5 text-xs outline-none"
                          style={{
                            borderColor: 'var(--border-rule)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--ink-primary)',
                          }}
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label
                          className="mb-1 block text-[11px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Plafond TPM
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={tpmInput}
                          onChange={(e) => setTpmInput(e.target.value)}
                          placeholder="Illimité"
                          className="w-full rounded-md border px-2.5 py-1.5 text-xs outline-none"
                          style={{
                            borderColor: 'var(--border-rule)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--ink-primary)',
                          }}
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label
                          className="mb-1 block text-[11px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Plafond RPD
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={rpdInput}
                          onChange={(e) => setRpdInput(e.target.value)}
                          placeholder="Illimité"
                          className="w-full rounded-md border px-2.5 py-1.5 text-xs outline-none"
                          style={{
                            borderColor: 'var(--border-rule)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--ink-primary)',
                          }}
                        />
                      </div>

                      <div className="flex items-end gap-2 sm:col-span-3">
                        <button
                          type="submit"
                          disabled={savingLimits}
                          className="kiosque-cta flex-1 rounded-md px-2.5 py-1.5 text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                          {savingLimits ? 'Enreg…' : 'Sauver'}
                        </button>
                        <button
                          type="button"
                          disabled={savingLimits}
                          onClick={() => void handleClearLimits(model.id)}
                          className="rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer"
                          style={{
                            borderColor: 'var(--border-rule)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          Vider
                        </button>
                      </div>
                    </form>
                  )}
                </article>
              )
            })}
          </div>
        </div>
      ) : null}
    </section>
  )
}
