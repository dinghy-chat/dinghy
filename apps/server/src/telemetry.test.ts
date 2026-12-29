import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { pino } from "pino";
import { expect, onTestFinished, test } from "vitest";
import serverPackage from "../package.json" with { type: "json" };
import { createTestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { runCli } from "../test/run-cli.ts";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { loadConfig, telemetryLocked } from "./config.ts";
import { conversation, installationReport, telemetry, visitor } from "./db/schema.ts";
import { pruneReports, sendDueReport } from "./telemetry.ts";
import { createWorkspace } from "./workspaces.ts";

const env = { AUTH_SECRET, PUBLIC_URL, VALKEY_URL };
const ok = async () => {};

async function fixture() {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  const db = database.connect("app").db;
  const worker = database.connect("worker").db;
  const owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const options = {
    db,
    auth,
    logger: pino({ level: "silent" }),
    checks: { postgres: ok, valkey: ok },
  };
  const app = createApp(options);
  const { id } = await createWorkspace(owner, "Do not share this", ["https://private.example.com"]);
  const { cookie } = await signedInOperator({ app, auth, owner, workspaceId: id });
  const path = `/v1/operator/workspaces/${id}/telemetry`;
  await owner.insert(telemetry).values({ workspaceId: id });
  return { db, worker, owner, options, app, id, cookie, path };
}

test.each([
  { args: ["--telemetry", "off"], settings: {}, locked: false },
  { args: [], settings: { DINGHY_TELEMETRY: "false" }, locked: true },
  {
    args: ["--telemetry", "on"],
    settings: { DINGHY_TELEMETRY: "true", DO_NOT_TRACK: "1" },
    locked: true,
  },
])(
  "setup honors the opt-out $args $settings",
  async ({ args, settings, locked }) => {
    const database = await createTestDatabase();
    onTestFinished(() => database.drop());
    const config = { ...env, DATABASE_URL: database.url("app"), ...settings };
    expect(telemetryLocked(loadConfig(config))).toBe(locked);
    const result = await runCli(
      [
        "setup",
        "--email",
        "owner@example.com",
        "--name",
        "Owner",
        "--workspace",
        "Acme",
        "--origin",
        "https://example.com",
        ...args,
      ],
      config,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Daily usage reports: off");
    expect(await database.connect("migrator").db.select().from(telemetry)).toMatchObject([
      { enabled: false },
    ]);
  },
  15000,
);

test("only the original workspace's owners control sharing and a server opt-out wins", async () => {
  const { app, options, owner, id, cookie, path, worker, db } = await fixture();
  const admin = await signedInOperator({
    app,
    auth: options.auth,
    owner,
    workspaceId: id,
    role: "admin",
  });
  expect((await asOperator(app, admin.cookie, "GET", `${path}?preview=true`)).status).toBe(403);
  expect((await asOperator(app, admin.cookie, "POST", path, { enabled: true })).status).toBe(403);
  const other = await createWorkspace(owner, "Other", []);
  const second = await signedInOperator({ app, auth: options.auth, owner, workspaceId: other.id });
  expect(
    await (await asOperator(app, second.cookie, "GET", path.replace(id, other.id))).json(),
  ).toBeNull();
  expect(
    (await asOperator(app, second.cookie, "POST", path.replace(id, other.id), { enabled: true }))
      .status,
  ).toBe(404);
  const update = (enabled: boolean) => asOperator(app, cookie, "POST", path, { enabled });
  expect((await update(true)).status).toBe(200);
  const locked = createApp({ ...options, telemetryLocked: true });
  expect(await (await asOperator(locked, cookie, "GET", path)).json()).toEqual({
    enabled: false,
    locked: true,
    preview: null,
  });
  expect((await asOperator(locked, cookie, "POST", path, { enabled: true })).status).toBe(403);
  expect((await update(false)).status).toBe(200);
  await sendDueReport(worker, db, async () => {
    throw new Error("unexpected report");
  });
});

test("preview matches the only daily send, excludes test and other chats, and survives a restart", async () => {
  const { app, options, owner, id, cookie, path, worker, db } = await fixture();
  const preview = async () =>
    (await (await asOperator(app, cookie, "GET", `${path}?preview=true`)).json()).preview;
  const other = await createWorkspace(owner, "Other", []);
  const addChat = async (workspaceId: string, isTest: boolean, startedBy: "team" | "visitor") => {
    const visitorId = randomUUID();
    await owner.insert(visitor).values({
      workspaceId,
      id: visitorId,
      tokenHash: randomUUID(),
      isTest,
      email: "private@example.com",
    });
    await owner.insert(conversation).values({ workspaceId, visitorId, startedBy });
  };
  await addChat(other.id, false, "visitor");
  await addChat(id, true, "visitor");
  await addChat(id, false, "team");
  const first = await preview();
  expect(first).toEqual({
    installationId: expect.any(String),
    version: serverPackage.version,
    activated: false,
    conversationsLast7Days: "0",
    operators: "1",
    widget: false,
    campaigns: false,
    api: false,
    articles: false,
  });
  expect(first.installationId).not.toBe(id);
  await addChat(id, false, "visitor");
  await addChat(id, false, "visitor");
  const expected = { ...first, activated: true, conversationsLast7Days: "2-9" };
  expect(await preview()).toEqual(expected);
  const sent: unknown[] = [];
  const cloud = createApp({ ...options, cloud: { signup: "early" } });
  const send: typeof fetch = async (url, init) => {
    expect(url).toBe("https://app.dinghy.chat/telemetry/v1");
    expect(init?.redirect).toBe("error");
    sent.push(JSON.parse(String(init?.body)));
    return cloud.request("/telemetry/v1", init);
  };
  await sendDueReport(worker, db, send);
  expect(sent).toHaveLength(0);
  expect((await asOperator(app, cookie, "POST", path, { enabled: true })).status).toBe(200);
  const run = () => sendDueReport(worker, db, send);
  await Promise.all([run(), run()]);
  await run();
  expect(sent).toEqual([expected]);
  const receive = (body: unknown) =>
    cloud.request("/telemetry/v1", { method: "POST", body: JSON.stringify(body) });
  expect((await app.request("/telemetry/v1", { method: "POST" })).status).toBe(404);
  expect((await receive(expected)).status).toBe(204);
  expect((await receive({ ...expected, email: "private@example.com" })).status).toBe(400);
  expect((await receive({ ...expected, version: "private.example.com" })).status).toBe(400);
  expect((await receive("x".repeat(1024))).status).toBe(413);
  const { installationId, ...usage } = expected;
  await owner.insert(installationReport).values({ installationId, usage, day: "2000-01-01" });
  await pruneReports(worker);
  expect(await owner.select().from(installationReport)).toEqual([
    { installationId, usage, day: expect.any(String) },
  ]);
  await owner.execute(sql`update telemetry set next_attempt_at = now()`);
  await expect(
    sendDueReport(worker, db, async () => new Response(null, { status: 503 })),
  ).rejects.toThrow("503");
  await run();
  expect(sent).toHaveLength(1);
  expect((await preview()).installationId).toBe(first.installationId);
});
