import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WEEKDAYS } from "../../../packages/widget/src/shared.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator, fromOwnAddress, type Server } from "../test/requests.ts";
import { SITE, visitorSays, visitorStarts } from "../test/visitors.ts";
import { planDelivery } from "./alerts.ts";
import { createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { labelsFor } from "./automations.ts";
import {
  alertDelivery,
  automation,
  conversation,
  conversationLabel,
  message,
  visitor,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { appendMessage, setConversationStatus } from "./messages.ts";
import { MINUTE_MS } from "./time.ts";
import { alertLongWaits, WAITS_PER_PASS } from "./wait-alerts.ts";
import { alertTime, waitAlertTime } from "./wait-time.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const OFF = { assignInTurn: false, waitAlertMinutes: null, pageLabels: [] };

let database: TestDatabase;
let db: Database;
let workerDb: Database;
let owner: Database;
let auth: Auth;
let valkey: Redis;
let app: Server;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  workerDb = database.connect("worker").db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  app = fromOwnAddress(
    createApp({
      db,
      logger,
      auth,
      valkey,
      trustedProxyHops: 1,
      checks: { postgres: ok, valkey: ok },
    }),
  );
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await database.drop();
});

async function team() {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const base = `/v1/operator/workspaces/${space.id}`;
  const person = (role: "owner" | "member" = "member") =>
    signedInOperator({ app, auth, owner, workspaceId: space.id, role });
  const boss = await person("owner");
  const save = async (change: Record<string, unknown>) => {
    const saved = await asOperator(app, boss.cookie, "PUT", `${base}/automations`, {
      ...OFF,
      ...change,
    });
    expect(saved.status).toBe(200);
    return saved.json();
  };
  const goOnline = async (who: { cookie: string }) => {
    const beat = { viewing: null, left: null, hidden: false };
    expect((await asOperator(app, who.cookie, "PUT", `${base}/presence`, beat)).status).toBe(200);
  };
  const addLabel = async (name: string) =>
    (
      (await (await asOperator(app, boss.cookie, "POST", `${base}/labels`, { name })).json()) as {
        id: string;
      }
    ).id;
  const assigneeOf = async (conversationId: string) => {
    const [row] = await owner
      .select({ assignee: conversation.assigneeOperatorId })
      .from(conversation)
      .where(eq(conversation.id, conversationId));
    return row?.assignee;
  };
  return { space, base, person, boss, save, goOnline, addLabel, assigneeOf };
}

describe("the settings", () => {
  test("a second pause keeps the time and name of the first operator", async () => {
    const { space, base, person, boss } = await team();
    const other = await person("owner");
    const pause = async (cookie: string) => {
      const response = await asOperator(app, cookie, "PUT", `${base}/bots-paused`, {
        paused: true,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ paused: true, pausedBy: boss.email });
    };
    const stored = async () =>
      (
        await owner
          .select({ at: workspace.botsPausedAt, by: workspace.botsPausedBy })
          .from(workspace)
          .where(eq(workspace.id, space.id))
      )[0];
    await pause(boss.cookie);
    const first = await stored();
    expect(first).toEqual({ at: expect.any(Date), by: boss.id });
    await pause(other.cookie);
    expect(await stored()).toEqual(first);
  });

  test("everything is off until an owner saves it, and a member cannot", async () => {
    const { base, person, boss, save, addLabel } = await team();
    const read = async () =>
      (await asOperator(app, boss.cookie, "GET", `${base}/automations`)).json();
    expect(await read()).toEqual(OFF);
    const labelId = await addLabel("sales");
    const kept = { page: "/pricing*", labelId };
    const saved = await save({
      assignInTurn: true,
      waitAlertMinutes: 15,
      // The other label does not exist, so its page goes.
      pageLabels: [kept, { page: "/docs*", labelId: randomUUID() }],
    });
    const expected = { assignInTurn: true, waitAlertMinutes: 15, pageLabels: [kept] };
    expect(saved).toEqual(expected);
    expect(await read()).toEqual(expected);
    const { cookie } = await person();
    expect((await asOperator(app, cookie, "GET", `${base}/automations`)).status).toBe(403);
    expect((await asOperator(app, cookie, "PUT", `${base}/automations`, OFF)).status).toBe(403);
    expect(await read()).toEqual(expected);
  });
});

describe("a new chat", () => {
  test("goes to the online members in turn, and to nobody while none is online", async () => {
    const { space, person, save, goOnline, assigneeOf } = await team();
    await save({ assignInTurn: true });
    const start = async () =>
      assigneeOf((await visitorStarts(app, space.publicKey, "Hello")).conversationId);
    expect(await start()).toBeNull();
    const [ann, ben] = [await person(), await person()];
    await person(); // Offline, so never picked.
    await goOnline(ann);
    await goOnline(ben);
    const first = [await start(), await start()];
    expect(new Set(first)).toEqual(new Set([ann.id, ben.id]));
    expect([await start(), await start()]).toEqual(first);
  });

  test("is not assigned again by a later message, nor while the setting is off", async () => {
    const { space, person, save, goOnline, assigneeOf } = await team();
    const ann = await person();
    await goOnline(ann);
    const chat = await visitorStarts(app, space.publicKey, "Hello");
    expect(await assigneeOf(chat.conversationId)).toBeNull();
    await save({ assignInTurn: true });
    await visitorSays(app, space.publicKey, chat.token, "Are you there?");
    expect(await assigneeOf(chat.conversationId)).toBeNull();
  });

  test("gets the labels of the page it starts on", async () => {
    const { space, save, addLabel } = await team();
    const [sales, docs] = [await addLabel("sales"), await addLabel("docs")];
    await save({
      pageLabels: [
        { page: "/pricing*", labelId: sales },
        { page: "/docs*", labelId: docs },
      ],
    });
    const chat = await visitorStarts(app, space.publicKey, "Which plan?", {
      page: `${SITE}/pricing/teams`,
    });
    const rows = await owner
      .select({ labelId: conversationLabel.labelId })
      .from(conversationLabel)
      .where(eq(conversationLabel.conversationId, chat.conversationId));
    expect(rows).toEqual([{ labelId: sales }]);
  });

  test("gets a label once when two of its pages match", () => {
    const labels = [
      { page: "/pricing*", labelId: "sales" },
      { page: "*", labelId: "sales" },
      { page: "/docs*", labelId: "docs" },
    ];
    expect(labelsFor(labels, "https://a.example.com/pricing")).toEqual(["sales"]);
  });
});

describe("the wait alert", () => {
  const channels = { push: false, telegram: false, email: true };

  async function waiting(publicKey: string, minutes: number) {
    const chat = await visitorStarts(app, publicKey, "Is anyone there?");
    await owner
      .update(message)
      .set({ createdAt: new Date(Date.now() - minutes * MINUTE_MS) })
      .where(eq(message.id, chat.first.id));
    return chat;
  }

  async function alerted(workspaceId: string, now?: number) {
    await alertLongWaits(workerDb, channels, now);
    return owner
      .select()
      .from(alertDelivery)
      .where(
        and(eq(alertDelivery.workspaceId, workspaceId), eq(alertDelivery.channel, "wait_email")),
      );
  }

  const withEmail = async (who: { id: string; cookie: string }) => {
    await owner
      .update(workspaceMember)
      .set({ alertEmail: true })
      .where(eq(workspaceMember.operatorId, who.id));
    return who;
  };

  /** The alert turned on long ago, so the chats that wait now are new to it. */
  async function teamWithAlert(minutes = 10) {
    const made = await team();
    await withEmail(made.boss);
    await made.save({ waitAlertMinutes: minutes });
    await owner
      .update(automation)
      .set({ waitAlertSince: sql`now() - interval '1 day'` })
      .where(eq(automation.workspaceId, made.space.id));
    return made;
  }

  const planOf = (row: typeof alertDelivery.$inferSelect | undefined) => {
    if (row === undefined) throw new Error("There is no alert");
    return planDelivery(
      workerDb,
      { ...row, eventSeq: String(row.eventSeq), isLate: false },
      { publicUrl: PUBLIC_URL, secret: AUTH_SECRET, uploadsOrigin: PUBLIC_URL },
    );
  };

  /** When the alert may go, if it is sent at this time. */
  const timeOf = (row: typeof alertDelivery.$inferSelect | undefined, now = Date.now()) => {
    if (row === undefined) throw new Error("There is no alert");
    return withWorkspace(workerDb, row.workspaceId, (tx) => waitAlertTime(tx, row, now));
  };

  test("goes once to each member who wants it, for a wait past the limit only", async () => {
    const { space, boss, person } = await teamWithAlert();
    await person();
    const long = await waiting(space.publicKey, 11);
    await waiting(space.publicKey, 9);
    const rows = await alerted(space.id);
    expect(rows).toMatchObject([{ operatorId: boss.id, conversationId: long.conversationId }]);
    expect(await alerted(space.id)).toHaveLength(1);
  });

  test("says how long the visitor waits, and is dropped once someone replied", async () => {
    const { space, base, boss } = await teamWithAlert();
    const chat = await waiting(space.publicKey, 12);
    const [row] = await alerted(space.id);
    expect(await planOf(row)).toMatchObject({
      channel: "email",
      subject: "A visitor has waited 12 minutes for a reply in Acme",
      text: expect.stringContaining("Is anyone there?"),
    });
    await asOperator(
      app,
      boss.cookie,
      "POST",
      `${base}/conversations/${chat.conversationId}/messages`,
      { clientId: randomUUID(), body: "Here I am." },
    );
    expect(await planOf(row)).toBeNull();
  });

  test("is dropped when the visitor waits for the answer to a newer question", async () => {
    const { space, base, boss } = await teamWithAlert();
    const chat = await waiting(space.publicKey, 12);
    const [row] = await alerted(space.id);
    const path = `${base}/conversations/${chat.conversationId}/messages`;
    await asOperator(app, boss.cookie, "POST", path, { clientId: randomUUID(), body: "Yes." });
    await visitorSays(app, space.publicKey, chat.token, "And one more thing?");
    expect(await planOf(row)).toBeNull();
  });

  test("waits for the team to open when it is sent after hours, and stops once it is off", async () => {
    const { space, base, boss, save } = await teamWithAlert();
    await waiting(space.publicKey, 12);
    const [row] = await alerted(space.id);
    const tomorrow = new Date(Date.now() + 24 * 60 * MINUTE_MS);
    const open = WEEKDAYS[(tomorrow.getUTCDay() + 6) % 7];
    const week = Object.fromEntries(
      WEEKDAYS.map((day) => [day, day === open ? [["09:00", "17:00"]] : []]),
    );
    const hours = { enabled: true, timeZone: "UTC", week };
    const saved = await asOperator(app, boss.cookie, "PUT", `${base}/business-hours`, hours);
    expect(saved.status).toBe(200);
    // The whole wait starts again at 9:00.
    const until = new Date(`${tomorrow.toISOString().slice(0, 10)}T09:10:00Z`);
    expect(await planOf(row)).toEqual({ channel: "later", until });
    await save({ waitAlertMinutes: null });
    expect(await planOf(row)).toBeNull();
  });

  test("sent late, it follows the wait the team chose since", async () => {
    const { space, save } = await teamWithAlert();
    const chat = await waiting(space.publicKey, 12);
    const [row] = await alerted(space.id);
    const now = Date.now();
    expect(await timeOf(row, now)).toBe(now);

    const [first] = await owner.select().from(message).where(eq(message.id, chat.first.id));
    await save({ waitAlertMinutes: 60 });
    expect(await timeOf(row, now)).toBe((first?.createdAt.getTime() ?? 0) + 60 * MINUTE_MS);
  });

  test("is dropped for a blocked visitor, and when it was turned off and on again", async () => {
    const { space, save } = await teamWithAlert();
    const chat = await waiting(space.publicKey, 12);
    const [row] = await alerted(space.id);
    const block = (blockedAt: Date | null) =>
      owner.update(visitor).set({ blockedAt }).where(eq(visitor.id, chat.visitorId));
    await block(new Date());
    expect(await timeOf(row)).toBeNull();
    await block(null);
    expect(await timeOf(row)).not.toBeNull();
    await save({ waitAlertMinutes: null });
    await save({ waitAlertMinutes: 10 });
    expect(await timeOf(row)).toBeNull();
  });

  test("still reaches a member behind many waits that alert nobody", async () => {
    const { space, boss, person } = await teamWithAlert();
    const mate = await person();
    await owner
      .update(workspaceMember)
      .set({ alertScope: "mine" })
      .where(eq(workspaceMember.operatorId, boss.id));
    // One more than a pass takes, all of them the teammate's.
    await withWorkspace(db, space.id, async (tx) => {
      const people = Array.from({ length: WAITS_PER_PASS + 1 }, () => ({
        workspaceId: space.id,
        tokenHash: randomUUID(),
      }));
      for (const { visitorId } of await tx
        .insert(visitor)
        .values(people)
        .returning({ visitorId: visitor.id })) {
        const sent = { clientId: randomUUID(), body: "Is anyone there?" };
        await appendMessage(tx, space.id, { kind: "visitor", visitorId }, sent);
      }
    });
    await owner
      .update(message)
      .set({ createdAt: new Date(Date.now() - 60 * MINUTE_MS) })
      .where(eq(message.workspaceId, space.id));
    await owner
      .update(conversation)
      .set({ assigneeOperatorId: mate.id })
      .where(eq(conversation.workspaceId, space.id));
    const free = await waiting(space.publicKey, 60);
    expect(await alerted(space.id)).toMatchObject([
      { operatorId: boss.id, conversationId: free.conversationId },
    ]);
  });

  test("leaves out closed chats, blocked visitors and waits from before it was on", async () => {
    const { space, boss, save } = await team();
    await withEmail(boss);
    await waiting(space.publicKey, 60);
    await save({ waitAlertMinutes: 10 });
    expect(await alerted(space.id)).toEqual([]);
    // Move the activation between the old and new waits.
    await owner
      .update(automation)
      .set({ waitAlertSince: sql`now() - interval '30 minutes'` })
      .where(eq(automation.workspaceId, space.id));
    const recent = await waiting(space.publicKey, 15);
    expect(await alerted(space.id)).toMatchObject([
      { operatorId: boss.id, conversationId: recent.conversationId },
    ]);

    const other = await teamWithAlert();
    const closed = await waiting(other.space.publicKey, 60);
    await withWorkspace(db, other.space.id, (tx) =>
      setConversationStatus(tx, other.space.id, closed.conversationId, "closed", {
        kind: "operator",
        operatorId: other.boss.id,
      }),
    );
    const blocked = await waiting(other.space.publicKey, 60);
    await owner
      .update(visitor)
      .set({ blockedAt: new Date() })
      .where(eq(visitor.id, blocked.visitorId));
    expect(await alerted(other.space.id)).toEqual([]);
  });

  test("a member who gets alerts for their own chats gets none for a teammate's", async () => {
    const { space, boss, person } = await teamWithAlert();
    const mate = await withEmail(await person());
    await owner
      .update(workspaceMember)
      .set({ alertScope: "mine" })
      .where(eq(workspaceMember.operatorId, boss.id));
    const chat = await waiting(space.publicKey, 60);
    await owner
      .update(conversation)
      .set({ assigneeOperatorId: mate.id })
      .where(eq(conversation.id, chat.conversationId));
    expect((await alerted(space.id)).map((row) => row.operatorId)).toEqual([mate.id]);
  });

  test("waits for the business hours, and for the whole wait inside them", async () => {
    const { space, base, boss } = await teamWithAlert(30);
    const tomorrow = new Date(Date.now() + 24 * 60 * MINUTE_MS);
    const open = WEEKDAYS[(tomorrow.getUTCDay() + 6) % 7];
    const saved = await asOperator(app, boss.cookie, "PUT", `${base}/business-hours`, {
      enabled: true,
      timeZone: "UTC",
      week: Object.fromEntries(
        WEEKDAYS.map((day) => [day, day === open ? [["09:00", "17:00"]] : []]),
      ),
    });
    expect(saved.status).toBe(200);
    await waiting(space.publicKey, 120);
    const at = (time: string) => Date.parse(`${tomorrow.toISOString().slice(0, 10)}T${time}:00Z`);
    expect(await alerted(space.id, at("08:00"))).toEqual([]);
    expect(await alerted(space.id, at("09:10"))).toEqual([]);
    expect(await alerted(space.id, at("09:31"))).toHaveLength(1);
  });

  test("goes out after a closure of eight days", async () => {
    const { space, base, boss } = await teamWithAlert();
    await owner
      .update(automation)
      .set({ waitAlertSince: sql`now() - interval '20 days'` })
      .where(eq(automation.workspaceId, space.id));
    const day = (ago: number) => new Date(Date.now() - ago * 24 * 60 * MINUTE_MS);
    const allDay = Object.fromEntries(WEEKDAYS.map((one) => [one, [["00:00", "24:00"]]]));
    await asOperator(app, boss.cookie, "PUT", `${base}/business-hours`, {
      enabled: true,
      timeZone: "UTC",
      week: allDay,
      holidays: Array.from({ length: 8 }, (_, ago) =>
        day(ago + 1)
          .toISOString()
          .slice(0, 10),
      ),
    });
    // Written on the first closed day, and read after midnight on the day the team is back.
    const written = Date.parse(`${day(8).toISOString().slice(0, 10)}T00:30:00Z`);
    await waiting(space.publicKey, (Date.now() - written) / MINUTE_MS);
    const back = Date.parse(`${day(0).toISOString().slice(0, 10)}T00:00:00Z`);
    expect(await alerted(space.id, back + 5 * MINUTE_MS)).toEqual([]);
    expect(await alerted(space.id, back + 11 * MINUTE_MS)).toHaveLength(1);
  });

  test("counts only the time inside the hours, across a lunch break and a night", () => {
    const day: [string, string][] = [
      ["09:00", "12:00"],
      ["13:00", "17:00"],
    ];
    const week = { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
    const hours = { enabled: true, timeZone: "UTC", week };
    const at = (time: string, date = 22) => Date.parse(`2026-12-${date}T${time}:00Z`);
    const due = (start: number, minutes: number, now = start) =>
      alertTime(hours, { startedAt: new Date(start), minutes }, now);
    expect(due(at("10:30"), 120, at("13:05"))).toBe(at("13:30"));
    expect(due(at("10:30"), 120, at("13:31"))).toBe(at("13:31"));
    // Longer than each half of the day.
    expect(due(at("09:00"), 240)).toBe(at("14:00"));
    expect(due(at("22:00"), 10)).toBe(at("09:10", 23));
    expect(due(at("16:55"), 10)).toBe(at("09:05", 23));
    // The wait was over, and the team is out: it goes out when they are back.
    expect(due(at("11:00"), 30, at("12:20"))).toBe(at("13:00"));
    const never = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    expect(
      alertTime({ ...hours, week: never }, { startedAt: new Date(at("10:00")), minutes: 5 }, 0),
    ).toBeNull();
  });
});
