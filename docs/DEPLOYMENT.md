# Deployment

Aegis AI can run locally with Python, as a full Docker Compose stack, or as a Kubernetes deployment. Local Python is best for quick development and verification. Docker Compose is best for realistic integration because it includes PostgreSQL, Redis, MinIO, MLflow, Prometheus, Grafana, Qdrant, Traefik, and the API. LLM calls use the configured LangChain provider; no local Ollama service is required. Kubernetes is best for production because it gives rolling deployment, probes, resource limits, horizontal autoscaling, secret management, ingress, and persistent volumes.

## Local Development

Create a virtual environment, install dependencies, and run verification:

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python scripts/verify_m5.py
```

SQLite and local storage are used by default for development. The deterministic CSV pipeline can run without an LLM key; LLM chat and embeddings require configured provider credentials. Development mode may use synthetic embeddings for tests, but production mode fails closed if Qdrant or the configured embedding provider is unavailable.

## Docker Compose

Start the full stack:

```bash
cp .env.example .env
docker compose up --build
```

The API listens on port 8000. Traefik listens on ports 80 and 443. PostgreSQL is on 5432, Redis on 6379, MinIO on 9000/9001, MLflow on 5000, Prometheus on 9090, Grafana on 3000, and Qdrant on 6333. The API container runs Alembic migrations at startup and then starts Uvicorn.

Useful checks:

```bash
curl http://localhost:8000/health
docker compose logs -f aegis-api
docker compose ps
```

## Kubernetes

The `k8s/` directory contains a base kustomization. Apply it with:

```bash
kubectl apply -k k8s/
kubectl -n aegis-ai get pods
```

Before production use, replace every `REPLACE_WITH_*` placeholder, set a unique JWT secret of at least 32 characters, use a real PostgreSQL URL and durable storage credentials, set a real provider key, and replace the example CORS domain. The API intentionally refuses to start with known development defaults. Never commit real secrets. Replace the secret template:

```bash
kubectl create secret generic aegis-secrets \
  --from-env-file=.env \
  -n aegis-ai \
  --dry-run=client -o yaml | kubectl apply -f -
```

The API deployment runs three replicas with CPU and memory requests and limits. Liveness and readiness probes target `/health`. The HPA scales from three to ten replicas at 70 percent CPU. PostgreSQL and MinIO use StatefulSets with persistent volume claims. Redis uses a Deployment. The ingress manifest uses the placeholder host `aegis.example.com` and expects a TLS secret named `aegis-tls`.

## Environment Variables

Important variables include `AEGIS_DB_URL`, `AEGIS_SECRET_KEY`, `AEGIS_STORAGE_BACKEND`, `AEGIS_MINIO_ENDPOINT`, MinIO credentials, `AEGIS_REDIS_URL`, `AEGIS_MLFLOW_TRACKING_URI`, `AEGIS_OLLAMA_URL`, `AEGIS_QDRANT_URL`, `AEGIS_LLM_MODEL`, `AEGIS_EMBEDDING_MODEL`, and token expiry settings. Secrets should never be placed in ConfigMaps. Use Kubernetes Secrets, GitHub Actions Secrets, or a managed secret store.

## Backup and Restore

Back up PostgreSQL with `pg_dump` or a managed database snapshot. Back up MinIO buckets with object replication or scheduled `mc mirror` jobs. Audit logs and lineage are part of the database and should be retained according to the seven-year audit policy. For restore, recover the database first, restore object storage second, then start the API and run health checks.

## Troubleshooting

If `/health` is degraded, inspect the `checks` object to identify database or storage failure. If chat answers are sparse, verify Ollama and Qdrant availability; the app falls back gracefully, but production quality improves when embeddings and vector search are online. If authentication fails after deployment, confirm `AEGIS_SECRET_KEY` is identical across API replicas. If migrations fail, run `alembic current` and `alembic upgrade head` inside the API image.

For performance issues, start with database connection pool pressure, storage latency, and LLM timeout behavior. Agent endpoints can be CPU or I/O heavy, so use the Kubernetes HPA and separate worker deployments when throughput grows. For security incidents, rotate `AEGIS_SECRET_KEY`, deactivate affected users through `/admin/users/{id}`, review `/admin/audit-logs`, and preserve database and object storage snapshots before remediation. For disaster recovery drills, restore into a staging namespace first, run `/health`, run `scripts/verify_m5.py`, and only then promote traffic.


## LLM provider and cost notes

By default (`AEGIS_LLM_PROVIDER=local`, `AEGIS_EMBEDDING_PROVIDER=local`), Aegis DataOps runs at **$0 recurring cost** with deterministic rule-based planners, scikit-learn/SHAP engines, SQLite, local artifact storage, and a 768-dimensional semantic-hash vector index.

Optionally, you can switch `AEGIS_LLM_PROVIDER=ollama` (with `AEGIS_OLLAMA_URL=http://localhost:11434`) for free local LLM inference, or configure `openai`, `anthropic`, or `google` via LangChain when cloud keys are supplied.

## Zero-Cost Public Web Hosting (Single-URL Full-Stack)

The `Dockerfile` builds both the React frontend (`aegis-frontend/dist`) and FastAPI backend into one unified web application served from a single URL (API mounted at `/api/*`, React SPA served on browser routes):

1. **Single-URL Local Run:**
   ```bash
   python scripts/run_zero_cost.py --single-url
   # Open http://127.0.0.1:8000
   ```
2. **Render.com Free Web Service (1-Click Blueprint):**
   - Connect your GitHub repository on Render and choose **Blueprint** using `render.yaml` (free tier, `$0`).
3. **Hugging Face Spaces (Free Docker Space):**
   - Create a Docker Space pointing to this repo and set `PORT=7860` (or `app_port: 8000` in Space metadata).
4. **GitHub Codespaces:**
   - Run `python scripts/run_zero_cost.py --single-url` and set port `8000` to **Public**.
