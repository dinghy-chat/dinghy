import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { hungServer } from "../test/hung-server.ts";
import { untilWaiting } from "../test/locks.ts";
import {
  claimDeliveries,
  finishDelivery,
  postponeDelivery,
  releaseDelivery,
  retryDelivery,
} from "./alert-queue.ts";
import { fanOutAlerts } from "./alerts.ts";
import { createApp } from "./app.ts";
import {
  alertDelivery,
  operator,
  pushSubscription,
  visitor,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { createMailer } from "./mailer.ts";
import { appendMessage } from "./messages.ts";
import { startWorker } from "./worker.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const channels = { push: true, telegram: false, email: false };
let database: TestDatabase;
let app: Database;
let owner: Database;
let workerDb: Database;

beforeEach(async () => {
  database = await createTestDatabase();
  await database.migrate();
  app = database.connect("app").db;
  owner = database.connect("migrator").db;
  workerDb = database.connect("worker").db;
}, 30_000);

afterEach(async () => {
  await database.drop();
});

async function inbox(name: string) {
  const { id: workspaceId } = await createWorkspace(app, name, ["https://example.com"]);
  const operatorId = randomUUID();
  await owner.insert(operator).values({ id: operatorId, name, email: `${operatorId}@example.com` });
  await owner.insert(pushSubscription).values({
    operatorId,
    endpoint: `https://push.example.com/${name}`,
    p256dh: "key",
    auth: "auth",
  });
  const visitorId = randomUUID();
  await withWorkspace(owner, workspaceId, async (tx) => {
    await tx.insert(workspaceMember).values({ workspaceId, operatorId, role: "member" });
    await tx.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: visitorId });
  });
  const write = () =>
    withWorkspace(app, workspaceId, (tx) =>
      appendMessage(
        tx,
        workspaceId,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body: "Hello" },
      ),
    );
  return { write, workspaceId };
}

test("a worker waiting on an email limit leaves the next workspace free", async () => {
  const busy = await inbox("busy");
  const other = await inbox("other");
  await busy.write();
  await other.write();
  const mail = { ...channels, email: true };
  let waiting: Promise<number> | undefined;
  try {
    await withWorkspace(owner, busy.workspaceId, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${busy.workspaceId}))`);
      waiting = fanOutAlerts(workerDb, mail);
      await untilWaiting(owner);
      expect(await fanOutAlerts(database.connect("worker").db, mail)).toBe(1);
      const rows = await owner.select().from(alertDelivery);
      expect(rows.map((row) => row.workspaceId)).toEqual([other.workspaceId]);
    });
  } finally {
    await waiting;
  }
});

test("the web role sees aggregate queue ages, first claims, retries and final failures", async () => {
  const { write, workspaceId } = await inbox("metrics");
  const ok = async () => {};
  const web = createApp({
    db: app,
    logger,
    checks: { postgres: ok, valkey: ok },
    metricsToken: "test-metrics-token",
  });
  const scrape = async () => {
    const response = await web.request("/metrics", {
      headers: { authorization: "Bearer test-metrics-token" },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    const read = (name: string) => {
      const row = text.split("\n").find((line) => line.startsWith(`dinghy_alert_${name} `));
      expect(row, name).toBeDefined();
      return Number(row?.split(" ")[1]);
    };
    return read;
  };
  const empty = await scrape();
  expect(empty("oldest_due_seconds")).toBe(0);
  expect(empty("first_sent_p95_seconds")).toBeNaN();
  const { message } = await write();
  await withWorkspace(owner, workspaceId, (tx) =>
    tx.execute(sql`
    update event set created_at = now() - interval '10 seconds'
    where workspace_id = ${workspaceId} and seq = ${message.seq}`),
  );
  expect((await scrape())("oldest_event_seconds")).toBeGreaterThanOrEqual(10);
  await fanOutAlerts(workerDb, channels);
  await withWorkspace(owner, workspaceId, (tx) =>
    tx
      .update(alertDelivery)
      .set({ nextAttemptAt: sql`now() - interval '4 seconds'` })
      .where(eq(alertDelivery.workspaceId, workspaceId)),
  );
  expect((await scrape())("oldest_due_seconds")).toBeGreaterThanOrEqual(4);
  const claim = async () => {
    const [row] = await claimDeliveries(workerDb, 1, 60_000);
    if (!row) throw new Error("Missing claim");
    return row;
  };
  const first = await claim();
  const active = await scrape();
  expect(active("oldest_due_seconds")).toBe(0);
  expect(active("first_claim_p95_seconds")).toBeGreaterThanOrEqual(10);
  expect(active("first_sent_p95_seconds")).toBeNaN();
  // A shutdown or a rate limit gives back the attempt, but the first claim still happened.
  await releaseDelivery(workerDb, first);
  await postponeDelivery(workerDb, await claim(), new Date(0));
  const resumed = await claim();
  expect(resumed.attempts).toBe(1);
  expect((await scrape())("first_claim_p95_seconds")).toBe(active("first_claim_p95_seconds"));
  await retryDelivery(workerDb, resumed, 60_000);
  const retry = await scrape();
  expect(retry("retries_waiting")).toBe(1);
  expect(retry("oldest_due_seconds")).toBe(0);
  await withWorkspace(owner, workspaceId, (tx) =>
    tx
      .update(alertDelivery)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(alertDelivery.workspaceId, workspaceId)),
  );
  await finishDelivery(workerDb, await claim(), "sent");
  const sent = await scrape();
  expect(sent("first_claim_p95_seconds")).toBe(active("first_claim_p95_seconds"));
  expect(sent("first_sent_p95_seconds")).toBeGreaterThanOrEqual(sent("first_claim_p95_seconds"));
  expect(sent("messages_sent")).toBe(1);
  expect(sent("retries_waiting")).toBe(0);
  expect(sent("retried_5m")).toBe(1);
  await write();
  await fanOutAlerts(workerDb, channels);
  await finishDelivery(workerDb, await claim(), "failed");
  const failed = await scrape();
  expect(failed("failures_5m")).toBe(1);
  expect(failed("messages_sent")).toBe(1);

  // The endpoint must discard earlier readings when it cannot read the next snapshot.
  await owner.execute(sql`revoke execute on function alert_metrics() from dinghy_app`);
  const unavailable = await scrape();
  expect(unavailable("messages_sent")).toBeNaN();
  expect(unavailable("oldest_due_seconds")).toBeNaN();
  expect(unavailable("first_sent_p95_seconds")).toBeNaN();
});

test("two channels for the same visitor message count once, at the first successful delivery", async () => {
  const { write, workspaceId } = await inbox("both");
  await withWorkspace(owner, workspaceId, async (tx) => {
    await tx
      .update(workspaceMember)
      .set({ alertEmail: true })
      .where(eq(workspaceMember.workspaceId, workspaceId));
  });
  const { message } = await write();
  await fanOutAlerts(workerDb, { ...channels, email: true });
  const rows = await claimDeliveries(workerDb, 2, 60_000);
  expect(rows.map((one) => one.channel).sort()).toEqual(["email", "push"]);
  await withWorkspace(owner, workspaceId, async (tx) => {
    await tx.execute(sql`update event set created_at = now() - interval '20 seconds'
                       where workspace_id = ${workspaceId} and seq = ${message.seq}`);
    await tx.execute(sql`update alert_delivery set outcome = 'sent', claimed_until = null,
                        first_claimed_at = now() - interval '18 seconds',
                        finished_at = now() - case when channel = 'push' then interval '17 seconds' else interval '5 seconds' end
                        where workspace_id = ${workspaceId} and event_seq = ${message.seq}`);
  });
  const {
    rows: [sample],
  } = await app.execute(sql`select * from alert_metrics()`);
  expect(sample).toMatchObject({
    messages_claimed: "1",
    messages_sent: "1",
    first_claim_p95_seconds: 2,
    first_sent_p95_seconds: 3,
  });
});

test("a workspace with stalled pushes leaves room for a different workspace", async () => {
  const busy = await inbox("busy");
  const quiet = await inbox("quiet");
  // Start with more due deliveries than one worker can send at once.
  for (let n = 0; n < 24; n++) await busy.write();
  while (await fanOutAlerts(workerDb, channels));
  const release = Promise.withResolvers<void>();
  let waiting = 0;
  let received = 0;
  let quietReceived = false;
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: 60_000,
    push: {
      publicKey: "test",
      async send(target) {
        if (target.endpoint.endsWith("/busy")) {
          waiting++;
          await release.promise;
          waiting--;
        } else {
          quietReceived = true;
        }
        received++;
        return "sent";
      },
    },
  });
  try {
    await expect.poll(() => waiting, { timeout: 5000 }).toBeGreaterThanOrEqual(19);
    await quiet.write();
    worker.wake();
    await expect.poll(() => quietReceived, { timeout: 5000 }).toBe(true);
    expect(waiting).toBe(19);
    release.resolve();
    await expect.poll(() => received, { timeout: 5000 }).toBe(25);
  } finally {
    release.resolve();
    await worker.stop();
  }
}, 15_000);

test("two workspaces can use all 20 slots together", async () => {
  const first = await inbox("first");
  const second = await inbox("second");
  for (let n = 0; n < 10; n++) {
    await first.write();
    await second.write();
  }
  while (await fanOutAlerts(workerDb, channels));
  const release = Promise.withResolvers<void>();
  let waiting = 0;
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    push: {
      publicKey: "test",
      async send() {
        waiting++;
        await release.promise;
        return "sent";
      },
    },
  });
  try {
    await expect.poll(() => waiting, { timeout: 5000 }).toBe(20);
  } finally {
    release.resolve();
    await worker.stop();
  }
}, 15_000);

/** Mail for one operator about `count` conversations, each of a visitor of its own. */
async function emailsWaiting(name: string, count: number) {
  const { workspaceId } = await inbox(name);
  await withWorkspace(owner, workspaceId, (tx) =>
    tx
      .update(workspaceMember)
      .set({ alertEmail: true })
      .where(eq(workspaceMember.workspaceId, workspaceId)),
  );
  for (let n = 0; n < count; n++) {
    const visitorId = randomUUID();
    await withWorkspace(owner, workspaceId, (tx) =>
      tx.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: visitorId }),
    );
    await withWorkspace(app, workspaceId, (tx) =>
      appendMessage(
        tx,
        workspaceId,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body: "Hello" },
      ),
    );
  }
  while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: true }));
  return workspaceId;
}

test("a push goes out while a mail server that never answers holds a queue of emails", async () => {
  // More due emails than the worker has slots of any kind.
  const workspaceId = await emailsWaiting("busy", 24);
  const mail = await hungServer();
  let givenUpAtPush: number | undefined;
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    retryMs: 60_000,
    mailer: createMailer(`smtp://${mail.address}`, "dinghy@example.com"),
    push: {
      publicKey: "test",
      async send() {
        givenUpAtPush ??= mail.counts.closed;
        return "sent";
      },
    },
  });
  try {
    await expect.poll(() => mail.counts.opened, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    const [someone] = await owner
      .select({ id: visitor.id })
      .from(visitor)
      .where(eq(visitor.workspaceId, workspaceId))
      .limit(1);
    if (someone === undefined) throw new Error("Missing visitor");
    await withWorkspace(app, workspaceId, (tx) =>
      appendMessage(
        tx,
        workspaceId,
        { kind: "visitor", visitorId: someone.id },
        { clientId: randomUUID(), body: "Still there?" },
      ),
    );
    worker.wake();
    await expect.poll(() => givenUpAtPush, { timeout: 40_000 }).toBeDefined();
    // The push needed no email to give up first, which is what frees a slot of a hung server.
    expect(givenUpAtPush).toBe(0);
  } finally {
    await worker.stop();
    mail.close();
  }
}, 90_000);

test("a workspace with stalled emails leaves an email slot for a different workspace", async () => {
  const busy = await emailsWaiting("busy", 12);
  const quiet = await emailsWaiting("quiet", 1);
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    mailTimeoutMs: 60_000,
    mailer: { send: () => new Promise(() => {}) },
  });
  const claimed = async (workspaceId: string) =>
    owner.$count(
      alertDelivery,
      and(eq(alertDelivery.workspaceId, workspaceId), gt(alertDelivery.attempts, 0)),
    );
  try {
    await expect.poll(() => claimed(quiet), { timeout: 20_000 }).toBe(1);
    expect(await claimed(busy)).toBe(5);
  } finally {
    await worker.stop();
  }
}, 60_000);

test("each kind of sender claims only its own alerts, and both together claim them all", async () => {
  await emailsWaiting("mail", 3);
  const { write } = await inbox("pushes");
  await write();
  await fanOutAlerts(workerDb, channels);
  const pushes = await claimDeliveries(workerDb, 10, 60_000, { sender: "devices" });
  const mails = await claimDeliveries(workerDb, 10, 60_000, { sender: "mail" });
  expect(pushes.map((row) => row.channel)).toEqual(["push"]);
  expect(mails.map((row) => row.channel)).toEqual(["email", "email", "email"]);
  expect(await claimDeliveries(workerDb, 10, 60_000)).toEqual([]);
});
