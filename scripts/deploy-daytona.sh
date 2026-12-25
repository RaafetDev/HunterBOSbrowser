#!/usr/bin/env bash
# Build a private Daytona snapshot from this Dockerfile and create a private sandbox.
# Requirements: daytona-v0 CLI on PATH, DAYTONA_API_KEY exported.
set -euo pipefail

SNAPSHOT="${SNAPSHOT:-hunterbosbrowser-daytona-v2}"
NAME="${NAME:-hunterbosbrowser}"
CPU="${CPU:-2}"
MEMORY="${MEMORY:-4}"
DISK="${DISK:-8}"

if ! command -v daytona-v0 >/dev/null 2>&1; then
  echo "daytona-v0 CLI not found. Install it first (see https://www.daytona.com/docs/mcp)." >&2
  exit 1
fi

if [ -z "${DAYTONA_API_KEY:-}" ]; then
  echo "DAYTONA_API_KEY is required." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Creating private snapshot: $SNAPSHOT"
daytona-v0 snapshot create "$SNAPSHOT" \
  --dockerfile ./Dockerfile \
  --context package.json \
  --context package-lock.json \
  --context tsconfig.json \
  --context src \
  --cpu "$CPU" --memory "$MEMORY" --disk "$DISK"

echo "==> Creating private sandbox: $NAME"
daytona-v0 create \
  --snapshot "$SNAPSHOT" \
  --name "$NAME" \
  --auto-stop 0 \
  --auto-delete -1

echo "==> Done. Find the sandbox ID with: daytona-v0 list --format json"
echo "    Health check via Daytona MCP sandbox_exec: hb health"
