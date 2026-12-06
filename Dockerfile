FROM node:20-alpine AS frontend
WORKDIR /frontend
COPY aegis-frontend/package.json aegis-frontend/pnpm-lock.yaml aegis-frontend/pnpm-workspace.yaml ./
RUN npm install -g pnpm@9 && pnpm install --frozen-lockfile
COPY aegis-frontend/ ./
RUN pnpm run build

FROM python:3.11-slim AS builder

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends gcc libpq-dev curl \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt

FROM python:3.11-slim AS runtime

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /install /usr/local
COPY --from=frontend /frontend/dist ./aegis-frontend/dist
COPY src/ ./src/
COPY alembic/ ./alembic/
COPY alembic.ini .
RUN mkdir -p /app/data

ENV AEGIS_ENV=development \
    AEGIS_STORAGE_BACKEND=local \
    AEGIS_LOCAL_STORAGE_PATH=/app/data \
    AEGIS_LLM_PROVIDER=local \
    AEGIS_EMBEDDING_PROVIDER=local \
    PORT=8000

EXPOSE 8000
CMD ["sh", "-c", "case \"$AEGIS_DB_URL\" in postgres*) alembic upgrade head ;; esac && uvicorn src.api.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
