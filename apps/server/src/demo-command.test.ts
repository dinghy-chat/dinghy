import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { runCli } from "../test/run-cli.ts";
import { fanOutAlerts } from "./alerts.ts";
import { CampaignDefinitionSchema } from "./campaign-schemas.ts";
import {
  campaign,
  invite,
  label,
  message,
  operator,
  savedReply,
  visitor,
  welcomeLink,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { CONVERSATIONS, ROUTINE_CONVERSATIONS } from "./demo-harbor.ts";
import { newBrowserToken, sha256Hex } from "./identity.ts";
import { appendMessage } from "./messages.ts";
import { createWorkspace } from "./workspaces.ts";

const STORY_CONVERSATIONS = CONVERSATIONS.length + ROUTINE_CONVERSATIONS.length;

let database: TestDatabase;
let db: Database;
let owner: Database;
let worker: Database;

/** `chat demo`, as the cloud's admin runs it on the migrate service. */
async function chat(...args: string[]) {
  const { code, stdout, stderr } = await runCli(["demo", ...args], {
    ADMIN_DATABASE_URL: database.adminUrl(),
  });
  return { code, out: stdout + stderr };
}

/** A visitor who says hello in a new conversation. */
async function visitorChat(workspaceId: string) {
  return withWorkspace(db, workspaceId, async (tx) => {
    const [guest] = await tx
      .insert(visitor)
      .values({ workspaceId, tokenHash: sha256Hex(newBrowserToken()) })
      .returning({ id: visitor.id });
    if (guest === undefined) throw new Error("No visitor");
    const { message } = await appendMessage(
      tx,
      workspaceId,
      { kind: "visitor", visitorId: guest.id },
      { clientId: randomUUID(), body: "Hello" },
    );
    return { visitorId: guest.id, conversationId: message.conversationId };
  });
}

/** A workspace with an owner, other members, and a chat, a label and a saved reply of its own. */
async function workspaceWithData(name: string, otherMembers = 0) {
  const space = await createWorkspace(db, name, ["https://site.example"]);
  const members = [];
  for (let index = 0; index <= otherMembers; index++) {
    const [row] = await owner
      .insert(operator)
      .values({ name: `${name} ${index}`, email: `${randomUUID()}@example.com` })
      .returning({ id: operator.id });
    if (row === undefined) throw new Error("No operator");
    members.push({
      workspaceId: space.id,
      operatorId: row.id,
      role: index === 0 ? ("owner" as const) : ("member" as const),
    });
  }
  await owner.insert(workspaceMember).values(members);
  await visitorChat(space.id);
  await withWorkspace(db, space.id, async (tx) => {
    await tx.insert(label).values({ workspaceId: space.id, name: "Old", color: "red" });
    await tx
      .insert(savedReply)
      .values({ workspaceId: space.id, shortcut: "old", body: "An old reply" });
  });
  return { id: space.id, ownerId: members[0]?.operatorId ?? "" };
}

/** What a workspace holds, read past row-level security. */
async function contents(workspaceId: string) {
  const result = await owner.execute<Record<string, number | string[]>>(sql`select
    (select count(*)::int from conversation where workspace_id = ${workspaceId}) as conversations,
    (select count(*)::int from message where workspace_id = ${workspaceId}) as messages,
    (select count(*)::int from visitor where workspace_id = ${workspaceId}) as visitors,
    (select count(*)::int from label where workspace_id = ${workspaceId}) as labels,
    (select count(*)::int from saved_reply where workspace_id = ${workspaceId}) as "savedReplies",
    array(select id from campaign where workspace_id = ${workspaceId}) as campaigns,
    (select count(*)::int from workspace_member
      where workspace_id = ${workspaceId} and removed_at is null) as members,
    (select count(*)::int from alert_delivery where workspace_id = ${workspaceId}) as alerts`);
  return result.rows[0];
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 5).db;
  owner = database.connect("migrator", 1).db;
  worker = database.connect("worker", 1).db;
}, 30_000);

afterAll(async () => {
  await database.drop();
});

describe("chat demo", () => {
  test("without --yes, it prints the plan and changes nothing", async () => {
    const review = await workspaceWithData("Dry Run");
    const before = await contents(review.id);
    const { code, out } = await chat(review.id);
    expect(code).toBe(0);
    expect(out).toContain("It deletes 1 conversations");
    expect(out).toContain("Teammates it adds: Kenji Watanabe, Amara Mensah, Lucía Fernández.");
    expect(out).toContain("This was a dry run");
    expect(await contents(review.id)).toEqual(before);
  });

  test("it refills one workspace, leaves another alone, and gives the same result twice", async () => {
    const review = await workspaceWithData("Harbor Coffee");
    const campaignId = randomUUID();
    const definition = CampaignDefinitionSchema.parse({
      key: "welcome",
      name: "Welcome",
      trigger: { type: "api" },
      message: { body: "Welcome!" },
      presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    });
    await owner.insert(campaign).values({
      workspaceId: review.id,
      id: campaignId,
      authorOperatorId: review.ownerId,
      key: definition.key,
      name: definition.name,
      definition,
    });
    const other = await workspaceWithData("Other");
    const untouched = await contents(other.id);

    const first = await chat(review.id, "--yes");
    expect(first.code, first.out).toBe(0);
    // The worker's step that turns events into pushes and emails finds nothing to send.
    while (await fanOutAlerts(worker, { push: true, telegram: false, email: true }));
    const filled = await contents(review.id);
    expect(filled).toMatchObject({
      conversations: STORY_CONVERSATIONS,
      labels: 4,
      savedReplies: 5,
      campaigns: [campaignId],
      members: 4,
      alerts: 0,
    });
    // The review account plays the story's owner, so its chats show as theirs.
    const [assigned] = (
      await owner.execute<{ count: number }>(sql`select count(*)::int as count from conversation
        where workspace_id = ${review.id} and assignee_operator_id = ${review.ownerId}`)
    ).rows;
    expect(assigned?.count).toBeGreaterThan(0);
    expect(await contents(other.id)).toEqual(untouched);

    const second = await chat(review.id, "--yes");
    expect(second.code, second.out).toBe(0);
    expect(second.out).toContain(
      "Teammates already here: Kenji Watanabe, Amara Mensah, Lucía Fernández.",
    );
    expect(await contents(review.id)).toEqual(filled);
    expect(await contents(other.id)).toEqual(untouched);
  }, 60_000);

  test("past the operator limit, the owner takes the lines of the teammates who do not fit", async () => {
    const full = await workspaceWithData("Full", 3);
    const { code, out } = await chat(full.id, "--yes");
    expect(code, out).toBe(0);
    expect(out).toContain("Teammates it adds: Kenji Watanabe.");
    expect(out).toContain("no room for Amara Mensah, Lucía Fernández");
    const lines = CONVERSATIONS.flatMap(({ lines }) => lines)
      .filter(([author]) => author === "amara" || author === "lucia")
      .map(([, body]) => body);
    expect(lines.length).toBeGreaterThan(0);
    const replies = await owner
      .select({ author: message.authorOperatorId })
      .from(message)
      .where(and(eq(message.workspaceId, full.id), inArray(message.body, lines)));
    expect(replies).toEqual(lines.map(() => ({ author: full.ownerId })));
    expect(await contents(full.id)).toMatchObject({
      conversations: STORY_CONVERSATIONS,
      members: 5,
    });
  }, 60_000);

  test("an open invite holds its seat, so the demo adds one teammate fewer", async () => {
    const invited = await workspaceWithData("Invited", 2);
    await owner.insert(invite).values({
      workspaceId: invited.id,
      tokenHash: sha256Hex(randomUUID()),
      role: "member",
      email: "invited@example.com",
      mailed: true,
      createdBy: invited.ownerId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const { code, out } = await chat(invited.id);
    expect(code, out).toBe(0);
    expect(out).toContain("Teammates it adds: Kenji Watanabe.");
    expect(out).toContain("no room for Amara Mensah, Lucía Fernández");
  });

  test("it keeps the welcome chat with Dinghy Cloud and its visitor", async () => {
    const review = await workspaceWithData("Welcomed");
    const founder = await workspaceWithData("Founder");
    const customerSide = await visitorChat(review.id);
    const founderSide = await visitorChat(founder.id);
    await owner.insert(welcomeLink).values({
      customerWorkspaceId: review.id,
      customerConversationId: customerSide.conversationId,
      founderWorkspaceId: founder.id,
      founderConversationId: founderSide.conversationId,
    });
    const dryRun = await chat(review.id);
    expect(dryRun.code, dryRun.out).toBe(0);
    expect(dryRun.out).toContain(
      "It keeps 1 welcome chats with Dinghy Cloud and their visitors, and deletes the rest of 2 conversations",
    );

    const { code, out } = await chat(review.id, "--yes");
    expect(code, out).toBe(0);
    const kept = await owner.execute<{ conversations: number; visitors: number }>(sql`select
      (select count(*)::int from conversation
        where workspace_id = ${review.id} and id = ${customerSide.conversationId}) as conversations,
      (select count(*)::int from visitor
        where workspace_id = ${review.id} and id = ${customerSide.visitorId}) as visitors`);
    expect(kept.rows[0]).toEqual({ conversations: 1, visitors: 1 });
    expect(await contents(review.id)).toMatchObject({ conversations: STORY_CONVERSATIONS + 1 });
    const links = await owner
      .select()
      .from(welcomeLink)
      .where(eq(welcomeLink.customerWorkspaceId, review.id));
    expect(links).toHaveLength(1);
  }, 60_000);

  test("it refuses a suspended workspace and deletes nothing", async () => {
    const suspended = await workspaceWithData("Suspended");
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, suspended.id));
    const before = await contents(suspended.id);
    const { code, out } = await chat(suspended.id, "--yes");
    expect(code).toBe(1);
    expect(out).toContain("Suspended cannot take new messages. Its state is suspended.");
    expect(await contents(suspended.id)).toEqual(before);
  });

  test("it refuses a workspace that does not exist", async () => {
    const { code, out } = await chat(randomUUID(), "--yes");
    expect(code).toBe(1);
    expect(out).toContain("Nothing was changed.");
  });
});
