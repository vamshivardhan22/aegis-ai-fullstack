"""Project-scoped dashboard and monitoring telemetry endpoints."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.core.security import get_current_user, require_role
from src.core.tenancy import require_project_access
from src.database.models import (
    Alert,
    AuditLog,
    Dataset,
    Metric,
    Model,
    Pipeline,
    PipelineStatus,
    Project,
    User,
    UserRole,
)
from src.database.repository import AuditLogRepository
from src.database.session import get_async_session

router = APIRouter()


def _pipeline_stages(pipeline: Pipeline) -> list[dict[str, str]]:
    checkpoint = pipeline.checkpoint_data or {}
    failed = pipeline.status == PipelineStatus.FAILED
    approval = pipeline.status == PipelineStatus.APPROVAL_REQUIRED
    decision = (checkpoint.get("human_decisions") or {}).get("latest", {}).get("decision")
    return [
        {
            "title": "Ingestion & Checksum",
            "status": "completed" if checkpoint.get("source_sha256") else ("failed" if failed else "pending"),
            "meta": "Source SHA-256 verified" if checkpoint.get("source_sha256") else (pipeline.current_state or "Queued"),
        },
        {
            "title": "Profile & Quality Gate",
            "status": "completed" if checkpoint.get("profile") else ("failed" if failed else "pending"),
            "meta": (
                f"{checkpoint['profile'].get('row_count', 0)} rows · score {checkpoint.get('quality_score', 0)}"
                if checkpoint.get("profile")
                else "Waiting"
            ),
        },
        {
            "title": "PII Scan & Transform",
            "status": "completed" if checkpoint.get("candidate_artifact") else ("failed" if failed else "pending"),
            "meta": (
                f"{len(checkpoint.get('pii_columns') or {})} sensitive columns masked"
                if checkpoint.get("candidate_artifact")
                else "Waiting"
            ),
        },
        {
            "title": "Human Approval Gate",
            "status": (
                "running"
                if approval
                else "completed"
                if decision == "approved"
                else "failed"
                if decision == "rejected"
                else "pending"
            ),
            "meta": (
                "Awaiting human review"
                if approval
                else f"Decision: {decision}"
                if decision
                else "Auto-approved (no PII)"
            ),
        },
        {
            "title": "Silver Publication & Lineage",
            "status": "completed" if pipeline.status == PipelineStatus.COMPLETED else ("failed" if failed else "pending"),
            "meta": (
                f"Published dataset {str(checkpoint.get('output_dataset_id', ''))[:8]}"
                if pipeline.status == PipelineStatus.COMPLETED
                else (pipeline.error_message or "Pending")
            ),
        },
    ]


@router.get("/dashboard")
async def dashboard_summary(
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Return project-scoped operational metrics, latest pipeline timeline, and recent activity."""
    from src.api.routers.agents import AGENT_TYPES

    pipeline_query = (
        select(Pipeline)
        .join(Project, Project.id == Pipeline.project_id)
        .options(selectinload(Pipeline.dataset))
        .order_by(Pipeline.created_at.desc())
    )
    dataset_query = select(Dataset).join(Project, Project.id == Dataset.project_id).where(Dataset.is_deleted.is_(False))
    model_query = (
        select(Model)
        .join(Dataset, Dataset.id == Model.dataset_id)
        .join(Project, Project.id == Dataset.project_id)
        .where(Dataset.is_deleted.is_(False))
    )
    audit_query = select(AuditLog).order_by(AuditLog.created_at.desc())

    if current_user.role != UserRole.ADMIN:
        pipeline_query = pipeline_query.where(Project.owner_id == current_user.id)
        dataset_query = dataset_query.where(Project.owner_id == current_user.id)
        model_query = model_query.where(Project.owner_id == current_user.id)
        audit_query = audit_query.where(AuditLog.user_id == current_user.id)

    pipelines = list((await session.execute(pipeline_query.limit(200))).scalars().all())
    datasets = list((await session.execute(dataset_query.limit(200))).scalars().all())
    models = list((await session.execute(model_query.limit(200))).scalars().all())
    audits = list((await session.execute(audit_query.limit(12))).scalars().all())

    completed = sum(1 for p in pipelines if p.status == PipelineStatus.COMPLETED)
    failed = sum(1 for p in pipelines if p.status == PipelineStatus.FAILED)
    pending_approvals = sum(1 for p in pipelines if p.status == PipelineStatus.APPROVAL_REQUIRED)
    running = sum(1 for p in pipelines if p.status in {PipelineStatus.RUNNING, PipelineStatus.PENDING, PipelineStatus.PLANNING})
    finished = completed + failed
    success_rate = round((completed / finished) * 100.0, 1) if finished else 100.0

    latest = pipelines[0] if pipelines else None
    timeline = _pipeline_stages(latest) if latest is not None else []

    return {
        "counts": {
            "active_agents": len(AGENT_TYPES),
            "total_pipelines": len(pipelines),
            "completed_pipelines": completed,
            "running_pipelines": running,
            "pending_approvals": pending_approvals,
            "failed_pipelines": failed,
            "success_rate": success_rate,
            "datasets": len(datasets),
            "models": len(models),
        },
        "latest_pipeline": (
            {
                "id": latest.id,
                "name": latest.name,
                "status": latest.status.value,
                "stages": timeline,
            }
            if latest is not None
            else None
        ),
        "recent_activity": [
            {
                "id": entry.id,
                "action": entry.action,
                "resource_type": entry.resource_type,
                "resource_id": entry.resource_id,
                "rationale": entry.rationale or entry.action,
                "created_at": entry.created_at.isoformat() if entry.created_at else None,
            }
            for entry in audits
        ],
    }


@router.get("/monitoring")
async def monitoring_summary(
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Return project-scoped metrics series and active/acknowledged alerts."""
    metric_query = select(Metric).outerjoin(Pipeline, Pipeline.id == Metric.pipeline_id).outerjoin(Project, Project.id == Pipeline.project_id)
    alert_query = select(Alert).outerjoin(Pipeline, Pipeline.id == Alert.pipeline_id).outerjoin(Project, Project.id == Pipeline.project_id)

    if current_user.role != UserRole.ADMIN:
        metric_query = metric_query.where((Project.owner_id == current_user.id) | (Metric.pipeline_id.is_(None)))
        alert_query = alert_query.where((Project.owner_id == current_user.id) | (Alert.pipeline_id.is_(None)))

    metrics = list((await session.execute(metric_query.order_by(Metric.created_at.desc()).limit(200))).scalars().all())
    alerts = list((await session.execute(alert_query.order_by(Alert.created_at.desc()).limit(100))).scalars().all())

    latencies = [m.metric_value for m in metrics if m.metric_name in {"latency_ms", "pipeline_duration_ms"}]
    quality_scores = [m.metric_value for m in metrics if m.metric_name == "quality_score"]
    avg_latency = round(sum(latencies) / len(latencies), 1) if latencies else 0.0
    avg_quality = round((sum(quality_scores) / len(quality_scores)) * 100.0, 1) if quality_scores else 100.0
    open_alerts = sum(1 for a in alerts if not a.acknowledged)

    series = [
        {
            "label": m.created_at.strftime("%H:%M") if m.created_at else f"#{index + 1}",
            "metric_name": m.metric_name,
            "value": round(float(m.metric_value), 3),
        }
        for index, m in enumerate(reversed(metrics[:30]))
    ]

    return {
        "summary": {
            "avg_latency_ms": avg_latency,
            "avg_quality_percent": avg_quality,
            "total_metrics": len(metrics),
            "open_alerts": open_alerts,
        },
        "series": series,
        "alerts": [
            {
                "id": alert.id,
                "pipeline_id": alert.pipeline_id,
                "severity": alert.severity.value,
                "metric_name": alert.metric_name,
                "threshold": alert.threshold,
                "actual_value": alert.actual_value,
                "message": alert.message,
                "acknowledged": alert.acknowledged,
                "created_at": alert.created_at.isoformat() if alert.created_at else None,
            }
            for alert in alerts
        ],
    }


@router.post("/alerts/{alert_id}/ack")
async def acknowledge_alert(
    alert_id: str,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.DATA_ENGINEER)),
) -> dict[str, Any]:
    """Acknowledge a monitoring alert after checking project access."""
    alert = await session.get(Alert, alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail="Alert not found")
    if alert.pipeline_id:
        pipeline = await session.get(Pipeline, alert.pipeline_id)
        if pipeline is not None:
            await require_project_access(session, current_user, pipeline.project_id)
    alert.acknowledged = True
    alert.acknowledged_by = current_user.id
    alert.acknowledged_at = datetime.now(UTC)
    await session.commit()
    await AuditLogRepository(session).log_action(
        action="ALERT_ACKNOWLEDGED",
        resource_type="alert",
        resource_id=alert.id,
        user_id=current_user.id,
        before_json={"acknowledged": False},
        after_json={"acknowledged": True},
        rationale=f"Acknowledged alert {alert.metric_name}",
        confidence=1.0,
    )
    return {"id": alert.id, "acknowledged": True}
