import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { untilWaiting } from "../test/locks.ts";
import { SITE } from "../test/visitors.ts";
import { type CampaignRow, campaignRow } from "./campaign-checks.ts";
import { enterBatch, enterCampaign } from "./campaign-entry.ts";
import { runCampaignRuns } from "./campaign-runs.ts";
import { type CampaignDefinition, CampaignDefinitionSchema } from "./campaign-schemas.ts";
import {
  apiKey,
  businessHours,
  type CampaignStatus,
  campaign,
  campaignDay,
  campaignRun,
  contactEvent,
  conversation,
  event,
  operator,
  outboundMessage,
  visitor,
  webhook,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { lockForSend } from "./journey.ts";
import { noLive } from "./live.ts";
import { DAY_MS, HOUR_MS } from "./time.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

let database: TestDatabase;
let db: Database;
let workerDb: Database;
let owner: Database;
let member: string;
let formerMember: string;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app", 10).db;
  workerDb = database.connect("worker", 5).db;
  owner = database.connect("migrator").db;
  const people = await owner
    .insert(operator)
    .values([
      { name: "Ada", email: "ada@shipmail.example", emailVerified: true },
      { name: "Bob", email: "bob@shipmail.example", emailVerified: true },
    ])
    .returning({ id: operator.id });
  member = people[0]?.id ?? "";
  formerMember = people[1]?.id ?? "";
}, 30_000);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await database.drop();
});

/** A workspace with one member, and one who left. */
async function newSpace(name: string): Promise<NewWorkspace> {
  const space = await createWorkspace(db, name, [SITE]);
  await owner.insert(workspaceMember).values([
    { workspaceId: space.id, operatorId: member, role: "owner" },
    { workspaceId: space.id, operatorId: formerMember, role: "member", removedAt: new Date() },
  ]);
  return space;
}

const definitionOf = (parts: Record<string, unknown> = {}): CampaignDefinition =>
  CampaignDefinitionSchema.parse({
    key: `campaign-${randomUUID().slice(0, 8)}`,
    name: "Campaign",
    trigger: { type: "api" },
    message: { body: "Hello {{ firstName }}" },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    ...parts,
  });

type Author = { authorOperatorId: string } | { authorApiKeyId: string };

async function newCampaign(
  workspaceId: string,
  definition: CampaignDefinition,
  { status = "live", ...author }: { status?: CampaignStatus } & Author,
) {
  const [made] = await owner
    .insert(campaign)
    .values({ workspaceId, key: definition.key, name: "Campaign", status, definition, ...author })
    .returning({ id: campaign.id });
  if (made === undefined) throw new Error("The campaign insert returned no row");
  return made.id;
}

// The same rules as one contact at a time --------------------------------------------------------

/** Numbers that look random and are the same on each run, so a failure repeats (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const chance = (part: number) => next() < part;
  const upTo = (most: number) => Math.floor(next() * (most + 1));
  const pick = <T>(from: readonly T[]): T => {
    const one = from[Math.floor(next() * from.length)];
    if (one === undefined) throw new Error("Nothing to pick from");
    return one;
  };
  return { chance, upTo, pick };
}
type Random = ReturnType<typeof randomFrom>;

const SEED = 42;
const SCENARIOS = 16;
const CONTACTS = 30;
const ZONES = ["Europe/Paris", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland", null];

/** Contacts whose fields, conversations and events differ, some of them blocked. */
async function randomContacts(workspaceId: string, random: Random) {
  const contacts = await owner
    .insert(visitor)
    .values(
      Array.from({ length: CONTACTS }, () => ({
        workspaceId,
        ...(random.chance(0.7) ? { userId: randomUUID() } : { tokenHash: randomUUID() }),
        name: random.pick(["Ada Lovelace", " Bob ", "", null]),
        email: random.chance(0.6) ? `${randomUUID()}@example.com` : null,
        locale: random.pick(["en", "fr", "de", null] as const),
        country: random.pick(["FR", "US", null]),
        timeZone: random.pick(ZONES),
        blockedAt: random.chance(0.08) ? new Date() : null,
        attributes: {
          plan: random.pick(["pro", "free", null]),
          ...(random.chance(0.5) && { seats: random.upTo(9) }),
        },
      })),
    )
    .returning({ id: visitor.id });
  const ids = contacts.map((one) => one.id);
  const talked = ids.filter(() => random.chance(0.4));
  const conversations = await owner
    .insert(conversation)
    .values(
      talked.map((visitorId) => ({
        workspaceId,
        visitorId,
        status: random.pick(["open", "closed"] as const),
        humanSince: random.chance(0.3) ? new Date() : null,
      })),
    )
    .returning({ id: conversation.id, visitorId: conversation.visitorId });
  await owner.insert(contactEvent).values(
    ids
      .filter(() => random.chance(0.4))
      .map((visitorId) => ({
        workspaceId,
        visitorId,
        name: "export.finished",
        count: 1 + random.upTo(5),
        firstAt: new Date(Date.now() - 90 * HOUR_MS),
        lastAt: new Date(Date.now() - random.upTo(80) * HOUR_MS),
      })),
  );
  return { ids, conversations: new Map(conversations.map((one) => [one.visitorId, one.id])) };
}

function randomCondition(random: Random, inCampaign: boolean): Record<string, unknown> {
  const rules = [
    { field: "attributes.plan", op: "eq", value: "pro" },
    { field: "attributes.plan", op: "ne", value: "free" },
    { field: "attributes.seats", op: "gt", value: 4 },
    { field: "email", op: "exists" },
    { field: "country", op: "in", value: ["FR"] },
    { field: "hasChatted", op: "eq", value: true },
    { field: "events.export.finished.count", op: "gte", value: 3 },
    { field: "events.export.finished.lastAt", op: "older_than", value: "2d" },
    ...(inCampaign ? [{ field: "repliedToCampaign", op: "eq", value: true }] : []),
  ];
  const one = random.pick(rules);
  const group = random.pick(["all", "any", "not", null, null]);
  if (group === null) return one;
  return group === "not" ? { not: one } : { [group]: [one, random.pick(rules)] };
}

/** Any campaign that starts `on_reply`, with each rule there or not. */
function randomDefinition(random: Random) {
  const maybe = (part: number, value: Record<string, unknown>) =>
    random.chance(part) ? value : {};
  const sender = () =>
    maybe(0.5, {
      sender: random.pick([
        "team",
        { operatorId: member },
        { operatorId: formerMember },
        { email: "ADA@shipmail.example" },
      ]),
    });
  const message = (body: string) => ({
    body,
    ...sender(),
    ...maybe(0.5, {
      buttons: [
        { label: "Yes", value: "yes" },
        { label: "No", dismiss: true, value: "no" },
      ],
    }),
    ...maybe(0.5, { translations: { fr: { body: "Bonjour {{ firstName }}" } } }),
  });
  const time = () => `${String(random.upTo(23)).padStart(2, "0")}:30`;
  const [from, to] = [time(), time()];
  return definitionOf({
    message: message("Hi {{ firstName }} {{ attributes.plan }}"),
    ...maybe(0.6, { audience: randomCondition(random, false) }),
    ...maybe(0.5, {
      variants: [
        { key: "a", weight: 2, message: message("Version A for {{ email }}") },
        { key: "b", weight: 1 },
        { key: "c", weight: 1, control: true },
      ],
    }),
    presentation: {
      startConversation: "on_reply",
      show: random.pick(["badge", "preview"]),
      ifConversationOpen: random.pick(["skip", "hold", "join"]),
    },
    delivery: {
      sendEmail: random.chance(0.3),
      ...maybe(0.3, { emailIfUnread: "1d" }),
      ...maybe(0.3, { expiresIn: "7d" }),
      ...maybe(0.3, { assignOnReply: random.chance(0.5) }),
    },
    rules: {
      frequency: random.pick(["once", { every: "1d" }]),
      businessHours: random.chance(0.3),
      endsAt: null,
      ...maybe(0.3, { exitWhen: randomCondition(random, true) }),
      ...maybe(0.3, { goal: { ...randomCondition(random, true), within: "7d" } }),
      ...(from !== to && maybe(0.4, { sendWindow: { from, to } })),
    },
  });
}

/** Messages the contacts already have, from this campaign, from another one or by hand. */
async function randomHistory(
  workspaceId: string,
  campaignIds: (string | null)[],
  { ids, conversations }: Awaited<ReturnType<typeof randomContacts>>,
  random: Random,
) {
  const ago = () => new Date(Date.now() - random.upTo(72) * HOUR_MS);
  const rows = ids.flatMap((visitorId) =>
    Array.from({ length: random.pick([0, 0, 1, 2, 7]) }, () => {
      const status = random.pick(["scheduled", "sent", "delivered", "read", "cancelled"] as const);
      const campaignId = random.pick(campaignIds);
      return {
        workspaceId,
        visitorId,
        campaignId,
        authorOperatorId: member,
        senderKind: "team" as const,
        body: "Before",
        startConversation: "on_reply" as const,
        show: "badge" as const,
        ifConversationOpen: "hold" as const,
        assignOnReply: false,
        sendEmail: false,
        clientId: randomUUID(),
        status,
        statusReason:
          status === "cancelled"
            ? random.pick(["control_group", "cancelled_by_request"] as const)
            : null,
        createdAt: ago(),
        sentAt: status === "scheduled" ? null : ago(),
        repliedAt: random.chance(0.1) ? ago() : null,
        goalReachedAt: campaignId !== null && random.chance(0.1) ? ago() : null,
        conversationId: random.chance(0.3) ? (conversations.get(visitorId) ?? null) : null,
      };
    }),
  );
  if (rows.length > 0) await owner.insert(outboundMessage).values(rows);
}

class RolledBack extends Error {}

/** What one way to enter the contacts writes, with no ID it made up, then rolls it all back. */
async function writesOf(
  workspaceId: string,
  campaignId: string,
  visitorIds: string[],
  enter: (tx: Transaction, found: CampaignRow, botsPaused: boolean) => Promise<unknown>,
) {
  let writes: unknown;
  await withWorkspace(db, workspaceId, async (tx) => {
    const { botsPaused } = await lockForSend(tx, workspaceId, visitorIds);
    const found = await campaignRow(tx, workspaceId, eq(campaign.id, campaignId));
    if (found === undefined) throw new Error("The campaign is missing");
    const [before] = await tx.select({ seq: workspace.eventSeq }).from(workspace);
    const known = new Set(
      (await tx.select({ id: outboundMessage.id }).from(outboundMessage)).map((row) => row.id),
    );
    await enter(tx, found, botsPaused);
    const rows = (
      await tx.select().from(outboundMessage).orderBy(asc(outboundMessage.visitorId))
    ).filter((row) => !known.has(row.id));
    const events = await tx
      .select()
      .from(event)
      .where(sql`${event.seq} > ${before?.seq}`)
      .orderBy(asc(event.seq));
    const [after] = await tx.select({ seq: workspace.eventSeq }).from(workspace);
    const visitorOf = new Map(rows.map((row) => [row.id, row.visitorId]));
    writes = {
      rows: rows.map(({ id: _, clientId, createdAt: __, ...row }) => ({
        ...row,
        clientId: clientId.replace(/[^:]+$/, "<random>"),
      })),
      events: events.map(({ seq, payload, createdAt: _, ...one }) => {
        const { outboundMessageId, ...rest } = payload as { outboundMessageId: string };
        return {
          ...one,
          place: seq - (before?.seq ?? 0n),
          payload: { ...rest, message: visitorOf.get(outboundMessageId) },
        };
      }),
      taken: (after?.seq ?? 0n) - (before?.seq ?? 0n),
      days: await tx
        .select()
        .from(campaignDay)
        .where(eq(campaignDay.campaignId, campaignId))
        .orderBy(asc(campaignDay.variant)),
    };
    throw new RolledBack();
  }).catch((error: unknown) => {
    if (!(error instanceof RolledBack)) throw error;
  });
  return writes as {
    rows: { status: string; statusReason: string | null }[];
    events: unknown[];
    taken: bigint;
    days: unknown[];
  };
}

describe("a batch of a run", () => {
  test("writes what each contact alone would, for random campaigns and contacts", async () => {
    const random = randomFrom(SEED);
    const outcomes = new Set<string>();
    // One clock for both ways, so the times they write are the same ones. It stands at noon, so a
    // run at another hour meets the same send windows.
    const noon = Date.now() - (Date.now() % DAY_MS) + DAY_MS / 2;
    vi.useFakeTimers({ toFake: ["Date"], now: noon });
    for (let scenario = 0; scenario < SCENARIOS; scenario += 1) {
      const space = await newSpace(`Company ${scenario}`);
      const keys = await owner
        .insert(apiKey)
        .values(
          (["send", "send", "send", "draft"] as const).map((replyMode, index) => ({
            workspaceId: space.id,
            name: "Server",
            tokenHash: randomUUID(),
            replyMode,
            permissions: index === 0 ? [] : (["send_as_member", "send_email"] as const).slice(),
            revokedAt: index === 1 ? new Date() : null,
            createdBy: member,
          })),
        )
        .returning({ id: apiKey.id });
      const author: Author = random.pick([
        { authorOperatorId: member },
        { authorOperatorId: member },
        { authorOperatorId: formerMember },
        { authorOperatorId: formerMember },
        ...keys.map((key) => ({ authorApiKeyId: key.id })),
      ]);
      const hours = random.pick([[], [["00:00", "24:00"]]] as [string, string][][]);
      const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
      await owner.insert(businessHours).values({
        workspaceId: space.id,
        enabled: true,
        timeZone: "Europe/Paris",
        week: { ...Object.fromEntries(days.map((day) => [day, hours])) } as never,
      });
      if (random.chance(0.5)) {
        await owner.insert(webhook).values({
          workspaceId: space.id,
          url: "https://hook.example.com",
          secret: "whsec_test",
          events: ["outbound_message.sent"],
          createdByOperatorId: member,
        });
      }
      await owner
        .update(workspace)
        .set({
          campaignGapHours: random.pick([0, 24]),
          botsPausedAt: random.chance(0.3) ? new Date() : null,
          suspendedAt: random.chance(0.1) ? new Date() : null,
          campaignsPausedAt: random.chance(0.1) ? new Date() : null,
        })
        .where(eq(workspace.id, space.id));
      const contacts = await randomContacts(space.id, random);
      const definition = randomDefinition(random);
      const id = await newCampaign(space.id, definition, {
        status: random.pick(["live", "live", "live", "live", "live", "paused", "ended"] as const),
        ...author,
      });
      const other = await newCampaign(space.id, definitionOf(), { authorOperatorId: member });
      await randomHistory(space.id, [id, other, null], contacts, random);
      const options = { runId: null, delay: random.chance(0.2) ? "1h" : undefined };
      const ids = contacts.ids.toSorted();

      const alone = await writesOf(space.id, id, ids, async (tx, found, botsPaused) => {
        for (const visitorId of ids) {
          await enterCampaign(tx, space.id, found, visitorId, { botsPaused, options });
        }
      });
      const together = await writesOf(space.id, id, ids, (tx, found, botsPaused) =>
        enterBatch(tx, space.id, found, ids, { botsPaused, options }),
      );
      expect(together, `scenario ${scenario}: ${JSON.stringify(definition)}`).toEqual(alone);
      if (alone.rows.length < ids.length) outcomes.add("left out");
      for (const { status, statusReason } of alone.rows) {
        outcomes.add(`${status} ${statusReason ?? ""}`.trim());
      }
    }
    // The contacts met every rule, not only the plain send.
    expect([...outcomes]).toEqual(
      expect.arrayContaining([
        "left out",
        "sent",
        "scheduled",
        "scheduled outside_business_hours",
        "scheduled permission_revoked",
        "scheduled workspace_inactive",
        "cancelled audience_unmatched",
        "cancelled campaign_ended",
        "cancelled control_group",
        "cancelled frequency_capped",
        "cancelled goal_reached",
        "cancelled permission_revoked",
        "cancelled unless_matched",
      ]),
    );
  }, 60_000);
});

describe("a run", () => {
  const CONTACTS_IN_RUN = 90;

  /** A run over 90 contacts that have no message yet. */
  async function newRun() {
    const space = await newSpace("Shipmail");
    await owner.insert(visitor).values(
      Array.from({ length: CONTACTS_IN_RUN }, () => ({
        workspaceId: space.id,
        userId: randomUUID(),
      })),
    );
    const campaignId = await newCampaign(space.id, definitionOf(), { authorOperatorId: member });
    await owner
      .insert(campaignRun)
      .values({ workspaceId: space.id, campaignId, occurrence: new Date() });
    return { space, campaignId };
  }

  const messagesOf = (campaignId: string) =>
    owner.select().from(outboundMessage).where(eq(outboundMessage.campaignId, campaignId));

  /** Each contact has one sent message, with one event, and the results count each once. */
  async function expectEachOnce(workspaceId: string, campaignId: string) {
    const rows = await messagesOf(campaignId);
    expect(rows).toHaveLength(CONTACTS_IN_RUN);
    expect(new Set(rows.map((row) => row.visitorId)).size).toBe(CONTACTS_IN_RUN);
    expect(new Set(rows.map((row) => row.status))).toEqual(new Set(["sent"]));
    const events = await owner.select().from(event).where(eq(event.workspaceId, workspaceId));
    const named = events
      .filter((one) => one.kind === "outbound_message.sent")
      .map((one) => (one.payload as { outboundMessageId: string }).outboundMessageId);
    expect(named.toSorted()).toEqual(rows.map((row) => row.id).toSorted());
    const days = await owner
      .select()
      .from(campaignDay)
      .where(eq(campaignDay.campaignId, campaignId));
    expect(days.reduce((sum, day) => sum + day.entered, 0)).toBe(CONTACTS_IN_RUN);
    expect(days.reduce((sum, day) => sum + day.sent, 0)).toBe(CONTACTS_IN_RUN);
  }

  test("reaches each contact once with two workers at once", async () => {
    const { space, campaignId } = await newRun();
    const work = async () => {
      let idle = 0;
      // A worker that finds the run taken looks again, as the real one does on its next pass.
      while (idle < 5) idle = (await runCampaignRuns(workerDb, db, noLive, 5)) ? 0 : idle + 1;
    };
    await Promise.all([work(), work()]);
    while (await runCampaignRuns(workerDb, db, noLive, 5)) {
      /* The last contacts, when both workers gave up while the other held the run. */
    }
    await expectEachOnce(space.id, campaignId);
  });

  test("goes on past a contact who got a cancelled message of the run from a merge", async () => {
    const { space, campaignId } = await newRun();
    const [run] = await owner
      .select()
      .from(campaignRun)
      .where(eq(campaignRun.campaignId, campaignId));
    const [merged] = await owner
      .select({ id: visitor.id })
      .from(visitor)
      .where(eq(visitor.workspaceId, space.id))
      .orderBy(asc(visitor.id))
      .offset(40)
      .limit(1);
    await owner.insert(outboundMessage).values({
      workspaceId: space.id,
      visitorId: merged?.id ?? "",
      authorOperatorId: member,
      senderKind: "team",
      startConversation: "on_reply",
      show: "badge",
      ifConversationOpen: "skip",
      assignOnReply: false,
      sendEmail: false,
      clientId: randomUUID(),
      status: "cancelled",
      statusReason: "frequency_capped",
      campaignId,
      campaignRunId: run?.id,
    });
    while (await runCampaignRuns(workerDb, db, noLive, 5)) {
      /* Each pass runs a few batches. */
    }
    const rows = await messagesOf(campaignId);
    expect(rows).toHaveLength(CONTACTS_IN_RUN);
    expect(rows.filter((row) => row.status === "sent")).toHaveLength(CONTACTS_IN_RUN - 1);
  });

  test("a pause that commits while a batch waits for the lock writes nothing, and the resume goes on", async () => {
    const { space, campaignId } = await newRun();
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready = () => {};
    const locked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const pausing = withWorkspace(db, space.id, async (tx) => {
      await lockForSend(tx, space.id, []);
      await tx.update(campaign).set({ status: "paused" }).where(eq(campaign.id, campaignId));
      ready();
      await released;
    });
    await locked;
    // The batch read the campaign as live, and now waits for the workspace.
    const running = runCampaignRuns(workerDb, db, noLive, 5);
    await untilWaiting(db);
    release();
    await pausing;
    await running;
    expect(await messagesOf(campaignId)).toHaveLength(0);
    await owner.update(campaign).set({ status: "live" }).where(eq(campaign.id, campaignId));
    while (await runCampaignRuns(workerDb, db, noLive, 5)) {
      /* Each pass runs a few batches. */
    }
    await expectEachOnce(space.id, campaignId);
  });
});
