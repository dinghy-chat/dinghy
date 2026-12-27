#!/usr/bin/env bash
# The benchmark may use another checkout whose web service has no Compose health check.
set -euo pipefail
BASE=$1
shift
READY_TIMEOUT_SECONDS=60
until curl --max-time 2 -sf "$BASE/readyz" >/dev/null; do
  if (( SECONDS >= READY_TIMEOUT_SECONDS )); then
    echo "$BASE/readyz did not respond within $READY_TIMEOUT_SECONDS seconds" >&2
    "$@" ps --all web >&2
    exit 1
  fi
  sleep 0.2
done
