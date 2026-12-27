#!/usr/bin/env bash
# Run beside app.py; optionally pass a local checkpoint as the first argument.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [ -n "${1:-}" ]; then
  export MODEL_WEIGHTS_PATH="$1"
fi
PYTHON="${PYTHON:-$SCRIPT_DIR/.venv/bin/python}"
if [ ! -x "$PYTHON" ]; then PYTHON=python3; fi
echo "Starting inference API on http://localhost:${PORT:-8000}"
exec "$PYTHON" -m uvicorn api:app --host "${HOST:-127.0.0.1}" --port "${PORT:-8000}" --workers 1 --no-access-log
