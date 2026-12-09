// Times the worker's web push alerts on a database that setup.ts prepared, and prints one JSON line:
// how fast a backlog drains, and how long an idle worker takes to send a new alert. A local HTTP
// server stands in for the push service, so the worker does its real work: it encrypts and sends.
// Usage: node apps/server/load/alerts.ts <superuser database URL> [backlog] [operators]
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { pino } from "pino";
import { generateVAPIDKeys } from "web-push";
import { ROLES } from "../src/db/roles.ts";
import * as schema from "../src/db/schema.ts";
import { type Database, withWorkspace } from "../src/db/tenant.ts";
import { appendMessage } from "../src/messages.ts";
import { createPush } from "../src/push.ts";
import { startWorker } from "../src/worker.ts";
import { createWorkspace } from "../src/workspaces.ts";

const [url, backlogArg, operatorsArg] = process.argv.slice(2);
if (url === undefined) throw new Error("Usage: alerts.ts <url> [backlog] [operators]");
const BACKLOG = Number(backlogArg ?? 1000);
const OPERATORS = Number(operatorsArg ?? 3);
const PICKUP_SAMPLES = 30;
/** The gap before each single message varies, so it lands anywhere in the worker's idle wait. */
const PICKUP_GAP_MIN_MS = 300;
const PICKUP_GAP_SPREAD_MS = 2000;
const DRAIN_TIMEOUT_MS = 120_000;

const asRole = (role: string) => {
  const parsed = new URL(url);
  parsed.username = role;
  return parsed.toString();
};
const connect = (role: string, max: number) =>
  drizzle(new pg.Pool({ connectionString: asRole(role), max }), { schema }) as Database;

let pushes = 0;
const pushed: (() => void)[] = [];
const service = http.createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    pushes += 1;
    for (const notify of pushed.splice(0)) notify();
    response.writeHead(201).end();
  });
});
await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
const untilPushes = (count: number, timeoutMs: number) =>
  new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`${pushes} of ${count} pushes`)), timeoutMs);
    const check = () => {
      if (pushes >= count) {
        clearTimeout(deadline);
        resolve();
      } else pushed.push(check);
    };
    check();
  });

const app = connect(ROLES.app, 2);
// The pool sizes of main.ts.
const workerDb = connect(ROLES.worker, 5);
const space = await createWorkspace(app, "Alerts", ["https://load.example.com"]);
const admin = new pg.Client({ connectionString: url });
await admin.connect();
for (let i = 0; i < OPERATORS; i++) {
  const id = randomUUID();
  const ecdh = createECDH("prime256v1");
  await admin.query("INSERT INTO operator (id, name, email) VALUES ($1, $2, $3)", [
    id,
    `Operator ${i}`,
    `${id}@example.com`,
  ]);
  await admin.query(
    "INSERT INTO workspace_member (workspace_id, operator_id, role) VALUES ($1, $2, 'member')",
    [space.id, id],
  );
  await admin.query(
    "INSERT INTO push_subscription (operator_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)",
    [
      id,
      `${endpoint}/${id}`,
      ecdh.generateKeys().toString("base64url"),
      randomBytes(16).toString("base64url"),
    ],
  );
}

/** One message from a new visitor, so each alert has a conversation of its own. */
async function visitorWrites() {
  const visitorId = randomUUID();
  await withWorkspace(app, space.id, async (tx) => {
    await tx.insert(schema.visitor).values({
      workspaceId: space.id,
      id: visitorId,
      tokenHash: randomUUID(),
    });
    await appendMessage(
      tx,
      space.id,
      { kind: "visitor", visitorId },
      { clientId: randomUUID(), body: "Hello, is anyone there?" },
    );
  });
}

for (let i = 0; i < BACKLOG; i++) await visitorWrites();
const keys = { ...generateVAPIDKeys(), subject: "mailto:load@example.com" };
// With pg_stat_statements loaded, as compose.bench.yaml does, it also counts statements per alert.
const counting = (
  await admin.query("SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'")
).rowCount;
if (counting) await admin.query("SELECT pg_stat_statements_reset()");
const drainStarted = performance.now();
const worker = startWorker({
  db: workerDb,
  appDb: app,
  logger: pino({ level: "silent" }),
  push: createPush(keys),
  publicUrl: "http://localhost:3000",
  secret: "a-load-test-secret-with-at-least-32-characters",
});
await untilPushes(BACKLOG * OPERATORS, DRAIN_TIMEOUT_MS);
const drainMs = performance.now() - drainStarted;
const statements = counting
  ? (
      await admin.query<{ calls: string }>(
        "SELECT sum(calls) AS calls FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_statements%'",
      )
    ).rows[0]?.calls
  : undefined;
await admin.end();

const waits: number[] = [];
for (let i = 0; i < PICKUP_SAMPLES; i++) {
  const gap = PICKUP_GAP_MIN_MS + Math.random() * PICKUP_GAP_SPREAD_MS;
  await new Promise((resolve) => setTimeout(resolve, gap));
  const before = pushes;
  const sent = performance.now();
  await visitorWrites();
  // The web role's wake through Valkey, which main.ts turns into this call. Code from before the
  // wake has no such method, so an older commit can run this benchmark too.
  if ("wake" in worker) worker.wake();
  await untilPushes(before + OPERATORS, 10_000);
  waits.push(performance.now() - sent);
}
await worker.stop();
service.close();
waits.sort((a, b) => a - b);
const at = (share: number) =>
  Math.round(waits[Math.min(waits.length - 1, Math.floor(share * waits.length))] ?? 0);
console.log(
  JSON.stringify({
    backlog: BACKLOG,
    operators: OPERATORS,
    drainSeconds: +(drainMs / 1000).toFixed(1),
    alertsPerSecond: Math.round((BACKLOG * OPERATORS) / (drainMs / 1000)),
    sqlStatementsPerAlert:
      statements === undefined ? null : +(Number(statements) / (BACKLOG * OPERATORS)).toFixed(1),
    pickupMs: { p50: at(0.5), p95: at(0.95), max: at(1) },
  }),
);
process.exit(0);
