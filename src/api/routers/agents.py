"""API routes for Aegis AI agents."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.agents.analytics import AnalyticsAgent
from src.agents.dataops import DatasetOperationAgent
from src.agents.deploy import DeployAgent
from src.agents.drift import DriftAgent
from src.agents.explain import ExplainAgent
from src.agents.monitor import MonitorAgent
from src.agents.pii import PIIDetectionAgent
from src.agents.transform import TransformAgent
from src.core.exceptions import AgentError, HumanApprovalRequired
from src.core.security import get_current_user, require_role
from src.core.tenancy import require_dataset_access, require_dataset_path_access, require_project_access
from src.database.models import AuditLog, Dataset, Model, User, UserRole
from src.database.session import get_async_session
from src.llm.client import LLMClient
from src.storage import get_storage

router = APIRouter()

AGENT_TYPES = {
    "ingestion": DatasetOperationAgent,
    "schema": DatasetOperationAgent,
    "quality": DatasetOperationAgent,
    "cleaning": DatasetOperationAgent,
    "features": DatasetOperationAgent,
    "ml": DatasetOperationAgent,
    "explain": ExplainAgent,
    "deploy": DeployAgent,
    "monitor": MonitorAgent,
    "drift": DriftAgent,
    "transform": TransformAgent,
    "pii": PIIDetectionAgent,
    "analytics": AnalyticsAgent,
}

AGENT_METADATA: dict[str, dict[str, str]] = {
    "ingestion": {"name": "Ingestion Sentinel", "category": "DataOps", "description": "Verify CSV artifact integrity, schema, and SHA-256 checksum."},
    "schema": {"name": "Schema Mapper", "category": "DataOps", "description": "Validate required columns and dtype contracts."},
    "quality": {"name": "Quality Guardian", "category": "DataOps", "description": "Profile nulls, duplicates, non-finite cells, and quality score."},
    "pii": {"name": "PII Shield", "category": "Governance", "description": "Scan full CSVs for emails, phones, cards, SSNs, and mask sensitive columns."},
    "cleaning": {"name": "Cleaning Agent", "category": "DataOps", "description": "Deduplicate and normalize non-sensitive or approved datasets into Silver."},
    "features": {"name": "Feature Smith", "category": "DataOps", "description": "Apply allow-listed numeric, string, and datetime feature derivations into Gold."},
    "transform": {"name": "Transform Planner", "category": "DataOps", "description": "Translate natural-language or declarative plans into lineage-tracked Silver datasets."},
    "ml": {"name": "Model Trainer", "category": "MLOps", "description": "Train and evaluate a scikit-learn Random Forest model and register it."},
    "explain": {"name": "SHAP Explainer", "category": "MLOps", "description": "Compute SHAP feature attributions and save explanation JSON."},
    "deploy": {"name": "Deploy Packager", "category": "MLOps", "description": "Generate a FastAPI inference service, Dockerfile, and pinned requirements."},
    "monitor": {"name": "Endpoint Monitor", "category": "MLOps", "description": "Probe deployed /health and /predict endpoints and record metrics & alerts."},
    "drift": {"name": "Drift Detector", "category": "MLOps", "description": "Calculate PSI & categorical divergence between baseline and current CSV snapshots."},
    "analytics": {"name": "BI Analytics", "category": "Analytics", "description": "Run read-only SQL queries, KPIs, and segmentation on Silver/Gold datasets."},
}


def get_llm_client() -> LLMClient:
    """Return an LLM client for request-scoped agent execution."""

    return LLMClient()


@router.get("/")
async def list_agents(
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """List available agent types alongside real execution telemetry from audit logs."""

    audit_query = select(AuditLog).order_by(AuditLog.created_at.desc()).limit(500)
    if current_user.role != UserRole.ADMIN:
        audit_query = audit_query.where(AuditLog.user_id == current_user.id)
    audits = list((await session.execute(audit_query)).scalars().all())

    action_to_agent = {
        "INGESTION_VERIFIED": "ingestion",
        "DATA_QUALITY_PROFILED": "quality",
        "PII_SCAN_COMPLETED": "pii",
        "PII_MASKED_DATASET_CREATED": "pii",
        "DERIVED_DATASET_CREATED": "cleaning",
        "DATA_TRANSFORMED": "transform",
        "MODEL_TRAINED": "ml",
        "MODEL_EXPLAINED": "explain",
        "DEPLOYMENT_PACKAGE_GENERATED": "deploy",
        "MONITORING_CHECK": "monitor",
        "DRIFT_CHECK": "drift",
        "ANALYTICS_QUERY": "analytics",
    }
    counts: dict[str, int] = {agent_type: 0 for agent_type in AGENT_TYPES}
    for entry in audits:
        mapped = action_to_agent.get(entry.action)
        if mapped:
            counts[mapped] = counts.get(mapped, 0) + 1

    agents = [
        {
            "type": agent_type,
            "name": AGENT_METADATA[agent_type]["name"],
            "category": AGENT_METADATA[agent_type]["category"],
            "description": AGENT_METADATA[agent_type]["description"],
            "status": "idle",
            "tasks": counts.get(agent_type, 0),
            "success": counts.get(agent_type, 0),
            "failed": 0,
        }
        for agent_type in sorted(AGENT_TYPES)
    ]
    return {"agent_types": sorted(AGENT_TYPES), "agents": agents}


@router.get("/{agent_type}/status")
async def agent_status(agent_type: str, current_user: User = Depends(get_current_user)) -> dict[str, str]:
    """Return basic agent availability."""

    del current_user
    if agent_type not in AGENT_TYPES:
        raise HTTPException(status_code=404, detail={"error": "Unknown agent type"})
    return {"agent_type": agent_type, "status": "available"}


async def _enrich_agent_context(
    agent_type: str,
    context: dict[str, Any],
    session: AsyncSession,
    current_user: User,
) -> dict[str, Any]:
    """Resolve convenient IDs (model_id, dataset_id) into authorized paths and metadata."""

    enriched = dict(context)
    model_id = enriched.get("model_id")
    dataset: Dataset | None = None

    if isinstance(model_id, str) and model_id:
        model_result = await session.execute(
            select(Model).options(selectinload(Model.dataset)).where(Model.id == model_id)
        )
        model = model_result.scalar_one_or_none()
        if model is None or model.dataset is None or model.dataset.is_deleted:
            raise HTTPException(status_code=404, detail="Model not found")
        await require_project_access(session, current_user, model.dataset.project_id)
        dataset = model.dataset
        params = model.parameters_json or {}
        enriched.setdefault("dataset_id", dataset.id)
        enriched.setdefault("model_artifact_path", model.artifact_path)
        enriched.setdefault("feature_columns", params.get("features", []))
        enriched.setdefault("target_column", params.get("target", "target"))
        enriched.setdefault("model_type", model.problem_type or "classification")
        sample_path = dataset.gold_path or dataset.silver_path or dataset.bronze_path
        if sample_path:
            enriched.setdefault("sample_data_path", sample_path)

    dataset_id = enriched.get("dataset_id") or enriched.get("source_dataset_id")
    if isinstance(dataset_id, str) and dataset_id:
        dataset = await require_dataset_access(session, current_user, dataset_id)
        default_path = dataset.gold_path or dataset.silver_path or dataset.bronze_path
        if agent_type == "transform":
            enriched.setdefault("source_dataset_id", dataset.id)
            if default_path:
                enriched.setdefault("source_data_path", default_path)
            enriched.setdefault("output_name", f"{dataset.name}_transformed")
        elif agent_type == "pii" and default_path:
            enriched.setdefault("data_sample_path", default_path)
        elif agent_type == "drift" and default_path:
            enriched.setdefault("baseline_data_path", default_path)
            if isinstance(enriched.get("current_dataset_id"), str) and enriched["current_dataset_id"]:
                current_ds = await require_dataset_access(session, current_user, enriched["current_dataset_id"])
                current_path = current_ds.gold_path or current_ds.silver_path or current_ds.bronze_path
                if current_path:
                    enriched.setdefault("current_data_path", current_path)
            else:
                enriched.setdefault("current_data_path", default_path)
            schema = dataset.schema_json or {}
            if "numerical_columns" not in enriched:
                enriched["numerical_columns"] = [
                    col for col, dtype in schema.items() if any(tok in str(dtype).lower() for tok in ("int", "float"))
                ]
            if "categorical_columns" not in enriched:
                enriched["categorical_columns"] = [
                    col for col, dtype in schema.items() if col not in enriched["numerical_columns"]
                ]
        elif agent_type == "analytics":
            enriched.setdefault("mode", "natural_language_query")
            enriched.setdefault("question", "Summarize top rows and totals")

    return enriched


@router.post("/{agent_type}/execute")
async def execute_agent(
    agent_type: str,
    request: Request,
    session: AsyncSession = Depends(get_async_session),
    current_user: User = Depends(require_role(UserRole.DATA_ENGINEER, UserRole.ADMIN)),
) -> dict[str, Any]:
    """Instantiate and execute an agent from a JSON context."""

    if agent_type not in AGENT_TYPES:
        raise HTTPException(status_code=404, detail={"error": "Unknown agent type"})
    context = await request.json()
    if not isinstance(context, dict):
        raise HTTPException(status_code=422, detail="Agent context must be a JSON object")
    dataset_id = context.get("dataset_id") or context.get("source_dataset_id")
    path_fields = ("data_sample_path", "source_data_path", "artifact")
    supplied_paths = [context[field] for field in path_fields if context.get(field)]
    if agent_type in {"ingestion", "schema", "quality", "cleaning", "features", "ml", "pii", "transform", "analytics"} and not dataset_id:
        raise HTTPException(status_code=422, detail="This agent requires an authorized dataset_id")
    if supplied_paths and not dataset_id:
        raise HTTPException(status_code=404, detail="Dataset artifact not found")
    if dataset_id:
        dataset_id = str(dataset_id)
        context["dataset_id"] = dataset_id
        if agent_type == "transform":
            context.setdefault("source_dataset_id", dataset_id)
        dataset = await require_dataset_access(session, current_user, dataset_id)
        if context.get("project_id") and context["project_id"] != dataset.project_id:
            raise HTTPException(status_code=404, detail="Dataset not found")
        for artifact_path in supplied_paths:
            await require_dataset_path_access(session, current_user, str(dataset_id), str(artifact_path))
    context = await _enrich_agent_context(agent_type, context, session, current_user)
    llm_client = get_llm_client()
    try:
        agent = AGENT_TYPES[agent_type](agent_type, llm_client, session, get_storage())
        agent.current_user_id = current_user.id
        return await agent.execute(context)
    except HumanApprovalRequired as exc:
        raise HTTPException(status_code=status.HTTP_202_ACCEPTED, detail=exc.to_dict()) from exc
    except AgentError as exc:
        raise HTTPException(status_code=500, detail=exc.to_dict()) from exc
    finally:
        await llm_client.close()
