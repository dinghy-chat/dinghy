import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { addOperator, signIn } from "../test/operators.ts";
import { type AnalyticsResult, readAnalytics } from "./analytics.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { apiKey, conversation, message, operator, visitor } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { isTimeZone } from "./time.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const ORIGIN = new URL(PUBLIC_URL).origin;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let auth: Auth;
let app: App;
let seq = 0n;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({ db, logger, auth, checks: { postgres: ok, valkey: ok } });
}, 30_000);

afterAll(async () => {
  await database.drop();
});

async function person(workspaceId: string, name: string, role: "owner" | "member" = "owner") {
  const added = await addOperator({ auth, owner, name, workspaceId, role });
  return { id: added.id, cookie: await signIn(app, auth, added.email) };
}

/** The reply delay starts when the visitor writes, even if the team wrote first. */
async function seed(
  workspaceId: string,
  {
    startedAt,
    outreach,
    reply,
    status = "open",
  }: {
    startedAt: Date;
    outreach?: { by: string; visitorAfterMs?: number };
    reply?: { by: string; afterMs: number };
    status?: "open" | "closed";
  },
) {
  const [made] = await owner
    .insert(visitor)
    .values({ workspaceId, tokenHash: randomUUID() })
    .returning({ id: visitor.id });
  const visitorId = made?.id ?? "";
  const [started] = await owner
    .insert(conversation)
    .values({
      workspaceId,
      visitorId,
      status,
      startedBy: outreach ? "team" : "visitor",
      createdAt: startedAt,
      updatedAt: startedAt,
    })
    .returning({ id: conversation.id });
  const conversationId = started?.id ?? "";
  const line = (at: Date, author: { visitorId: string } | { operatorId: string }) => {
    seq += 1n;
    return {
      workspaceId,
      conversationId,
      seq,
      kind: "text" as const,
      clientId: randomUUID(),
      body: "hello",
      createdAt: at,
      ...("visitorId" in author
        ? { authorVisitorId: author.visitorId }
        : { authorOperatorId: author.operatorId }),
    };
  };
  let askedAt = startedAt;
  if (outreach) {
    await owner.insert(message).values(line(startedAt, { operatorId: outreach.by }));
    if (outreach.visitorAfterMs === undefined) return conversationId;
    askedAt = new Date(startedAt.getTime() + outreach.visitorAfterMs);
  }
  await owner.insert(message).values(line(askedAt, { visitorId }));
  if (reply !== undefined) {
    const at = new Date(askedAt.getTime() + reply.afterMs);
    await owner.insert(message).values(line(at, { operatorId: reply.by }));
    // A later reply by someone else changes nothing: only the first one counts.
    await owner
      .insert(message)
      .values(line(new Date(at.getTime() + MINUTE), { operatorId: reply.by }));
  }
  return conversationId;
}

async function analytics(
  workspaceId: string,
  cookie: string,
  query: string,
): Promise<{ status: number; body: AnalyticsResult }> {
  const response = await app.request(`/v1/operator/workspaces/${workspaceId}/analytics?${query}`, {
    headers: { cookie, origin: ORIGIN },
  });
  return { status: response.status, body: (await response.json()) as AnalyticsResult };
}

/** The weekday (0 is Monday) and hour of an instant in a time zone, as the browser sees it. */
function cellOf(at: Date, timeZone: string): [number, number] {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  return [["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(weekday), hour];
}

const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);

const total = (grid: number[][]) => grid.flat().reduce((sum, value) => sum + value, 0);

test("ratings count each chat once, by its newest answer", async () => {
  const space = await createWorkspace(db, "Rated", []);
  const rae = await person(space.id, "Rae");
  const startedAt = new Date(Date.now() - DAY);
  const rate = async (ratings: ("good" | "bad")[]) => {
    const conversationId = await seed(space.id, { startedAt });
    for (const rating of ratings) {
      seq += 1n;
      await owner.insert(message).values({
        workspaceId: space.id,
        conversationId,
        seq,
        kind: "closed",
        clientId: randomUUID(),
        authorOperatorId: rae.id,
        metadata: { rating },
      });
    }
  };
  await rate(["good"]);
  // Closed twice: the second answer is what counts.
  await rate(["good", "bad"]);
  await rate([]);
  const { body } = await analytics(space.id, rae.cookie, "days=7&tz=UTC");
  expect(body.ratings).toEqual({ good: 1, bad: 1 });
});

describe("an empty workspace", () => {
  test("has a day for each day of the period, and no numbers to show", async () => {
    const space = await createWorkspace(db, "Empty", []);
    const { cookie } = await person(space.id, "Eve");
    const { status, body } = await analytics(space.id, cookie, "days=7&tz=Europe/Paris");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      days: 7,
      timeZone: "Europe/Paris",
      started: 0,
      closed: 0,
      answered: 0,
      firstReply: { medianSeconds: null, p90Seconds: null, fast: 0 },
      previous: { started: 0, firstReply: { medianSeconds: null, fast: 0 } },
      repliers: [],
    });
    expect(body.perDay).toHaveLength(7);
    expect(body.perDay.every((day) => day.conversations === 0)).toBe(true);
    expect(body.perDay.at(-1)?.date).toBe(localDate(new Date(), "Europe/Paris"));
    expect(body.hours).toHaveLength(7);
    expect(body.hours.every((day) => day.length === 24)).toBe(true);
    expect(total(body.hours)).toBe(0);
  });
});

describe("a workspace with conversations", () => {
  let space: NewWorkspace;
  let sam: { id: string; cookie: string };
  let lea: { id: string; cookie: string };
  const now = Date.now();
  const recent = new Date(now - 60 * MINUTE);

  beforeAll(async () => {
    space = await createWorkspace(db, "Busy", []);
    sam = await person(space.id, "Sam");
    lea = await person(space.id, "Lea", "member");
    await seed(space.id, {
      startedAt: recent,
      reply: { by: sam.id, afterMs: MINUTE },
      status: "closed",
    });
    await seed(space.id, {
      startedAt: new Date(now - 2 * DAY),
      reply: { by: sam.id, afterMs: 10 * MINUTE },
    });
    await seed(space.id, {
      startedAt: new Date(now - 3 * DAY),
      reply: { by: lea.id, afterMs: 2 * MINUTE },
      status: "closed",
    });
    await seed(space.id, { startedAt: new Date(now - 4 * DAY) });
    // In the 30-day period only.
    await seed(space.id, {
      startedAt: new Date(now - 20 * DAY),
      reply: { by: lea.id, afterMs: 30_000 },
      status: "closed",
    });
    // In the 7-day period just before the last 7 days.
    await seed(space.id, {
      startedAt: new Date(now - 10 * DAY),
      reply: { by: sam.id, afterMs: 4 * MINUTE },
    });
    // In no period, nor in the 90 days before the 90-day one.
    await seed(space.id, {
      startedAt: new Date(now - 200 * DAY),
      reply: { by: sam.id, afterMs: 30 * MINUTE },
    });
    // In the 90 days before the 90-day period only.
    await seed(space.id, {
      startedAt: new Date(now - 100 * DAY),
      reply: { by: sam.id, afterMs: 1000 },
    });
  }, 30_000);

  test("counts the conversations started, closed and answered in the period", async () => {
    const week = (await analytics(space.id, sam.cookie, "days=7&tz=UTC")).body;
    expect([week.started, week.closed, week.answered]).toEqual([4, 2, 3]);
    const month = (await analytics(space.id, sam.cookie, "days=30&tz=UTC")).body;
    expect([month.started, month.closed, month.answered]).toEqual([6, 3, 5]);
    const quarter = (await analytics(space.id, sam.cookie, "days=90&tz=UTC")).body;
    expect(quarter.started).toBe(6);
  });

  test("gives the same numbers for the period just before, to compare with", async () => {
    const week = (await analytics(space.id, sam.cookie, "days=7&tz=UTC")).body;
    expect(week.previous).toEqual({
      started: 1,
      withVisitor: 1,
      firstReply: { medianSeconds: 240, fast: 1 },
    });
    const month = (await analytics(space.id, sam.cookie, "days=30&tz=UTC")).body;
    expect(month.previous).toEqual({
      started: 0,
      withVisitor: 0,
      firstReply: { medianSeconds: null, fast: 0 },
    });
    const quarter = (await analytics(space.id, sam.cookie, "days=90&tz=UTC")).body;
    expect(quarter.previous).toEqual({
      started: 1,
      withVisitor: 1,
      firstReply: { medianSeconds: 1, fast: 1 },
    });
  });

  test("gives the median and 90th percentile of the first reply, and how many came within 5 minutes", async () => {
    const { firstReply } = (await analytics(space.id, sam.cookie, "days=7&tz=UTC")).body;
    // Waits of 60, 120 and 600 seconds. The 90th percentile is interpolated, as Postgres does.
    expect(firstReply.medianSeconds).toBe(120);
    expect(firstReply.p90Seconds).toBeCloseTo(504, 5);
    // Two of the four started conversations: the unanswered one is not fast.
    expect(firstReply.fast).toBe(2);
  });

  test("counts conversations by who sent the first reply, most first", async () => {
    const { repliers } = (await analytics(space.id, sam.cookie, "days=7&tz=UTC")).body;
    expect(repliers).toEqual([
      { kind: "operator", operatorId: sam.id, name: "Sam", conversations: 2 },
      { kind: "operator", operatorId: lea.id, name: "Lea", conversations: 1 },
    ]);
  });

  test("puts each conversation on its day in the period", async () => {
    const { perDay } = (await analytics(space.id, sam.cookie, "days=30&tz=UTC")).body;
    expect(perDay).toHaveLength(30);
    expect(perDay.reduce((sum, day) => sum + day.conversations, 0)).toBe(6);
    const counts = new Map(perDay.map((day) => [day.date, day.conversations]));
    expect(counts.get(localDate(new Date(now - 20 * DAY), "UTC"))).toBe(1);
    expect(counts.get(localDate(new Date(now - 4 * DAY), "UTC"))).toBe(1);
  });

  test("reads days and hours in the operator's time zone", async () => {
    for (const zone of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
      const { body } = await analytics(space.id, lea.cookie, `days=7&tz=${zone}`);
      expect(total(body.hours)).toBe(4);
      const [day, hour] = cellOf(recent, zone);
      expect(body.hours[day]?.[hour]).toBeGreaterThanOrEqual(1);
      expect(body.perDay.at(-1)?.date).toBe(localDate(new Date(), zone));
    }
    const utc = (await analytics(space.id, lea.cookie, "days=7&tz=UTC")).body.hours;
    const tokyo = (await analytics(space.id, lea.cookie, "days=7&tz=Asia/Tokyo")).body.hours;
    expect(tokyo).not.toEqual(utc);
  });

  test("a member can read them", async () => {
    expect((await analytics(space.id, lea.cookie, "days=7&tz=UTC")).status).toBe(200);
  });

  test("refuses a period or a time zone it does not offer", async () => {
    for (const query of [
      "days=10&tz=UTC",
      "days=7&tz=Not/AZone",
      "days=7&tz=%2B01:00",
      "days=7&tz=Europe/Paris;drop",
      `days=7&tz=${"A".repeat(80)}`,
    ]) {
      expect((await analytics(space.id, sam.cookie, query)).status).toBe(400);
    }
  });

  test("another workspace's operator gets nothing", async () => {
    const other = await createWorkspace(db, "Other", []);
    const stranger = await person(other.id, "Stranger");
    expect((await analytics(space.id, stranger.cookie, "days=7&tz=UTC")).status).toBe(404);
    expect((await analytics(other.id, stranger.cookie, "days=90&tz=UTC")).body.started).toBe(0);
  });
});

test("a first reply sent with an API key counts under the key's name", async () => {
  const space = await createWorkspace(db, "Keys", []);
  const owen = await person(space.id, "Owen");
  const [key] = await owner
    .insert(apiKey)
    .values({
      workspaceId: space.id,
      name: "Helper bot",
      tokenHash: randomUUID(),
      createdBy: owen.id,
    })
    .returning({ id: apiKey.id });
  const keyId = key?.id ?? "";
  const startedAt = new Date(Date.now() - DAY);
  const conversationId = await seed(space.id, { startedAt });
  seq += 1n;
  await owner.insert(message).values({
    workspaceId: space.id,
    conversationId,
    seq,
    kind: "text",
    clientId: randomUUID(),
    body: "An answer from the bot",
    createdAt: new Date(startedAt.getTime() + MINUTE),
    authorApiKeyId: keyId,
  });
  const { body } = await analytics(space.id, owen.cookie, "days=7&tz=UTC");
  expect(body.answered).toBe(1);
  expect(body.automated).toBe(1);
  expect(body.firstReply.medianSeconds).toBe(60);
  expect(body.repliers).toEqual([
    { kind: "api_key", apiKeyId: keyId, name: "Helper bot", conversations: 1 },
  ]);
});

test("a deleted operator's first replies count as a former operator's", async () => {
  const space = await createWorkspace(db, "Former", []);
  const owen = await person(space.id, "Owen");
  const gone = await person(space.id, "Gone");
  await seed(space.id, {
    startedAt: new Date(Date.now() - DAY),
    reply: { by: gone.id, afterMs: MINUTE },
  });
  await owner.update(operator).set({ deletedAt: new Date() }).where(eq(operator.id, gone.id));
  const { body } = await analytics(space.id, owen.cookie, "days=7&tz=UTC");
  expect(body.repliers).toEqual([{ kind: "former", conversations: 1 }]);
});

test("the previous period is as long as the current one, which ends now", async () => {
  const space = await createWorkspace(db, "Lengths", []);
  const owen = await person(space.id, "Owen");
  // Before the 7-day period's first day, but within the last 7 days: in neither period.
  await seed(space.id, { startedAt: new Date(Date.now() - 7 * DAY + MINUTE) });
  // Just over 7 days ago: in the previous period.
  await seed(space.id, { startedAt: new Date(Date.now() - 7 * DAY - MINUTE) });
  const { body } = await analytics(space.id, owen.cookie, "days=7&tz=UTC");
  expect(body.previous.started).toBe(1);
});

test("a change of clocks makes neither period longer", async () => {
  const space = await createWorkspace(db, "Clocks", []);
  // Paris leaves summer time on 25 October 2026, between the two periods' first days. The current
  // period, from 26 October 00:00 in Paris (23:00 UTC), lasts 157 hours, so the previous one, from
  // 19 October 00:00 (18 October 22:00 UTC), ends at 25 October 11:00 UTC.
  const now = new Date("2026-11-01T12:00:00Z");
  await seed(space.id, { startedAt: new Date("2026-10-25T10:30:00Z") });
  await seed(space.id, { startedAt: new Date("2026-10-25T11:30:00Z") });
  const numbers = await withWorkspace(db, space.id, (tx) =>
    readAnalytics(tx, space.id, { days: 7, timeZone: "Europe/Paris", now }),
  );
  expect(numbers.previous.started).toBe(1);
  expect(numbers.started).toBe(0);
});

test("a time zone is an IANA name that this Node knows", () => {
  expect(isTimeZone("Europe/Paris")).toBe(true);
  expect(isTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
  expect(isTimeZone("Etc/GMT+5")).toBe(true);
  expect(isTimeZone("UTC")).toBe(true);
  expect(isTimeZone("+01:00")).toBe(false);
  expect(isTimeZone("Mars/Olympus")).toBe(false);
  expect(isTimeZone("")).toBe(false);
});

test("service rates and report links exclude outreach without a visitor message", async () => {
  const { id } = await createWorkspace(db, "Service", []);
  const { cookie, id: jo } = await person(id, "Jo");
  const startedAt = new Date(Date.now() - DAY);
  const open = await seed(id, { startedAt });
  const closed = await seed(id, { startedAt, status: "closed" });
  const outreach = await seed(id, { startedAt, outreach: { by: jo } });
  const answered = await seed(id, {
    startedAt,
    outreach: { by: jo, visitorAfterMs: 10 * MINUTE },
    reply: { by: jo, afterMs: MINUTE },
  });
  await seed(id, { startedAt: new Date(Date.now() - 10 * DAY) });
  const query = "days=7&tz=America/New_York";
  const { body } = await analytics(id, cookie, query);
  expect(body).toMatchObject({
    started: 4,
    startedByTeam: 2,
    withVisitor: 3,
    noReplyClosed: 1,
    answered: 1,
    firstReply: { medianSeconds: 60, fast: 1 },
  });
  const inspect = async (group: string) => {
    const response = await app.request(
      `/v1/operator/workspaces/${id}/analytics/conversations?${query}&asOf=${body.asOf}&group=${group}`,
      { headers: { cookie, origin: ORIGIN } },
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { rows: { id: string }[] }).rows.map((row) => row.id).sort();
  };
  expect(await inspect("noReply")).toEqual([open, closed].sort());
  expect(await inspect("noReplyOpen")).toEqual([open]);
  expect(await inspect("noReplyClosed")).toEqual([closed]);
  expect(await inspect("outreach")).toEqual([outreach]);
  expect(await inspect("answered")).toEqual([answered]);
  expect(await inspect("fast")).toEqual([answered]);
});

test("the results list keeps the report's local midnight and end time", async () => {
  const { id } = await createWorkspace(db, "Midnight", []);
  const { cookie } = await person(id, "Eva");
  const now = new Date("2026-03-10T02:00:00Z");
  // March 9 in New York. The first day is March 3, before the clock change.
  await seed(id, { startedAt: new Date("2026-03-03T04:59:59Z") });
  const first = await seed(id, { startedAt: new Date("2026-03-03T05:00:00Z") });
  await seed(id, { startedAt: new Date("2026-03-10T02:00:01Z") });
  const report = await withWorkspace(db, id, (tx) =>
    readAnalytics(tx, id, { days: 7, timeZone: "America/New_York", now }),
  );
  expect(report.started).toBe(1);
  const response = await app.request(
    `/v1/operator/workspaces/${id}/analytics/conversations?group=noReply&days=${report.days}&tz=${report.timeZone}&asOf=${report.asOf}`,
    { headers: { cookie, origin: ORIGIN } },
  );
  expect(await response.json()).toMatchObject({
    rows: [{ id: first, visitorId: expect.any(String) }],
    more: false,
  });
});
