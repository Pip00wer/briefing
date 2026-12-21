"""Routes for dynamic Gemini model discovery, global selection, and manual limits."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, status
from sqlmodel import Session

from app.database import EngineDep
from app.models import AIModelLimit, AISettings, utcnow
from app.schemas import (
    AIModelLimitsPayload,
    AIModelSelectionPayload,
    AIModelsOverviewRead,
    validate_model_id_value,
)
from app.services import ai_models, summarizer

router = APIRouter(prefix="/models", tags=["models"])


async def _load_overview(
    db_engine: EngineDep,
    *,
    force_refresh: bool = False,
) -> tuple[
    AIModelsOverviewRead,
    list[ai_models.DiscoveredModelMeta],
    str,
]:
    try:
        discovered, list_source, notice, fetched_at = await ai_models.fetch_available_models(
            force_refresh=force_refresh
        )
    except summarizer.SummarizerAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from None

    with Session(db_engine) as session:
        overview = ai_models.build_models_overview(
            session,
            discovered=discovered,
            list_source=list_source,
            notice=notice,
            fetched_at=fetched_at,
        )
    return overview, discovered, list_source


@router.get("", response_model=AIModelsOverviewRead)
async def get_models_overview(
    db_engine: EngineDep,
    refresh: bool = Query(default=False),
) -> AIModelsOverviewRead:
    """List Gemini models accessible via the API key along with local limits and usage."""
    overview, _, _ = await _load_overview(db_engine, force_refresh=refresh)
    return overview


@router.put("/selection", response_model=AIModelsOverviewRead)
async def update_model_selection(
    payload: AIModelSelectionPayload,
    db_engine: EngineDep,
) -> AIModelsOverviewRead:
    """Persist the global primary and fallback Gemini models in SQLite."""
    try:
        discovered, list_source, notice, fetched_at = await ai_models.fetch_available_models()
    except summarizer.SummarizerAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from None

    allowed_ids = {item.id for item in discovered}
    with Session(db_engine) as session:
        current = ai_models.get_effective_model_selection(session)
        allowed_ids.add(current.env_primary_model)
        if current.env_fallback_model:
            allowed_ids.add(current.env_fallback_model)

        effective_primary = payload.primary_model or current.env_primary_model
        effective_fallback = payload.fallback_model

        if list_source != "fallback":
            if effective_primary not in allowed_ids:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Modèle principal inconnu ou inaccessible : {effective_primary}",
                )
            if effective_fallback is not None and effective_fallback not in allowed_ids:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Modèle de secours inconnu ou inaccessible : {effective_fallback}",
                )

        if effective_fallback == effective_primary:
            effective_fallback = None

        row = session.get(AISettings, 1)
        if row is None:
            row = AISettings(
                id=1,
                primary_model=effective_primary,
                fallback_model=effective_fallback,
                updated_at=utcnow(),
            )
        else:
            row.primary_model = effective_primary
            row.fallback_model = effective_fallback
            row.updated_at = utcnow()
        session.add(row)
        session.commit()

        return ai_models.build_models_overview(
            session,
            discovered=discovered,
            list_source=list_source,
            notice=notice,
            fetched_at=fetched_at,
        )


@router.delete("/selection", response_model=AIModelsOverviewRead)
async def reset_model_selection(db_engine: EngineDep) -> AIModelsOverviewRead:
    """Clear any UI model override and revert to .env defaults."""
    try:
        discovered, list_source, notice, fetched_at = await ai_models.fetch_available_models()
    except summarizer.SummarizerAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from None

    with Session(db_engine) as session:
        row = session.get(AISettings, 1)
        if row is not None:
            session.delete(row)
            session.commit()
        return ai_models.build_models_overview(
            session,
            discovered=discovered,
            list_source=list_source,
            notice=notice,
            fetched_at=fetched_at,
        )


@router.put("/{model_id}/limits", response_model=AIModelsOverviewRead)
async def update_model_limits(
    model_id: str,
    payload: AIModelLimitsPayload,
    db_engine: EngineDep,
) -> AIModelsOverviewRead:
    """Set or clear optional manual RPM/TPM/RPD ceilings for a model."""
    try:
        normalized_id = validate_model_id_value(model_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from None

    if normalized_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Identifiant de modèle invalide.",
        )

    try:
        discovered, list_source, notice, fetched_at = await ai_models.fetch_available_models()
    except summarizer.SummarizerAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from None

    with Session(db_engine) as session:
        current = ai_models.get_effective_model_selection(session)
        known_ids = {item.id for item in discovered} | {
            current.primary_model,
            current.env_primary_model,
        }
        if current.fallback_model:
            known_ids.add(current.fallback_model)
        if current.env_fallback_model:
            known_ids.add(current.env_fallback_model)
        existing_limit = session.get(AIModelLimit, normalized_id)
        if existing_limit is not None:
            known_ids.add(normalized_id)

        if list_source != "fallback" and normalized_id not in known_ids:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Modèle introuvable : {normalized_id}",
            )

        if (
            payload.rpm_limit is None
            and payload.tpm_limit is None
            and payload.rpd_limit is None
        ):
            if existing_limit is not None:
                session.delete(existing_limit)
        else:
            if existing_limit is None:
                existing_limit = AIModelLimit(
                    model_name=normalized_id,
                    rpm_limit=payload.rpm_limit,
                    tpm_limit=payload.tpm_limit,
                    rpd_limit=payload.rpd_limit,
                    updated_at=utcnow(),
                )
            else:
                existing_limit.rpm_limit = payload.rpm_limit
                existing_limit.tpm_limit = payload.tpm_limit
                existing_limit.rpd_limit = payload.rpd_limit
                existing_limit.updated_at = utcnow()
            session.add(existing_limit)
        session.commit()

        return ai_models.build_models_overview(
            session,
            discovered=discovered,
            list_source=list_source,
            notice=notice,
            fetched_at=fetched_at,
        )
