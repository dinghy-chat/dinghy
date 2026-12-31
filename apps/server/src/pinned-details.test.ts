import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PINNED_DETAILS_MAX } from "../../../packages/widget/src/shared.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator, withKey } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { workspace } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;
let owner: Database;
let auth: Auth;
let app: App;

beforeAll(async () => {
  database = await createTestDatabase();
  const db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  const logger = pino({ level: "silent" });
  app = createApp({ db, logger, auth, checks: { postgres: ok, valkey: ok } });
}, 30_000);

afterAll(async () => {
  await database.drop();
});

/** A workspace with an owner and a member, and the change that pins a detail as one of them. */
async function team() {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const person = (role: "owner" | "member") =>
    signedInOperator({ app, auth, owner, workspaceId: space.id, role });
  const boss = await person("owner");
  const member = await person("member");
  const path = `/v1/operator/workspaces/${space.id}/pinned-details`;
  const pin = (name: string, pinned = true) =>
    asOperator(app, member.cookie, "PUT", path, { name, pinned });
  return { space, boss, member, path, pin };
}

describe("pinned details", () => {
  test("a member pins and unpins, and a teammate gets the names in the order they were pinned", async () => {
    const { space, boss, pin } = await team();
    await pin("plan");
    expect(await (await pin("company")).json()).toEqual({ pinnedDetails: ["plan", "company"] });
    // A repeat keeps the place.
    expect(await (await pin("plan")).json()).toEqual({ pinnedDetails: ["plan", "company"] });

    const me = await asOperator(app, boss.cookie, "GET", "/v1/operator/me");
    const { workspaces } = (await me.json()) as {
      workspaces: { workspaceId: string; pinnedDetails: string[] }[];
    };
    expect(workspaces.find((one) => one.workspaceId === space.id)?.pinnedDetails).toEqual([
      "plan",
      "company",
    ]);

    expect(await (await pin("plan", false)).json()).toEqual({ pinnedDetails: ["company"] });
    expect(await (await pin("plan", false)).json()).toEqual({ pinnedDetails: ["company"] });
  });

  test("teammates who pin at the same time all keep theirs", async () => {
    const { space, pin } = await team();
    const names = ["plan", "company", "seats", "teamRole"];
    await Promise.all(names.map((name) => pin(name)));
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, space.id));
    expect(row?.pinnedDetails.toSorted()).toEqual(names.toSorted());
  });

  test("a full list refuses one more, and still takes a repeat and an unpin", async () => {
    const { space, pin } = await team();
    const pinnedDetails = Array.from({ length: PINNED_DETAILS_MAX }, (_, index) => `d${index}`);
    await owner.update(workspace).set({ pinnedDetails }).where(eq(workspace.id, space.id));
    const refused = await pin("plan");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "pin_limit" } });
    expect((await pin("d0")).status).toBe(200);
    expect((await pin("d0", false)).status).toBe(200);
    expect((await pin("plan")).status).toBe(200);
  });

  test("an API key cannot pin", async () => {
    const { space, boss, path } = await team();
    const made = await asOperator(
      app,
      boss.cookie,
      "POST",
      `/v1/operator/workspaces/${space.id}/api-keys`,
      { name: "Helper bot" },
    );
    const { token } = (await made.json()) as { token: string };
    const refused = await withKey(app, token, "PUT", path, { name: "plan", pinned: true });
    expect([401, 403]).toContain(refused.status);
    const [row] = await owner.select().from(workspace).where(eq(workspace.id, space.id));
    expect(row?.pinnedDetails).toEqual([]);
  });
});
