#!/usr/bin/env bash
# Runs one load step against load/compose.yaml and prints the result with each service's memory.
# Usage: apps/server/load/measure.sh <streams> <messages per second> <seconds>
set -euo pipefail
cd "$(dirname "$0")/../../.."
ORIGIN=https://load.example.com
BASE=http://127.0.0.1:3100
COMPOSE=(docker compose -f apps/server/load/compose.yaml)
"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --wait postgres valkey >/dev/null 2>&1
KEY=$(node apps/server/load/setup.ts postgres://postgres@127.0.0.1:55433/postgres "$ORIGIN")
"${COMPOSE[@]}" up -d --wait web >/dev/null 2>&1
bash apps/server/load/wait-ready.sh "$BASE" "${COMPOSE[@]}"
docker stats --no-stream --format '{{.Name}} idle {{.MemUsage}}' | grep dinghy-load
# The first line marks the start of sending, after every stream has opened.
node apps/server/load/run.ts "$BASE" "$KEY" "$ORIGIN" "$1" "$2" "$3" --before-send 'echo sending' | {
  read -r phase
  [[ "$phase" == sending ]]
  sleep "$(awk -v seconds="$3" 'BEGIN { print seconds / 2 }')"
  docker stats --no-stream --format '{{.Name}} loaded {{.CPUPerc}} {{.MemUsage}}' | grep dinghy-load
  cat
}
