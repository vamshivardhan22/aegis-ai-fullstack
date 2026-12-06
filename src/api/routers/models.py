"""Project-scoped model registry and artifact download endpoints."""
from __future__ import annotations

import hashlib
import io
import re
import zipfile
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.agents.deploy import DeployAgent
from src.core.security import get_current_user, require_role
from src.core.tenancy import require_project_access
from src.database.models import Dataset, Model, ModelStatus, Project, User, UserRole
from src.database.repository import AuditLogRepository
from src.database.session import get_async_session
from src.llm.client import LLMClient
from src.storage import get_storage

router = APIRouter()


def _serialize(model: Model) -> dict[str, Any]:
    dataset = model.dataset
    return {
        "id": model.id,
        "name": model.name,
        "algorithm": model.algorithm,
        "problem_type": model.problem_type,
        "status": model.status.value,
        "is_active": model.is_active,
        "metrics": model.metrics_json or {},
        "parameters": model.parameters_json or {},
        "artifact_available": bool(model.artifact_path),
        "dataset_id": model.dataset_id,
        "dataset_name": dataset.name if dataset else None,
        "project_id": dataset.project_id if dataset else None,
        "created_at": model.created_at.isoformat() if model.created_at else None,
    }


@router.get("/")
async def list_models(
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, list[dict[str, Any]]]:
    """List models only from projects the current user can access."""
    query = (
        select(Model)
        .join(Dataset, Dataset.id == Model.dataset_id)
        .join(Project, Project.id == Dataset.project_id)
        .options(selectinload(Model.dataset))
        .where(Dataset.is_deleted.is_(False))
    )
    if current_user.role != UserRole.ADMIN:
        query = query.where(Project.owner_id == current_user.id)
    result = await session.execute(query.order_by(Model.created_at.desc()).limit(200))
    return {"models": [_serialize(model) for model in result.scalars().all()]}


@router.get("/{model_id}")
async def get_model(
    model_id: str,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Return model metadata after checking the source dataset's project."""
    result = await session.execute(
        select(Model).options(selectinload(Model.dataset)).where(Model.id == model_id)
    )
    model = result.scalar_one_or_none()
    if model is None or model.dataset is None or model.dataset.is_deleted:
        raise HTTPException(status_code=404, detail="Model not found")
    await require_project_access(session, current_user, model.dataset.project_id)
    return _serialize(model)


@router.get("/{model_id}/download")
async def download_model(
    model_id: str,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> Response:
    """Download a registered model artifact without deserializing it on the server."""
    result = await session.execute(
        select(Model).options(selectinload(Model.dataset)).where(Model.id == model_id)
    )
    model = result.scalar_one_or_none()
    if model is None or model.dataset is None or model.dataset.is_deleted or not model.artifact_path:
        raise HTTPException(status_code=404, detail="Model artifact not found")
    await require_project_access(session, current_user, model.dataset.project_id)
    data = await get_storage().read(model.artifact_path)
    digest = hashlib.sha256(data).hexdigest()
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", model.name)[:100] or "model"
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}.joblib"',
            "X-Content-SHA256": digest,
        },
    )


@router.post("/{model_id}/promote")
async def promote_model(
    model_id: str,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.DATA_ENGINEER)),
) -> dict[str, Any]:
    """Promote a staging model to active status for its dataset."""
    result = await session.execute(
        select(Model).options(selectinload(Model.dataset)).where(Model.id == model_id)
    )
    model = result.scalar_one_or_none()
    if model is None or model.dataset is None or model.dataset.is_deleted:
        raise HTTPException(status_code=404, detail="Model not found")
    await require_project_access(session, current_user, model.dataset.project_id)

    siblings = await session.execute(select(Model).where(Model.dataset_id == model.dataset_id, Model.id != model.id))
    for sibling in siblings.scalars().all():
        sibling.is_active = False

    model.is_active = True
    model.status = ModelStatus.PRODUCTION
    await session.commit()
    await AuditLogRepository(session).log_action(
        action="MODEL_PROMOTED",
        resource_type="model",
        resource_id=model.id,
        user_id=current_user.id,
        before_json={"is_active": False},
        after_json={"is_active": True, "status": model.status.value},
        rationale=f"Promoted model {model.name} to active",
        confidence=1.0,
    )
    return _serialize(model)


@router.get("/{model_id}/deployment-package")
async def download_deployment_package(
    model_id: str,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.DATA_ENGINEER)),
) -> Response:
    """Generate (if needed) and download a self-contained FastAPI + Docker deployment zip."""
    result = await session.execute(
        select(Model).options(selectinload(Model.dataset)).where(Model.id == model_id)
    )
    model = result.scalar_one_or_none()
    if model is None or model.dataset is None or model.dataset.is_deleted or not model.artifact_path:
        raise HTTPException(status_code=404, detail="Model artifact not found")
    await require_project_access(session, current_user, model.dataset.project_id)

    params = model.parameters_json or {}
    llm = LLMClient()
    try:
        agent = DeployAgent("deploy", llm, session, get_storage())
        agent.current_user_id = current_user.id
        package_info = await agent.execute({
            "model_id": model.id,
            "model_artifact_path": model.artifact_path,
            "feature_columns": params.get("features", []),
            "target_column": params.get("target", "target"),
            "model_type": model.problem_type or "classification",
        })
    finally:
        await llm.close()

    storage = get_storage()
    zip_buffer = io.BytesIO()
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for arcname, key in (
            ("main.py", package_info["service_code_path"]),
            ("Dockerfile", package_info["dockerfile_path"]),
            ("requirements.txt", package_info["requirements_path"]),
            ("model.pkl", package_info["model_path"]),
        ):
            archive.writestr(arcname, await storage.read(key))
    payload = zip_buffer.getvalue()
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", model.name)[:80] or "model"
    return Response(
        content=payload,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}-deploy.zip"'},
    )
