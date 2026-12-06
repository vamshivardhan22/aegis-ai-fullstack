"""Cross-platform zero-cost launcher for Aegis DataOps backend + frontend."""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "aegis-frontend"


def main() -> int:
    """Start Aegis DataOps either as one unified web server (--single-url) or separate dev servers."""
    parser = argparse.ArgumentParser(description="Run Aegis DataOps at zero cost.")
    parser.add_argument(
        "--single-url",
        action="store_true",
        help="Build frontend and serve both the React website and API from http://127.0.0.1:8000",
    )
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    args = parser.parse_args()

    env = os.environ.copy()
    env.setdefault("AEGIS_ENV", "development")
    env.setdefault("AEGIS_DB_URL", f"sqlite+aiosqlite:///{(ROOT / 'aegis.db').as_posix()}")
    env.setdefault("AEGIS_STORAGE_BACKEND", "local")
    env.setdefault("AEGIS_LOCAL_STORAGE_PATH", str(ROOT / "data"))
    env.setdefault("AEGIS_LLM_PROVIDER", "local")
    env.setdefault("AEGIS_EMBEDDING_PROVIDER", "local")

    npm_cmd = shutil.which("pnpm") or shutil.which("npm")
    if not npm_cmd:
        sys.stderr.write("Node.js (npm or pnpm) is required to build or run the frontend.\n")
        return 1

    if not (FRONTEND_DIR / "node_modules").exists():
        subprocess.run([npm_cmd, "install"], cwd=FRONTEND_DIR, env=env, check=True)

    if args.single_url:
        subprocess.run([npm_cmd, "run", "build"], cwd=FRONTEND_DIR, env=env, check=True)
        return subprocess.call(
            [sys.executable, "-m", "uvicorn", "src.api.main:app", "--host", "0.0.0.0", "--port", str(args.port)],
            cwd=ROOT,
            env=env,
        )

    backend_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "src.api.main:app", "--host", "0.0.0.0", "--port", str(args.port)],
        cwd=ROOT,
        env=env,
    )
    frontend_proc = subprocess.Popen(
        [npm_cmd, "run", "dev", "--", "--host", "0.0.0.0", "--port", "5174"],
        cwd=FRONTEND_DIR,
        env=env,
    )

    try:
        while True:
            if backend_proc.poll() is not None or frontend_proc.poll() is not None:
                return backend_proc.returncode or frontend_proc.returncode or 0
            time.sleep(1.0)
    except KeyboardInterrupt:
        return 0
    finally:
        for proc in (frontend_proc, backend_proc):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
