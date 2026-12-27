#!/usr/bin/env bash
# Runs a fixed set of load steps on 2 CPUs and appends one JSON line to .dev/bench/results.jsonl.
# Compare two runs with: node apps/server/load/bench-report.ts [label ...]
# Usage: apps/server/load/bench.sh <label> [repository directory, default this one]
# The server's containers run on CPUs 0 and 1, and the load runs on the others.
set -euo pipefail
LABEL=$1
REPO=$(cd "${2:-$(dirname "$0")/../../..}" && pwd)
HERE=$(cd "$(dirname "$0")/../../.." && pwd)
# The load runner is a client only, so every checkout is measured with this one.
RUN="$HERE/apps/server/load/run.ts"
RESULTS="$HERE/.dev/bench/results.jsonl"
mkdir -p "$(dirname "$RESULTS")"
ORIGIN=https://load.example.com
BASE=http://127.0.0.1:3100
PG=postgres://postgres@127.0.0.1:55433/postgres
COMPOSE=(docker compose -p dinghy-bench -f "$REPO/apps/server/load/compose.yaml" -f "$REPO/apps/server/load/compose.bench.yaml")
LOAD_CPUS=2-$(($(nproc) - 1))
STREAMS=${BENCH_STREAMS:-2000}
IDLE=${BENCH_IDLE:-20}
RATE=${BENCH_RATE:-50}
SATURATE=${BENCH_SATURATE:-400}
OPERATORS=${BENCH_OPERATORS:-50}
QUIET_STREAMS=${BENCH_QUIET_STREAMS:-200}
SECONDS_PER_STEP=${BENCH_SECONDS:-20}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"; "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

sql() { psql -qtAX "$PG" -c "$1"; }

(cd "$REPO" && node -e "
  const { buildWidget } = await import('./packages/widget/build.ts');
  const { buildOperator } = await import('./apps/operator/build.ts');
  await buildWidget('.dev/bench-build/widget');
  await buildOperator('.dev/bench-build/operator');")

"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --wait postgres valkey >/dev/null 2>&1
# The first workspace has the operators and the steady load. The second is the noisy neighbour.
# A checkout from before those steps makes one workspace and no operators, and skips them.
if grep -q -- "--operators" "$REPO/apps/server/load/setup.ts"; then
  KEYS=$(cd "$REPO" && node apps/server/load/setup.ts "$PG" "$ORIGIN" --workspaces 2 \
    --operators "$OPERATORS" --cookies "$WORK/operators.json" \
    --secret a-load-test-secret-with-at-least-32-characters --public-url http://localhost:3100)
else
  KEYS=$(cd "$REPO" && node apps/server/load/setup.ts "$PG" "$ORIGIN")
fi
KEY=$(sed -n 1p <<<"$KEYS")
NOISY_KEY=$(sed -n 2p <<<"$KEYS")
sql "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" >/dev/null
"${COMPOSE[@]}" up -d --wait web >/dev/null 2>&1
bash "$HERE/apps/server/load/wait-ready.sh" "$BASE" "${COMPOSE[@]}"

# Transfer size of each file a browser loads, with the encodings a browser accepts.
assets() {
  local first=1
  printf '{'
  for path in /widget/loader.js /widget/widget.js /assets/app.js /assets/app.css; do
    local headers="$WORK/headers"
    local size
    size=$(curl -s -o /dev/null -D "$headers" -H 'accept-encoding: br, gzip' -w '%{size_download}' "$BASE$path")
    local cache etag revalidate
    cache=$(tr -d '\r' <"$headers" | sed -n 's/^cache-control: //Ip' | head -1)
    etag=$(tr -d '\r' <"$headers" | sed -n 's/^etag: //Ip' | head -1)
    revalidate=$size
    if [ -n "$etag" ]; then
      revalidate=$(curl -s -o /dev/null -H 'accept-encoding: br, gzip' -H "if-none-match: $etag" -w '%{size_download}' "$BASE$path")
    fi
    [ $first = 1 ] || printf ','
    first=0
    printf '"%s":{"bytes":%s,"revalidateBytes":%s,"cache":"%s"}' "$path" "$size" "$revalidate" "$cache"
  done
  printf '}'
}
ASSETS=$(assets)

# Idle streams, then a steady rate: Valkey commands while idle and SQL statements per message.
printf -v WORK_PATH '%q' "$WORK"
printf -v RESET '%q ' psql -qtAX "$PG" -c 'SELECT pg_stat_statements_reset()'
printf -v VALKEY '%q ' "${COMPOSE[@]}" exec -T valkey valkey-cli INFO stats
COUNTER="${VALKEY} | tr -d '\r' | sed -n 's/^total_commands_processed://p'"
AFTER_OPEN="$COUNTER > $WORK_PATH/v1"
BEFORE_SEND="$COUNTER > $WORK_PATH/v2; $RESET >/dev/null"
STEADY=$(taskset -c "$LOAD_CPUS" node "$RUN" "$BASE" "$KEY" "$ORIGIN" "$STREAMS" "$RATE" "$SECONDS_PER_STEP" \
  --idle "$IDLE" --after-open "$AFTER_OPEN" --before-send "$BEFORE_SEND")
STATEMENTS=$(sql "SELECT coalesce(sum(calls), 0) FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_statements%'")
TOP=$(sql "SELECT coalesce(json_agg(t), '[]') FROM (SELECT left(regexp_replace(query, '\s+', ' ', 'g'), 120) AS query, calls FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_statements%' ORDER BY calls DESC LIMIT 12) t")
V1=$(<"$WORK/v1")
V2=$(<"$WORK/v2")
if ! [[ "$V1" =~ ^[0-9]+$ && "$V2" =~ ^[0-9]+$ ]]; then
  echo "Missing Valkey command count" >&2
  exit 1
fi
IDLE_COMMANDS=$((V2 - V1))

# Saturation: as fast as one workspace takes messages.
SATURATED=$(taskset -c "$LOAD_CPUS" node "$RUN" "$BASE" "$KEY" "$ORIGIN" 1000 "$SATURATE" "$SECONDS_PER_STEP")

FANOUT=null
QUIET=null
NOISY=null
if [ -f "$WORK/operators.json" ]; then
# Operator fan-out: every operator of the workspace has the app open while visitors write.
FANOUT=$(taskset -c "$LOAD_CPUS" node "$RUN" "$BASE" "$KEY" "$ORIGIN" "$QUIET_STREAMS" "$RATE" "$SECONDS_PER_STEP" \
  --operator-streams "$WORK/operators.json")
fi

if [ -n "$NOISY_KEY" ]; then
# Noisy neighbour: one workspace sends as fast as it can while the other sends at the steady rate.
# Both open their streams, and each waits for the other. The quiet workspace then sends 10 s less.
(taskset -c "$LOAD_CPUS" node "$RUN" "$BASE" "$NOISY_KEY" "$ORIGIN" 1000 "$SATURATE" $((SECONDS_PER_STEP + 10)) \
  --before-send "until [ -e $WORK_PATH/quiet-ready ]; do kill -0 $$ 2>/dev/null || exit 1; sleep 0.2; done; touch $WORK_PATH/noisy-sending") >"$WORK/noisy" &
NOISY_PID=$!
QUIET=$(taskset -c "$LOAD_CPUS" node "$RUN" "$BASE" "$KEY" "$ORIGIN" "$QUIET_STREAMS" "$RATE" "$SECONDS_PER_STEP" \
  --before-send "touch $WORK_PATH/quiet-ready; until [ -e $WORK_PATH/noisy-sending ]; do kill -0 $NOISY_PID 2>/dev/null || exit 1; sleep 0.2; done")
wait "$NOISY_PID"
NOISY=$(cat "$WORK/noisy")
fi

SHA=$(cd "$REPO" && (git rev-parse --short HEAD 2>/dev/null || echo none))
DIRTY=$(cd "$REPO" && (git status --porcelain 2>/dev/null | wc -l || echo 0))
node -e '
const [label, sha, dirty, assets, steady, statements, top, idleCommands, idle, saturated, fanout, quiet, noisy] =
  process.argv.slice(1);
const s = JSON.parse(steady);
const line = {
  label, sha, dirtyFiles: Number(dirty), at: new Date().toISOString(),
  assets: JSON.parse(assets),
  idle: { streams: s.streamsOpen, seconds: Number(idle), streamsOpenMs: s.streamsMs,
    valkeyCommandsPerSecond: Math.round(Number(idleCommands) / Number(idle)) },
  steady: { rate: s.rate, sent: s.sent, failed: s.failed, unfinished: s.unfinished, delivered: s.delivered, deliveryMs: s.deliveryMs,
    sendMs: s.sendMs, sqlStatementsPerMessage: +(Number(statements) / Math.max(1, s.sent)).toFixed(1),
    topStatements: JSON.parse(top) },
  saturated: (({ rate, seconds, sent, failed, unfinished, delivered, deliveryMs, sendMs, errors }) =>
    ({ rate, sentPerSecond: Math.round(sent / seconds), failed, unfinished, delivered, deliveryMs, sendMs, errors }))(JSON.parse(saturated)),
  operatorFanout: fanout === "null" ? null : (({ rate, sent, failed, unfinished, streamsOpen, delivered, operatorStreamsOpen, operatorDeliveries, operatorConversationsLeftOut, operatorDeliveryMs, deliveryMs, errors }) =>
    ({ rate, sent, failed, unfinished, streamsOpen, delivered, operators: operatorStreamsOpen, operatorDeliveries, operatorConversationsLeftOut, operatorDeliveryMs, visitorDeliveryMs: deliveryMs, errors }))(JSON.parse(fanout)),
  noisyNeighbour: quiet === "null" ? null : (({ q, n }) => ({
    quiet: { rate: q.rate, streamsOpen: q.streamsOpen, sent: q.sent, failed: q.failed, unfinished: q.unfinished, delivered: q.delivered,
      deliveryMs: q.deliveryMs, sendMs: q.sendMs, errors: q.errors },
    noisy: { rate: n.rate, streamsOpen: n.streamsOpen, sentPerSecond: Math.round(n.sent / n.seconds), failed: n.failed, unfinished: n.unfinished,
      delivered: n.delivered, deliveryMs: n.deliveryMs, errors: n.errors },
  }))({ q: JSON.parse(quiet), n: JSON.parse(noisy) }),
};
console.log(JSON.stringify(line));
' "$LABEL" "$SHA" "$DIRTY" "$ASSETS" "$STEADY" "$STATEMENTS" "$TOP" "$IDLE_COMMANDS" "$IDLE" "$SATURATED" "$FANOUT" "$QUIET" "$NOISY" | tee -a "$RESULTS"
