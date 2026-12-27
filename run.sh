#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

if [ ! -d "frontend/dist" ]; then
  echo "Building frontend..."
  pnpm --dir frontend build
fi

echo "Starting SmartLibrary on http://127.0.0.1:8000"
exec uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000
