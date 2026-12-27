import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import type { Database } from "./db/tenant.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let auth: Auth;
let app: App;
let valkey: Redis;
let workspaceId: string;

const post = (path: string, body: unknown, cookie: string) =>
  asOperator(app, cookie, "POST", path, body);

const newOperator = (email: string) =>
  signedInOperator({ app, auth, owner, email, name: "Anna", workspaceId, role: "member" });

const me = async (cookie: string) => app.request("/v1/operator/me", { headers: { cookie } });

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  await new Promise((resolve) => valkey.once("ready", resolve));
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({ db, logger, valkey, checks: { postgres: ok, valkey: ok }, auth });
  workspaceId = (await createWorkspace(db, "Acme", ["https://app.example.com"])).id;
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await database.drop();
});

describe("your name", () => {
  test("an operator changes their own name, and the team list shows it", async () => {
    const { cookie } = await newOperator("name@example.com");
    expect((await post("/v1/auth/update-user", { name: "Anna Berg" }, cookie)).status).toBe(200);
    expect(await (await me(cookie)).json()).toMatchObject({ name: "Anna Berg" });
    const team = await app.request(`/v1/operator/workspaces/${workspaceId}/members`, {
      headers: { cookie },
    });
    const { members } = (await team.json()) as { members: { email: string; name: string }[] };
    expect(members.find((member) => member.email === "name@example.com")?.name).toBe("Anna Berg");
  });

  test.each([
    ["an empty name", { name: "" }],
    ["a name of only spaces", { name: "   " }],
    ["a name with spaces around it", { name: " Anna " }],
    ["a name over 100 characters", { name: "a".repeat(101) }],
    ["another field", { name: "Anna", image: "https://evil.example/x.png" }],
    ["an email change", { name: "Anna", email: "other@example.com" }],
  ])("%s is refused", async (_, body) => {
    const email = `bad-${crypto.randomUUID()}@example.com`;
    const { cookie } = await newOperator(email);
    expect((await post("/v1/auth/update-user", body, cookie)).status).toBe(400);
    expect(await (await me(cookie)).json()).toMatchObject({ name: "Anna", email });
  });

  test("a name change needs a session", async () => {
    expect((await post("/v1/auth/update-user", { name: "Nobody" }, "")).status).toBe(401);
  });
});
