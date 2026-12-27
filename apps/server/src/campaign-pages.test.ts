import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { addOperator } from "../test/operators.ts";
import { SITE } from "../test/visitors.ts";
import { createAuth } from "./auth.ts";
import { pageCampaigns } from "./campaign-pages.ts";
import { CampaignDefinitionSchema } from "./campaign-schemas.ts";
import * as schema from "./db/schema.ts";
import { campaign, visitor, workspace } from "./db/schema.ts";
import { withWorkspace } from "./db/tenant.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
});

afterAll(async () => {
  await database.drop();
});

test("the beat skips unnecessary reads and lists no page campaigns for a blocked visitor", async () => {
  const { pool } = database.connect("app");
  let reads = 0;
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery: () => {
        reads++;
      },
    },
  });
  const owner = database.connect("migrator").db;
  const { id: workspaceId } = await createWorkspace(db, "Pages", [SITE]);
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const { id: authorOperatorId } = await addOperator({ auth, owner, workspaceId });
  const visitorId = randomUUID();
  await owner.insert(visitor).values({ workspaceId, id: visitorId, userId: "visitor" });

  const listed = () =>
    withWorkspace(db, workspaceId, async (tx) => {
      // Count only the page campaign checks inside the beat's transaction.
      reads = 0;
      const pages = await pageCampaigns(tx, workspaceId, visitorId);
      return { pages, reads };
    });
  expect(await listed()).toEqual({ pages: [], reads: 1 });

  const definition = CampaignDefinitionSchema.parse({
    key: "pricing",
    name: "Pricing",
    trigger: { type: "page", url: "/pricing", seconds: 0 },
    audience: { field: "attributes.plan", op: "eq", value: "pro" },
    message: { body: "Need help?" },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
  });
  await owner.insert(campaign).values({
    workspaceId,
    authorOperatorId,
    key: definition.key,
    name: definition.name,
    status: "live",
    definition,
  });
  // The visitor is outside the audience, so there is no frequency check.
  expect(await listed()).toEqual({ pages: [], reads: 3 });

  const who = and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId));
  await owner
    .update(visitor)
    .set({ attributes: { plan: "pro" } })
    .where(who);
  expect((await listed()).pages).toHaveLength(1);
  await owner.update(visitor).set({ blockedAt: new Date() }).where(who);
  expect(await listed()).toEqual({ pages: [], reads: 2 });

  await owner
    .update(workspace)
    .set({ campaignsPausedAt: new Date() })
    .where(eq(workspace.id, workspaceId));
  expect(await listed()).toEqual({ pages: [], reads: 1 });
});
