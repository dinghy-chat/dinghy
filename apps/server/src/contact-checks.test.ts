import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { expect, test } from "vitest";
import { createTestDatabase } from "../test/database.ts";
import { SITE } from "../test/visitors.ts";
import { CampaignDefinitionSchema } from "./campaign-schemas.ts";
import { recheckCampaigns } from "./contact-checks.ts";
import * as schema from "./db/schema.ts";
import { campaign, operator, outboundMessage, visitor, workspaceMember } from "./db/schema.ts";
import { withWorkspace } from "./db/tenant.ts";
import { HOUR_MS } from "./time.ts";
import { createWorkspace } from "./workspaces.ts";

test("a goal checks one ID before locking and counts both messages in the window", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  await database.migrate();
  const owner = database.connect("migrator").db;
  const checks: { query: string; params: unknown[] }[] = [];
  const db = drizzle(database.connect("app").pool, {
    schema,
    logger: {
      logQuery(query, params) {
        if (query.includes('"goal_reached_at" is null')) checks.push({ query, params });
      },
    },
  });
  const { id: workspaceId } = await createWorkspace(db, "Goals", [SITE]);
  const authorOperatorId = randomUUID();
  const visitorId = randomUUID();
  const campaignId = randomUUID();
  const definition = CampaignDefinitionSchema.parse({
    key: "trial",
    name: "Trial",
    trigger: { type: "api" },
    message: { body: "Welcome" },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    rules: { goal: { field: "attributes.paid", op: "eq", value: true, within: "1d" } },
  });
  await owner
    .insert(operator)
    .values({ id: authorOperatorId, name: "Ada", email: "ada@example.com", emailVerified: true });
  await owner
    .insert(workspaceMember)
    .values({ workspaceId, operatorId: authorOperatorId, role: "owner" });
  await owner
    .insert(visitor)
    .values({ workspaceId, id: visitorId, userId: "ada", attributes: { paid: true } });
  await owner.insert(campaign).values({
    workspaceId,
    id: campaignId,
    authorOperatorId,
    definition,
    key: definition.key,
    name: definition.name,
    status: "live",
  });
  await owner.insert(outboundMessage).values(
    [48, 2, 1].map((hoursAgo) => ({
      workspaceId,
      campaignId,
      visitorId,
      authorOperatorId,
      clientId: randomUUID(),
      senderKind: "team" as const,
      body: "Welcome",
      ...definition.presentation,
      assignOnReply: false,
      sendEmail: false,
      status: "sent" as const,
      sentAt: new Date(Date.now() - hoursAgo * HOUR_MS),
    })),
  );

  await withWorkspace(db, workspaceId, (tx) => recheckCampaigns(tx, workspaceId, visitorId, "all"));
  expect(checks[0]?.query).toMatch(/^select "id" from "outbound_message" .* limit \$\d+$/);
  expect(checks[0]?.params.at(-1)).toBe(1);
  const rows = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ goal: outboundMessage.goalReachedAt })
      .from(outboundMessage)
      .where(
        and(
          eq(outboundMessage.workspaceId, workspaceId),
          eq(outboundMessage.campaignId, campaignId),
        ),
      )
      .orderBy(outboundMessage.sentAt),
  );
  expect(rows.map((row) => row.goal)).toEqual([null, expect.any(Date), expect.any(Date)]);
});
