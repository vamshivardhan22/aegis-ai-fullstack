"""Project-scoped chat API with persisted per-user history."""
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.agents.rag import RAGKnowledgeAgent
from src.core.security import get_current_user
from src.core.tenancy import require_project_access
from src.database.models import Alert, ChatMessage, Dataset, Model, Pipeline, Project, User, UserRole
from src.database.session import get_async_session
from src.llm.client import LLMClient
from src.storage import get_storage

router = APIRouter()


class ChatQuestion(BaseModel):
    """Chat question payload."""

    question: str = Field(min_length=1, max_length=4000)
    project_id: str | None = None


@router.post("/ask")
async def ask_chat(
    payload: ChatQuestion,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Answer from authorized facts and persist the resulting conversation turn."""
    effective_project_id = payload.project_id
    if effective_project_id:
        await require_project_access(session, current_user, effective_project_id)
    elif current_user.role != UserRole.ADMIN:
        owned = await session.execute(
            select(Project.id).where(Project.owner_id == current_user.id).order_by(Project.created_at.asc()).limit(2)
        )
        owned_ids = list(owned.scalars().all())
        if len(owned_ids) == 1:
            effective_project_id = owned_ids[0]
    scoped_payload = payload.model_copy(update={"project_id": effective_project_id})
    direct = await _answer_from_database(scoped_payload, session, current_user)
    if direct is not None:
        response = direct
    else:
        llm = LLMClient()
        try:
            agent = RAGKnowledgeAgent("rag", llm, session, get_storage())
            response = await agent.execute({
                "action": "query",
                "question": payload.question,
                "project_id": payload.project_id,
                "user_id": current_user.id,
            })
        finally:
            await llm.close()
    message = ChatMessage(
        user_id=current_user.id,
        project_id=effective_project_id,
        question=payload.question,
        response_json=response,
    )
    session.add(message)
    await session.commit()
    return response


@router.get("/history")
async def chat_history(
    project_id: str | None = None,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, list[dict[str, Any]]]:
    """Return this user's recent persisted chat turns, optionally for one authorized project."""
    if project_id:
        await require_project_access(session, current_user, project_id)
    query = select(ChatMessage).where(ChatMessage.user_id == current_user.id)
    if project_id:
        query = query.where(ChatMessage.project_id == project_id)
    result = await session.execute(query.order_by(ChatMessage.created_at.desc()).limit(50))
    messages = list(reversed(result.scalars().all()))
    return {"history": [
        {
            "question": message.question,
            "response": message.response_json,
            "project_id": message.project_id,
            "created_at": message.created_at.isoformat() if message.created_at else None,
        }
        for message in messages
    ]}


async def _answer_from_database(
    payload: ChatQuestion, session: AsyncSession, current_user: User
) -> dict[str, Any] | None:
    """Answer direct factual questions from project-scoped database records."""
    question = payload.question.lower()
    dataset_query = (
        select(Dataset)
        .join(Project, Project.id == Dataset.project_id)
        .where(Dataset.is_deleted.is_(False))
    )
    if current_user.role != UserRole.ADMIN:
        dataset_query = dataset_query.where(Project.owner_id == current_user.id)
    if payload.project_id:
        dataset_query = dataset_query.where(Dataset.project_id == payload.project_id)

    if "quality" in question:
        result = await session.execute(dataset_query.order_by(Dataset.created_at.desc()).limit(200))
        candidates = list(result.scalars().all())
        selected = next((item for item in candidates if item.name.lower() in question), None)
        if selected is None and len(candidates) == 1:
            selected = candidates[0]
        if selected is not None:
            score = selected.quality_score
            return {
                "answer": f"Dataset {selected.name} has quality score {score if score is not None else 'unknown'}.",
                "sources": [{"type": "dataset", "id": selected.id, "name": selected.name}],
                "confidence": 0.9,
            }
        if candidates:
            lines = [f"- {item.name}: quality={item.quality_score if item.quality_score is not None else 'unscored'}" for item in candidates[:8]]
            return {
                "answer": "Quality scores for your accessible datasets:\n" + "\n".join(lines),
                "sources": [{"type": "dataset", "id": item.id, "name": item.name} for item in candidates[:8]],
                "confidence": 0.85,
            }

    if "dataset" in question or "data" in question:
        result = await session.execute(dataset_query.order_by(Dataset.created_at.desc()).limit(20))
        candidates = list(result.scalars().all())
        if not candidates:
            return {
                "answer": "No datasets are uploaded in your accessible projects yet. Go to Upload to add a CSV or run the 1-click sample demo.",
                "sources": [],
                "confidence": 0.9,
            }
        lines = [
            f"- {item.name} ({item.row_count or 0} rows, {item.column_count or 0} cols, quality={item.quality_score if item.quality_score is not None else 'unscored'})"
            for item in candidates[:10]
        ]
        return {
            "answer": f"Available datasets ({len(candidates)}):\n" + "\n".join(lines),
            "sources": [{"type": "dataset", "id": item.id, "name": item.name} for item in candidates[:10]],
            "confidence": 0.95,
        }

    if "model" in question or "accuracy" in question:
        model_query = (
            select(Model)
            .join(Dataset, Dataset.id == Model.dataset_id)
            .join(Project, Project.id == Dataset.project_id)
            .where(Dataset.is_deleted.is_(False))
            .order_by(Model.created_at.desc())
        )
        if current_user.role != UserRole.ADMIN:
            model_query = model_query.where(Project.owner_id == current_user.id)
        if payload.project_id:
            model_query = model_query.where(Dataset.project_id == payload.project_id)
        models = list((await session.execute(model_query.limit(20))).scalars().all())
        if not models:
            return {
                "answer": "No trained models are registered yet. Visit Models or Agents to train a baseline scikit-learn model.",
                "sources": [],
                "confidence": 0.9,
            }
        lines = [
            f"- {m.name} ({m.algorithm}, active={m.is_active}, metrics={m.metrics_json or {}})"
            for m in models[:8]
        ]
        return {
            "answer": f"Registered models ({len(models)}):\n" + "\n".join(lines),
            "sources": [{"type": "model", "id": m.id, "name": m.name} for m in models[:8]],
            "confidence": 0.95,
        }

    if "alert" in question or "pii" in question:
        alert_query = (
            select(Alert)
            .outerjoin(Pipeline, Pipeline.id == Alert.pipeline_id)
            .outerjoin(Project, Project.id == Pipeline.project_id)
            .order_by(Alert.created_at.desc())
        )
        if current_user.role != UserRole.ADMIN:
            alert_query = alert_query.where((Project.owner_id == current_user.id) | (Alert.pipeline_id.is_(None)))
        alerts = list((await session.execute(alert_query.limit(20))).scalars().all())
        if not alerts:
            return {"answer": "No governance or monitoring alerts have been recorded.", "sources": [], "confidence": 0.9}
        open_count = sum(1 for a in alerts if not a.acknowledged)
        lines = [f"- [{a.severity.value}] {a.metric_name}: {a.message or ''} (acknowledged={a.acknowledged})" for a in alerts[:8]]
        return {
            "answer": f"Alerts ({open_count} open / {len(alerts)} total):\n" + "\n".join(lines),
            "sources": [{"type": "alert", "id": a.id, "name": a.metric_name} for a in alerts[:8]],
            "confidence": 0.95,
        }

    if "pipeline" in question:
        query = select(Pipeline).join(Project, Project.id == Pipeline.project_id).order_by(Pipeline.created_at.desc())
        if current_user.role != UserRole.ADMIN:
            query = query.where(Project.owner_id == current_user.id)
        if payload.project_id:
            query = query.where(Pipeline.project_id == payload.project_id)
        result = await session.execute(query.limit(20))
        candidates = list(result.scalars().all())
        selected = next((item for item in candidates if item.name.lower() in question or item.id.lower() in question), None)
        if selected is None and candidates:
            selected = candidates[0]
        if selected is None:
            return {
                "answer": "No pipelines have been run yet. Upload a CSV to start a governed pipeline.",
                "sources": [],
                "confidence": 0.9,
            }
        answer = selected.error_message or f"Latest pipeline {selected.name} ({selected.id[:8]}) is {selected.status.value} at stage {selected.current_state}."
        return {
            "answer": answer,
            "sources": [{"type": "pipeline", "id": selected.id, "name": selected.name}],
            "confidence": 0.9,
        }
    return None
