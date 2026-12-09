#!/usr/bin/env bash
# Times the worker's push alerts with Postgres on CPUs 0 and 1, and appends one JSON line to
# .dev/bench/alerts.jsonl.
# Usage: apps/server/load/alerts.sh <label> [repository directory, default this one] [backlog]
set -euo pipefail
LABEL=$1
REPO=$(cd "${2:-$(dirname "$0")/../../..}" && pwd)
BACKLOG=${3:-1000}
HERE=$(cd "$(dirname "$0")/../../.." && pwd)
RESULTS="$HERE/.dev/bench/alerts.jsonl"
mkdir -p "$(dirname "$RESULTS")"
PG=postgres://postgres@127.0.0.1:55433/postgres
COMPOSE=(docker compose -p dinghy-alerts -f "$REPO/apps/server/load/compose.yaml" -f "$REPO/apps/server/load/compose.bench.yaml")
trap '"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --wait postgres >/dev/null 2>&1
(cd "$REPO" && node apps/server/load/setup.ts "$PG" https://load.example.com >/dev/null)
psql -qtAX "$PG" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" >/dev/null
OUT=$(cd "$REPO" && taskset -c "2-$(($(nproc) - 1))" node apps/server/load/alerts.ts "$PG" "$BACKLOG")
SHA=$(cd "$REPO" && (git rev-parse --short HEAD 2>/dev/null || echo none))
node -e 'const [label, sha, out] = process.argv.slice(1);
console.log(JSON.stringify({ label, sha, at: new Date().toISOString(), ...JSON.parse(out) }));' \
  "$LABEL" "$SHA" "$OUT" | tee -a "$RESULTS"
