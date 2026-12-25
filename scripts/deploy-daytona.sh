#!/usr/bin/env bash
# Build and run a private Daytona sandbox directly from this Dockerfile.
# Requirements: daytona-v0 CLI on PATH (Linux/macOS, or WSL on Windows),
# DAYTONA_API_KEY exported.
#
# The `hb` CLI auto-starts the loopback control daemon on first use, so the
# sandbox is ready even though Daytona overrides the container CMD.
set -euo pipefail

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

echo "==> Creating private sandbox '$NAME' from Dockerfile (no --public)"
daytona-v0 create \
  -f ./Dockerfile \
  -c . \
  --name "$NAME" \
  --auto-stop 0 \
  --auto-delete -1 \
  --cpu "$CPU" --memory "$MEMORY" --disk "$DISK"

echo "==> Done. Find the sandbox ID with: daytona-v0 list --format json"
echo "    Health check via Daytona MCP execute_command: hb health"
echo "    (the hb CLI auto-starts the loopback daemon on first use)"
