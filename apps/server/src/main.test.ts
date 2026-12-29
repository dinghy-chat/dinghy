import { type ChildProcess, spawn } from "node:child_process";
import { connect } from "node:net";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, NODE_COMPILE_CACHE, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { untilWaiting } from "../test/locks.ts";
import { newToken, STATIC_KEY_PREFIX } from "./oauth-grants.ts";
import { createWorkspace } from "./workspaces.ts";

const SITE = "https://app.example.com";
const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
}, 30_000);

afterAll(() => database.drop());

function start(role: string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [MAIN, role], {
    env: {
      ...process.env,
      NODE_COMPILE_CACHE,
      DATABASE_URL: database.url("app"),
      WORKER_DATABASE_URL: database.url("worker"),
      VALKEY_URL,
      AUTH_SECRET,
      PUBLIC_URL,
      PORT: "0",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  return { child, output: () => output };
}

async function waitFor(output: () => string, text: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!output().includes(text)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for "${text}": ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function listeningPort(output: () => string): Promise<number> {
  await waitFor(output, "listening");
  const line = output()
    .split("\n")
    .find((line) => line.includes("listening"));
  return JSON.parse(line ?? "{}").port;
}

function exitCode(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.on("exit", resolve));
}

async function stopCleanly(child: ChildProcess) {
  const exited = exitCode(child);
  child.kill("SIGTERM");
  expect(await exited).toBe(0);
}

test.each(["worker", "all"])(
  "the %s role starts and stops cleanly",
  async (role) => {
    const { child, output } = start(role);
    await waitFor(output, "worker started");
    await stopCleanly(child);
    expect(output()).toContain('"msg":"stopped"');
  },
  15_000,
);

test("a stop notes when the visitors with an open stream left", async () => {
  const space = await createWorkspace(database.connect("app").db, "Stop", [SITE]);
  const { child, output } = start("web");
  const port = await listeningPort(output);
  const widget = `http://localhost:${port}/v1/widget/${space.publicKey}`;
  for (let i = 0; i < 12; i++) {
    const created = await fetch(`${widget}/visitors`, {
      method: "POST",
      headers: { origin: SITE },
    });
    const { token } = (await created.json()) as { token: string };
    const stream = await fetch(`${widget}/stream`, {
      headers: { origin: SITE, authorization: `Bearer ${token}` },
    });
    expect(stream.status).toBe(200);
  }
  const exited = exitCode(child);
  const { pool } = database.connect("migrator");
  // The rows stay locked until after the server closed its last connection.
  const busy = await pool.connect();
  await busy.query("begin");
  await busy.query("select 1 from visitor where workspace_id = $1 for update", [space.id]);
  child.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await busy.query("rollback");
  busy.release();
  expect(await exited).toBe(0);
  const { rows } = await pool.query(
    "select count(*)::int as visitors, count(last_seen_at)::int as noted from visitor where workspace_id = $1",
    [space.id],
  );
  expect(rows).toEqual([{ visitors: 12, noted: 12 }]);
  expect(output()).not.toContain("could not note");
}, 30_000);

test("an idle connection stays open longer than Caddy keeps it for reuse", async () => {
  const { child, output } = start("web");
  const port = await listeningPort(output);
  const { headers } = await fetch(`http://localhost:${port}/healthz`);
  const seconds = Number(/timeout=(\d+)/.exec(headers.get("keep-alive") ?? "")?.[1]);
  const CADDY_IDLE_SECONDS = 120;
  await stopCleanly(child);
  expect(seconds).toBeGreaterThan(CADDY_IDLE_SECONDS);
}, 15_000);

test("a stop closes idle connections at once, and lets a request finish", async () => {
  const space = await createWorkspace(database.connect("app").db, "Quick stop", [SITE]);
  const { child, output } = start("web");
  const port = await listeningPort(output);
  const widget = `http://localhost:${port}/v1/widget/${space.publicKey}`;
  const created = await fetch(`${widget}/visitors`, { method: "POST", headers: { origin: SITE } });
  const { token } = (await created.json()) as { token: string };
  const headers = { origin: SITE, authorization: `Bearer ${token}` };
  // Its connection stays open for reuse after the stream ends, as a proxy's does.
  expect((await fetch(`${widget}/stream`, { headers })).status).toBe(200);

  // A request whose last line comes after the stop began, on a connection that a proxy could reuse.
  const late = connect(port, "localhost");
  late.write("GET /healthz HTTP/1.1\r\nHost: localhost\r\n");

  // The lock holds a send in the middle until the stop has begun.
  const migrator = database.connect("migrator");
  const busy = await migrator.pool.connect();
  await busy.query("begin");
  await busy.query("select 1 from workspace where id = $1 for update", [space.id]);
  const sent = fetch(`${widget}/messages`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ clientId: "in-flight-send", body: "Hello" }),
  }).then(
    (response) => response.status,
    () => "no answer",
  );
  await untilWaiting(migrator.db);
  const exited = exitCode(child);
  child.kill("SIGTERM");
  await waitFor(output, "stopping");
  late.write("\r\n");
  const answer = await text(late);
  expect(answer).toContain("HTTP/1.1 200");
  expect(answer.toLowerCase()).toContain("connection: close");
  await new Promise((resolve) => setTimeout(resolve, 500));
  await busy.query("rollback");
  busy.release();

  expect(await sent, output()).toBe(201);
  expect(await exited).toBe(0);
  const loggedAt = (msg: string) =>
    output()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { msg: string; time: number })
      .find((line) => line.msg === msg)?.time ?? Number.NaN;
  // Below the 2 seconds after which a stop drops every connection.
  expect(loggedAt("stopped") - loggedAt("stopping")).toBeLessThan(1900);
}, 20_000);

test("the web role reports not ready when Postgres is down", async () => {
  const { child, output } = start("web", { DATABASE_URL: "postgres://x@127.0.0.1:1/x" });
  const port = await listeningPort(output);
  const response = await fetch(`http://127.0.0.1:${port}/readyz`);
  expect(response.status).toBe(503);
  await stopCleanly(child);
}, 15_000);

test("the web role survives a connection that Postgres closes during a request", async () => {
  const { child, output } = start("web");
  const port = await listeningPort(output);
  const admin = new pg.Pool({ connectionString: database.adminUrl(), max: 2 });
  // The lock keeps the request's transaction open until the connection goes. It has its own
  // connection, because a transaction sees the first pg_stat_activity it read until it ends.
  const locker = await admin.connect();
  await locker.query("BEGIN; LOCK TABLE api_key IN ACCESS EXCLUSIVE MODE");
  const token = newToken(STATIC_KEY_PREFIX, crypto.randomUUID());
  const answer = fetch(`http://127.0.0.1:${port}/v1/events`, {
    headers: { authorization: `Bearer ${token}` },
  }).then(
    (response) => response.status,
    () => "no answer",
  );
  await expect
    .poll(
      async () => {
        const closed = await admin.query(`
          SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        return closed.rowCount;
      },
      { timeout: 5000 },
    )
    .toBe(1);
  await locker.query("ROLLBACK");
  locker.release();
  await admin.end();

  expect(await answer, output()).toBe(500);
  // The next request gets a new connection.
  expect((await fetch(`http://127.0.0.1:${port}/readyz`)).status).toBe(200);
  await stopCleanly(child);
}, 20_000);

test("the web role keeps connections open while nobody asks for one", async () => {
  const { child, output } = start("web");
  const port = await listeningPort(output);
  const ready = () => fetch(`http://127.0.0.1:${port}/readyz`);
  const responses = await Promise.all([ready(), ready(), ready(), ready()]);
  expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
  // Longer than the 10 seconds after which the pool closes an idle connection.
  await new Promise((resolve) => setTimeout(resolve, 11_000));
  const admin = new pg.Client({ connectionString: database.adminUrl() });
  await admin.connect();
  // As when Postgres restarts: the pool drops what it kept, and the next request opens a new one.
  const kept = await admin.query(`
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()`);
  await admin.end();
  expect(kept.rowCount).toBeGreaterThan(0);
  expect(kept.rowCount).toBeLessThanOrEqual(2);
  await expect.poll(async () => (await ready()).status, { timeout: 5000 }).toBe(200);
  await stopCleanly(child);
  expect(output()).toContain('"msg":"stopped"');
}, 30_000);

test("an unknown role exits with a usage error", async () => {
  const { child } = start("nonsense");
  expect(await exitCode(child)).toBe(2);
});

test("a missing setting stops the start", async () => {
  const { child, output } = start("web", { DATABASE_URL: "" });
  expect(await exitCode(child)).toBe(1);
  expect(output()).toContain("DATABASE_URL");
});

test("no role starts with a database role that skips row-level security", async () => {
  for (const [role, env, why] of [
    ["web", { DATABASE_URL: database.adminUrl() }, "is a superuser"],
    ["web", { DATABASE_URL: database.url("migrator") }, "owns the tables"],
    ["worker", { WORKER_DATABASE_URL: database.url("backup") }, "has BYPASSRLS"],
    ["worker", { DATABASE_URL: database.adminUrl() }, "is a superuser"],
  ] as const) {
    const { child, output } = start(role, env);
    expect(await exitCode(child), output()).toBe(2);
    expect(output()).toContain(why);
  }
}, 30_000);

test("the web role refuses to start when the welcome operator is not in the welcome workspace", async () => {
  const { child, output } = start("web", {
    CLOUD_SIGNUP: "early",
    CLOUD_WELCOME_WORKSPACE_ID: crypto.randomUUID(),
    CLOUD_WELCOME_OPERATOR_EMAIL: "nobody@example.com",
  });
  expect(await exitCode(child)).toBe(2);
  expect(output()).toContain(
    "CLOUD_WELCOME_OPERATOR_EMAIL is not an active member of CLOUD_WELCOME_WORKSPACE_ID",
  );
}, 30_000);
