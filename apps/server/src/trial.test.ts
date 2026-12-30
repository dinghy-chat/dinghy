import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { until } from "../test/delivery.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { fanOutAlerts } from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  alertDelivery,
  event,
  outboundMessage,
  subscription,
  visitor,
  webhook,
  webhookDelivery,
  widgetSettings,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import type { Mailer } from "./mailer.ts";
import { appendMessage, setConversationStatus } from "./messages.ts";
import { deleteConversations } from "./moderation.ts";
import { materializeOutbound } from "./outbound-delivery.ts";
import { DAY_MS } from "./time.ts";
import { queueTranscript } from "./transcripts.ts";
import {
  releaseTrialEmails,
  TRIAL_INVITE_EMAILS_PER_DAY,
  TRIAL_VISITOR_EMAILS_PER_DAY,
} from "./trial.ts";
import { startWorker, type Worker } from "./worker.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const ok = async () => {};
const SITE = "https://app.example.com";

let database: TestDatabase;
let owner: Database;
let db: Database;
let workerDb: Database;
let valkey: Redis;
let app: App;
let space: NewWorkspace;
let boss: { id: string; cookie: string };
let worker: Worker | undefined;
let signIn: () => Promise<{ id: string; cookie: string }>;

const mails: { to: string; text: string }[] = [];
const mailer: Mailer = {
  async send(to, _subject, text) {
    mails.push({ to, text });
  },
};

const inSpace = (path: string) => `/v1/operator/workspaces/${space.id}${path}`;

const startTrial = () =>
  owner.insert(subscription).values({
    workspaceId: space.id,
    stripeCustomerId: `cus_${randomUUID()}`,
    status: "trialing",
    activatedAt: new Date(),
    trialEndsAt: new Date(Date.now() + 14 * DAY_MS),
  });
const payFirst = () =>
  owner
    .update(subscription)
    .set({ status: "active", firstPaidAt: new Date() })
    .where(eq(subscription.workspaceId, space.id));

async function addVisitor(email: string) {
  const id = randomUUID();
  await owner.insert(visitor).values({ workspaceId: space.id, id, tokenHash: randomUUID(), email });
  return id;
}

const visitorWrites = (visitorId: string) =>
  withWorkspace(db, space.id, (tx) =>
    appendMessage(
      tx,
      space.id,
      { kind: "visitor", visitorId },
      { clientId: randomUUID(), body: "Do you ship to Spain?" },
    ),
  );

const teamAnswers = (conversationId: string, body: string) =>
  withWorkspace(db, space.id, (tx) =>
    appendMessage(
      tx,
      space.id,
      { kind: "operator", operatorId: boss.id, conversationId },
      { clientId: randomUUID(), body },
    ),
  );

/** An outbound message that asks for email and starts a conversation at once. */
async function outbound(visitorId: string, body: string) {
  const [row] = await owner
    .insert(outboundMessage)
    .values({
      workspaceId: space.id,
      visitorId,
      authorOperatorId: boss.id,
      senderKind: "member",
      senderOperatorId: boss.id,
      body,
      startConversation: "now",
      show: "badge",
      ifConversationOpen: "join",
      assignOnReply: false,
      sendEmail: true,
      clientId: randomUUID(),
      status: "sent",
    })
    .returning({ id: outboundMessage.id });
  const put = await withWorkspace(db, space.id, (tx) =>
    materializeOutbound(tx, space.id, row?.id ?? "", visitorId, { answer: false }),
  );
  if (put === null) throw new Error("The outbound message did not go in");
  return put.message.conversationId;
}

/** Runs the worker until every email that is due was sent, skipped or put off. */
async function sendEmails(alsoDone = async () => true) {
  while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: true }, 50));
  await owner.execute(
    sql`update alert_delivery set next_attempt_at = now() where finished_at is null`,
  );
  worker = startWorker({
    db: workerDb,
    appDb: db,
    logger,
    mailer,
    valkey,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: 20,
    retryMs: 1,
  });
  await until(
    async () =>
      (await owner.select().from(alertDelivery)).every(
        (row) => row.finishedAt !== null || row.nextAttemptAt.getTime() > Date.now() + 60_000,
      ) && (await alsoDone()),
    "the emails",
  );
  await worker.stop();
  worker = undefined;
}

const outcomes = async () =>
  (await owner.select({ outcome: alertDelivery.outcome }).from(alertDelivery)).map(
    (row) => row.outcome,
  );

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  workerDb = database.connect("worker").db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({
    db,
    logger,
    auth,
    valkey,
    mailer,
    checks: { postgres: ok, valkey: ok },
  });
  signIn = () => signedInOperator({ app, auth, owner, name: "Hana", workspaceId: space.id });
}, 30_000);

beforeEach(async () => {
  space = await createWorkspace(db, "Harbor Books", [SITE]);
  boss = await signIn();
  mails.length = 0;
});

afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await owner.delete(alertDelivery);
  await owner.update(event).set({ needsAlert: false });
});

afterAll(async () => {
  valkey.disconnect();
  await database.drop();
});

test("a trial emails the team's answers to people who wrote, and leaves out outbound messages", async () => {
  await startTrial();
  const ada = await addVisitor("ada@example.com");
  const { conversationId } = (await visitorWrites(ada)).message;
  await outbound(ada, "Our winter sale started");
  await teamAnswers(conversationId, "Yes, in 3 days");
  await sendEmails();
  expect(mails.map((mail) => mail.to)).toEqual(["ada@example.com"]);
  expect(mails[0]?.text).toContain("Yes, in 3 days");
  expect(mails[0]?.text).not.toContain("Our winter sale started");
});

test("a trial's transcripts leave out outbound messages", async () => {
  await startTrial();
  const ada = await addVisitor("ada@example.com");
  const { conversationId } = (await visitorWrites(ada)).message;
  await outbound(ada, "Our winter sale started");
  expect(await queueTranscript(db, space.id, conversationId)).toBe("queued");
  await sendEmails();
  expect(mails).toHaveLength(1);
  expect(mails[0]?.text).toContain("Do you ship to Spain?");
  expect(mails[0]?.text).not.toContain("Our winter sale started");

  // An outbound message alone is no answer, so closing its chat sends nothing.
  mails.length = 0;
  await owner
    .update(widgetSettings)
    .set({ transcript: true })
    .where(eq(widgetSettings.workspaceId, space.id));
  const ben = await addVisitor("ben@example.com");
  const chat = (await visitorWrites(ben)).message.conversationId;
  await outbound(ben, "Our winter sale started");
  await withWorkspace(db, space.id, (tx) =>
    setConversationStatus(tx, space.id, chat, "closed", { kind: "operator", operatorId: boss.id }),
  );
  await sendEmails();
  expect(mails).toEqual([]);
});

test("a trial sends no email to a contact who never wrote, and the first payment allows it", async () => {
  await startTrial();
  const stranger = await addVisitor("stranger@example.com");
  const conversationId = await outbound(stranger, "Hello from us");
  await teamAnswers(conversationId, "Did you see this?");
  await sendEmails();
  expect(mails).toEqual([]);
  expect(await outcomes()).toEqual(["skipped"]);

  await payFirst();
  await teamAnswers(conversationId, "One more thing");
  await sendEmails();
  expect(mails.map((mail) => mail.to)).toEqual(["stranger@example.com"]);
  expect(mails[0]?.text).toContain("Hello from us");
});

test("a trial's emails past the day's number wait, and the inbox hears until when", async () => {
  await startTrial();
  // The day's emails, but one. The deleted chat of an email still counts.
  await owner
    .update(subscription)
    .set({
      trialEmailsSent: TRIAL_VISITOR_EMAILS_PER_DAY - 1,
      trialEmailsResetAt: new Date(Date.now() + 23 * 3_600_000),
    })
    .where(eq(subscription.workspaceId, space.id));
  const ben = await addVisitor("ben@example.com");
  const last = (await visitorWrites(ben)).message.conversationId;
  await teamAnswers(last, "Yes");
  await sendEmails();
  expect(mails.map((mail) => mail.to)).toEqual(["ben@example.com"]);
  await withWorkspace(db, space.id, (tx) =>
    deleteConversations(tx, space.id, [{ id: last, visitorId: ben }]),
  );
  expect(await outcomes()).toEqual([]);
  mails.length = 0;
  const ada = await addVisitor("ada@example.com");
  const { conversationId } = (await visitorWrites(ada)).message;
  await teamAnswers(conversationId, "Yes");
  const lastEvent = () =>
    owner.$count(
      event,
      sql`${event.workspaceId} = ${space.id} and ${event.kind} = 'billing.changed'`,
    );
  const before = await lastEvent();
  await sendEmails();
  expect(mails).toEqual([]);
  expect(await outcomes()).toEqual([null]);
  const [row] = await owner
    .select({ until: subscription.trialEmailsWaitUntil })
    .from(subscription)
    .where(eq(subscription.workspaceId, space.id));
  expect(row?.until?.getTime()).toBeGreaterThan(Date.now() + 22 * 3_600_000);
  expect(await lastEvent()).toBe(before + 1);

  // Another reply waits behind a transcript, a little after it.
  await owner
    .update(alertDelivery)
    .set({ nextAttemptAt: sql`${alertDelivery.nextAttemptAt} + interval '30 seconds'` });
  // The first payment ends the limit, and the waiting email goes at once.
  await payFirst();
  await withWorkspace(workerDb, space.id, (tx) => releaseTrialEmails(tx, space.id));
  const [waiting] = await owner.select({ at: alertDelivery.nextAttemptAt }).from(alertDelivery);
  expect(waiting?.at.getTime()).toBeLessThanOrEqual(Date.now());
  await sendEmails();
  expect(mails.map((mail) => mail.to)).toEqual(["ada@example.com"]);
});

test("a suspended workspace sends no waiting email or webhook, also without a trial", async () => {
  const [hook] = await owner
    .insert(webhook)
    .values({
      workspaceId: space.id,
      url: "https://hooks.example.com",
      secret: "s",
      events: ["message.created"],
    })
    .returning({ id: webhook.id });
  const { conversationId } = (await visitorWrites(await addVisitor("ada@example.com"))).message;
  await teamAnswers(conversationId, "Yes");
  await owner
    .update(workspaceMember)
    .set({ alertEmail: true, alertScope: "all" })
    .where(eq(workspaceMember.workspaceId, space.id));
  await owner.update(workspace).set({ suspendedAt: new Date() }).where(eq(workspace.id, space.id));
  const hookErrors = async () => {
    const rows = await owner
      .select({ error: webhookDelivery.lastError })
      .from(webhookDelivery)
      .where(eq(webhookDelivery.webhookId, hook?.id ?? ""));
    return rows.map((row) => row.error);
  };
  // One for the visitor's message and one for the team's.
  await sendEmails(async () => {
    const errors = await hookErrors();
    return errors.length === 2 && !errors.includes(null);
  });
  expect(mails).toEqual([]);
  // The visitor's reply and the member's alert.
  expect(await outcomes()).toEqual(["skipped", "skipped"]);
  const stopped = "Dinghy stopped this delivery because the workspace is not active.";
  expect(await hookErrors()).toEqual([stopped, stopped]);
});

test("a suspended workspace that waits for its payment sends its members no alert", async () => {
  await visitorWrites(await addVisitor("ada@example.com"));
  await owner
    .update(workspaceMember)
    .set({ alertEmail: true })
    .where(eq(workspaceMember.workspaceId, space.id));
  await owner
    .update(workspace)
    .set({ active: false, suspendedAt: new Date() })
    .where(eq(workspace.id, space.id));
  await sendEmails();
  expect(mails).toEqual([]);
  expect(await outcomes()).toEqual(["skipped"]);
});

test("a trial refuses a campaign with email, and accepts one without", async () => {
  await startTrial();
  const definition = {
    key: "welcome",
    name: "Welcome",
    trigger: { type: "api" },
    message: { body: "Hello" },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
  };
  const save = (delivery: Record<string, unknown>) =>
    asOperator(app, boss.cookie, "PUT", inSpace("/campaigns/by-key/welcome"), {
      ...definition,
      delivery,
    });
  for (const delivery of [{ sendEmail: true }, { sendEmail: false, emailIfUnread: "1d" }]) {
    const refused = await save(delivery);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "first_payment_required" } });
  }
  expect((await save({ sendEmail: false })).status).toBeLessThan(300);
  await payFirst();
  expect((await save({ sendEmail: true })).status).toBeLessThan(300);
});

test("a trial refuses an outbound message with email", async () => {
  await startTrial();
  const send = (sendEmail: boolean) =>
    asOperator(app, boss.cookie, "POST", inSpace("/outbound-messages"), {
      clientId: randomUUID(),
      visitor: { userId: "ada", email: "ada@example.com" },
      body: "Your order shipped",
      sendEmail,
    });
  const refused = await send(true);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: { code: "first_payment_required" } });
  expect((await send(false)).status).toBe(201);
});

test("a trial sends 10 invite emails a day", async () => {
  await startTrial();
  const invite = () =>
    asOperator(app, boss.cookie, "POST", inSpace("/invites"), {
      email: `${randomUUID()}@example.com`,
      role: "member",
    });
  for (let sent = 0; sent < TRIAL_INVITE_EMAILS_PER_DAY; sent++) {
    expect((await invite()).status).toBe(201);
  }
  expect((await invite()).status).toBe(429);
  await payFirst();
  expect((await invite()).status).toBe(201);
});
