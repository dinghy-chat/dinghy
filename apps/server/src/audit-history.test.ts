import { pino } from "pino";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { auditEntry } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;
let db: Database;
let owner: Database;
let auth: Auth;
let app: App;

const logger = pino({ level: "silent" });
const ok = async () => {};

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({
    db,
    logger,
    auth,
    alerts: { emailAvailable: true, secret: AUTH_SECRET },
    inboundEmail: { domain: "reply.example.com", secret: "x".repeat(32) },
    checks: { postgres: ok, valkey: ok },
  });
}, 30_000);

afterAll(() => database.drop());

interface Entry {
  event: string;
  actor: { kind: string; name: string } | null;
  target: string | null;
  detail: string | null;
}

/** A workspace of its own, with an owner, and calls as that owner. */
async function team() {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const base = `/v1/operator/workspaces/${space.id}`;
  const person = (role: "owner" | "admin" | "member", name: string) =>
    signedInOperator({ app, auth, owner, workspaceId: space.id, role, name });
  const boss = await person("owner", "Maya");
  const call = (method: string, path: string, body?: unknown, cookie = boss.cookie) =>
    asOperator(app, cookie, method, `${base}${path}`, body);
  const history = async (query = "") => {
    const response = await call("GET", `/audit${query}`);
    expect(response.status).toBe(200);
    return (await response.json()) as { entries: Entry[]; next: string | null };
  };
  return { space, person, boss, call, history };
}

test("each change shows who made it and to what, newest first", async () => {
  const { person, call, history } = await team();
  const ben = await person("member", "Ben");
  expect((await history()).entries).toEqual([]);
  const steps: [string, string, unknown?][] = [
    ["POST", "/invites", { email: "new@example.com", role: "admin" }],
    ["PATCH", `/members/${ben.id}`, { role: "admin" }],
    ["POST", "/api-keys", { name: "Helper bot" }],
    ["PATCH", "", { name: "Acme Inc" }],
    ["POST", "/email-inbox"],
    ["DELETE", "/email-inbox"],
    ["DELETE", `/members/${ben.id}`],
  ];
  for (const [method, path, body] of steps) {
    expect((await call(method, path, body)).status, `${method} ${path}`).toBeLessThan(300);
  }
  const { entries, next } = await history();
  expect(next).toBeNull();
  const maya = { kind: "operator", name: "Maya" };
  expect(entries.toReversed()).toMatchObject([
    { event: "invite.created", actor: maya, target: "new@example.com", detail: "admin" },
    { event: "member.role_changed", actor: maya, target: "Ben", detail: "admin" },
    { event: "api_key.created", actor: maya, target: "Helper bot" },
    { event: "workspace.renamed", actor: maya, target: "Acme Inc" },
    { event: "email_inbox.created", actor: maya, target: null },
    { event: "email_inbox.deleted", actor: maya, target: null },
    { event: "member.removed", actor: maya, target: "Ben" },
  ]);
});

test("a change that was refused, or changed nothing, leaves no line", async () => {
  const { person, call, history } = await team();
  const ben = await person("member", "Ben");
  expect((await call("PATCH", "", { name: "Mine" }, ben.cookie)).status).toBe(403);
  expect((await call("PATCH", `/members/${ben.id}`, { role: "member" })).status).toBe(200);
  expect((await call("PATCH", "", { name: "Acme" })).status).toBe(200);
  expect((await history()).entries).toEqual([]);
});

test("only an owner reads it", async () => {
  const { person, call } = await team();
  const admin = await person("admin", "Ann");
  expect((await call("GET", "/audit", undefined, admin.cookie)).status).toBe(403);
});

test("a long history comes in pages, with each line once", async () => {
  const { space, boss, history } = await team();
  // The same time for all, so only the ID tells the pages apart.
  const createdAt = new Date();
  await owner.insert(auditEntry).values(
    Array.from({ length: 60 }, (_, index) => ({
      workspaceId: space.id,
      operatorId: boss.id,
      event: "workspace.renamed",
      fields: { name: `Name ${index}` },
      createdAt,
    })),
  );
  const first = await history();
  expect(first.entries).toHaveLength(50);
  const second = await history(`?before=${encodeURIComponent(first.next ?? "")}`);
  expect(second.entries).toHaveLength(10);
  expect(second.next).toBeNull();
  const names = [...first.entries, ...second.entries].map((entry) => entry.target);
  expect(new Set(names).size).toBe(60);
});

test("the email address is made anew each time, and a server that cannot send the replies makes none", async () => {
  const { space, boss, call } = await team();
  expect(await (await call("GET", "/email-inbox")).json()).toEqual({
    isAvailable: true,
    address: null,
  });
  const make = async () =>
    ((await (await call("POST", "/email-inbox")).json()) as { address: string }).address;
  const first = await make();
  expect(first).toMatch(/^reply\+[0-9a-f]{32}\.[0-9a-z]{25}@reply\.example\.com$/);
  const second = await make();
  expect(second).not.toBe(first);
  expect(await (await call("GET", "/email-inbox")).json()).toMatchObject({ address: second });
  // It receives email, but cannot send the replies.
  const without = createApp({
    db,
    logger,
    auth,
    alerts: { emailAvailable: false, secret: AUTH_SECRET },
    inboundEmail: { domain: "reply.example.com", secret: "x".repeat(32) },
    checks: { postgres: ok, valkey: ok },
  });
  const path = `/v1/operator/workspaces/${space.id}/email-inbox`;
  expect(await (await asOperator(without, boss.cookie, "GET", path)).json()).toEqual({
    isAvailable: false,
    address: null,
  });
  const refused = await asOperator(without, boss.cookie, "POST", path);
  expect(refused.status).toBe(409);
});
