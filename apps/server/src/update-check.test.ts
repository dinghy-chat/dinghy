import { pino } from "pino";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { isNewer, type LatestRelease } from "./update-check.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
}, 30_000);

afterAll(() => database.drop());

async function server(latestRelease: LatestRelease) {
  const db = database.connect("app").db;
  const owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  const app = createApp({
    db,
    logger: pino({ level: "silent" }),
    auth,
    latestRelease,
    checks: { postgres: ok, valkey: ok },
  });
  const { id: workspaceId } = await createWorkspace(owner, "Acme", [SITE]);
  const check = async (role: "owner" | "admin") => {
    const { cookie } = await signedInOperator({ app, auth, owner, workspaceId, role });
    return asOperator(app, cookie, "GET", `/v1/operator/workspaces/${workspaceId}/update`);
  };
  return { check };
}

test("a version is compared number by number", () => {
  expect(isNewer("1.10.0", "1.9.9")).toBe(true);
  expect(isNewer("1.9.9", "1.10.0")).toBe(false);
  expect(isNewer("1.2.3", "1.2.3")).toBe(false);
  expect(isNewer("2.0.0", "1.99.99")).toBe(true);
});

test("only an owner can check, and the next check serves the cached release", async () => {
  let asked = 0;
  const url = "https://github.com/dinghy-chat/dinghy/releases/tag/v999.0.0";
  const { check } = await server(async () => {
    asked += 1;
    return { tag_name: "v999.0.0", html_url: url };
  });
  expect((await check("admin")).status).toBe(403);
  expect(asked).toBe(0);
  const answer = await check("owner");
  expect(answer.status).toBe(200);
  const release = await answer.json();
  expect(release).toMatchObject({ latest: "999.0.0", isNewer: true, url });
  const cached = await check("owner");
  expect(cached.status).toBe(200);
  expect(await cached.json()).toEqual(release);
  expect(asked).toBe(1);
});

test("a failed check says so, and the next one asks again", async () => {
  let asked = 0;
  const { check } = await server(async () => {
    asked += 1;
    throw new Error("GitHub answered 503");
  });
  const answer = await check("owner");
  expect(answer.status).toBe(502);
  expect(await answer.json()).toMatchObject({ error: { code: "update_check_failed" } });
  await check("owner");
  expect(asked).toBe(2);
});
