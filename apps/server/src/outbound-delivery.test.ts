import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { SITE } from "../test/visitors.ts";
import { CampaignDefinitionSchema } from "./campaign-schemas.ts";
import { upsertContactAndRecheck } from "./contact-checks.ts";
import * as schema from "./db/schema.ts";
import { campaignDay, event, outboundMessage } from "./db/schema.ts";
import { withWorkspace } from "./db/tenant.ts";
import { noLive } from "./live.ts";
import { runDueOutbound } from "./outbound.ts";
import { DAY_MS } from "./time.ts";
import { createWorkspace } from "./workspaces.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
});

afterAll(() => database.drop());

test.each([
  { ifConversationOpen: "hold", emailIfUnread: undefined },
  { ifConversationOpen: "skip", emailIfUnread: "1d" },
])(
  "a scheduled send writes once and leaves $ifConversationOpen to the widget",
  async ({ ifConversationOpen, emailIfUnread }) => {
    const owner = database.connect("migrator").db;
    const worker = database.connect("worker").db;
    const queries: string[] = [];
    const writer = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
    });
    const { id: workspaceId } = await createWorkspace(writer, "Support", [SITE]);
    const authorOperatorId = randomUUID();
    await owner.insert(schema.operator).values({
      id: authorOperatorId,
      name: "Ada",
      email: `${authorOperatorId}@example.com`,
      emailVerified: true,
    });
    await owner
      .insert(schema.workspaceMember)
      .values({ workspaceId, operatorId: authorOperatorId, role: "owner" });
    const definition = CampaignDefinitionSchema.parse({
      key: "welcome",
      name: "Welcome",
      trigger: { type: "match", delay: "1h" },
      message: { body: "Welcome" },
      presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen },
      delivery: { emailIfUnread },
    });
    await owner.insert(schema.campaign).values({
      workspaceId,
      authorOperatorId,
      key: definition.key,
      name: definition.name,
      status: "live",
      definition,
    });
    const { visitorId } = await withWorkspace(writer, workspaceId, (tx) =>
      upsertContactAndRecheck(tx, workspaceId, randomUUID(), { name: "Sam" }, Date.now()),
    );
    await owner.insert(schema.conversation).values({ workspaceId, visitorId });
    const target = eq(outboundMessage.workspaceId, workspaceId);
    const past = new Date(Date.now() - 1000);
    const [scheduled] = await owner
      .update(outboundMessage)
      .set({ dueAt: past })
      .where(target)
      .returning();
    expect(scheduled?.status).toBe("scheduled");

    queries.length = 0;
    await runDueOutbound(worker, writer, noLive, 1);
    expect(queries.filter((q) => q.startsWith('update "outbound_message"'))).toHaveLength(1);
    expect(queries.filter((q) => q.includes('from "conversation"'))).toHaveLength(0);
    const [sent] = await owner.select().from(outboundMessage).where(target);
    if (!sent?.sentAt) throw new Error("The worker did not send the message");
    const deadline = emailIfUnread ? new Date(sent.sentAt.getTime() + DAY_MS) : null;
    expect(sent).toMatchObject({
      status: "sent",
      statusReason: null,
      conversationId: null,
      dueAt: deadline,
      emailIfUnreadAt: deadline,
    });
    expect(
      await owner.$count(
        event,
        and(eq(event.workspaceId, workspaceId), eq(event.kind, "outbound_message.sent")),
      ),
    ).toBe(1);
    const days = await owner
      .select()
      .from(campaignDay)
      .where(eq(campaignDay.workspaceId, workspaceId));
    expect(days.reduce((sum, day) => sum + day.sent, 0)).toBe(1);

    // Without an address the worker clears the deadline and leaves the message for the widget.
    if (emailIfUnread) {
      await owner.update(outboundMessage).set({ emailIfUnreadAt: past, dueAt: past }).where(target);
      await runDueOutbound(worker, writer, noLive, 1);
      expect(await owner.select().from(outboundMessage).where(target)).toMatchObject([
        { status: "sent", dueAt: null, conversationId: null },
      ]);
    }
  },
);
