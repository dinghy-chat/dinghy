import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { hungServer } from "../test/hung-server.ts";
import { untilWaiting } from "../test/locks.ts";
import { MAX_ATTEMPTS } from "./alerts.ts";
import {
  alertDelivery,
  attachment,
  conversation,
  message,
  operator,
  outboundMessage,
  storageDeletion,
  telemetry,
  twoFactorRemoval,
  visitor,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { noLive } from "./live.ts";
import { createMailer } from "./mailer.ts";
import { workerState } from "./metrics.ts";
import { type ObjectStore, s3Store } from "./storage.ts";
import { startWorker } from "./worker.ts";
import { createWorkspace } from "./workspaces.ts";

// The steps that wait on another service run beside the maintenance loop. The server that hangs
// here never answers, and no limit in these tests ends its wait.

const NEVER_MS = 3_600_000;
/** Far above what a pass takes, for a slow machine. A wait this long is a failure. */
const WAIT = { timeout: 20_000 };
const logger = pino({ level: "silent" });
let database: TestDatabase;
let app: Database;
let owner: Database;
let workerDb: Database;
let hung: Awaited<ReturnType<typeof hungServer>>;

beforeEach(async () => {
  database = await createTestDatabase();
  app = database.connect("app").db;
  owner = database.connect("migrator").db;
  workerDb = database.connect("worker").db;
  hung = await hungServer();
}, 30_000);

afterEach(async () => {
  hung.close();
  await database.drop();
});

const start = (options: Partial<Parameters<typeof startWorker>[0]>) =>
  startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: 20,
    lifecycleMs: 20,
    ...options,
  });

/** One deletion asks the store for the object and for its small copy. */
const DELETE_REQUESTS = 2;

const hungStore = () =>
  s3Store({
    endpoint: `http://${hung.address}`,
    region: "auto",
    bucket: "files",
    accessKeyId: "key",
    secretAccessKey: "secret",
    timeoutMs: NEVER_MS,
  });

async function space(name: string) {
  const { id: workspaceId } = await createWorkspace(app, name, ["https://example.com"]);
  const operatorId = randomUUID();
  await owner.insert(operator).values({ id: operatorId, name, email: `${operatorId}@example.com` });
  await owner.insert(workspaceMember).values({ workspaceId, operatorId, role: "owner" });
  const visitorId = randomUUID();
  await owner.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: visitorId });
  return { workspaceId, operatorId, visitorId };
}

async function scheduleAndWaitForSend({
  workspaceId,
  operatorId,
  visitorId,
}: Awaited<ReturnType<typeof space>>) {
  const [row] = await owner
    .insert(outboundMessage)
    .values({
      workspaceId,
      visitorId,
      authorOperatorId: operatorId,
      senderKind: "member",
      senderOperatorId: operatorId,
      body: "The new version is out",
      startConversation: "now",
      show: "badge",
      ifConversationOpen: "join",
      assignOnReply: false,
      sendEmail: false,
      clientId: randomUUID(),
      status: "scheduled",
      dueAt: new Date(),
    })
    .returning({ id: outboundMessage.id });
  await expect
    .poll(async () => {
      const [now] = await owner
        .select({ status: outboundMessage.status })
        .from(outboundMessage)
        .where(eq(outboundMessage.id, row?.id ?? ""));
      return now?.status;
    }, WAIT)
    .toBe("sent");
}

test("a server opt-out overrides a saved yes, and a failed report leaves chat running", async () => {
  const acme = await space("Acme");
  await owner.insert(telemetry).values({ workspaceId: acme.workspaceId, enabled: true });
  const send = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  try {
    const locked = start({ allowTelemetry: false });
    try {
      await expect.poll(() => workerState(workerDb), WAIT).toBe("ok");
    } finally {
      await locked.stop();
    }
    expect(send).not.toHaveBeenCalled();
    const allowed = start({ allowTelemetry: true });
    try {
      await expect.poll(() => send.mock.calls.length, WAIT).toBe(1);
      await scheduleAndWaitForSend(acme);
    } finally {
      await allowed.stop();
    }
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    send.mockRestore();
  }
}, 60_000);

test("a scheduled message goes out while the file store hangs", async () => {
  const acme = await space("Acme");
  await owner
    .insert(storageDeletion)
    .values({ workspaceId: acme.workspaceId, storageKey: randomUUID() });
  const worker = start({ store: hungStore(), deleteTimeoutMs: NEVER_MS });
  try {
    await expect.poll(() => hung.counts.opened, WAIT).toBe(DELETE_REQUESTS);
    await scheduleAndWaitForSend(acme);
    // One run of the step at a time, however many passes went by.
    expect(hung.counts).toEqual({ opened: DELETE_REQUESTS, closed: 0 });
  } finally {
    hung.close();
    await worker.stop();
  }
}, 60_000);

test("a scheduled message goes out while the mail server hangs on a removal's warning", async () => {
  const acme = await space("Acme");
  const manager = await space("Manager");
  await owner.insert(workspaceMember).values({
    workspaceId: acme.workspaceId,
    operatorId: manager.operatorId,
    role: "admin",
  });
  await owner.insert(twoFactorRemoval).values({
    operatorId: acme.operatorId,
    completesAt: new Date(Date.now() + NEVER_MS),
    cancelTokenHash: randomUUID(),
  });
  const worker = start({
    mailer: createMailer(`smtp://${hung.address}`, "dinghy@example.com"),
    mailTimeoutMs: NEVER_MS,
    retryMs: NEVER_MS,
  });
  try {
    await expect.poll(() => hung.counts.opened, WAIT).toBeGreaterThan(0);
    await scheduleAndWaitForSend(acme);
    // The mailer gives a server 10 seconds to greet. The message did not wait for that.
    expect(hung.counts.closed).toBe(0);
  } finally {
    hung.close();
    await worker.stop();
  }
}, 60_000);

test("a step that is stuck stops the heartbeat, and one that only waits does not", async () => {
  const acme = await space("Acme");
  await owner
    .insert(storageDeletion)
    .values({ workspaceId: acme.workspaceId, storageKey: randomUUID() });
  const options = { store: hungStore(), deleteTimeoutMs: NEVER_MS };
  const stuck = start({ ...options, stuckStepMs: 0 });
  try {
    await expect.poll(() => hung.counts.opened, WAIT).toBe(DELETE_REQUESTS);
    // The passes go on, and still no heartbeat says so.
    await scheduleAndWaitForSend(acme);
    expect(await workerState(workerDb)).toBe("none");
  } finally {
    hung.close();
    await stuck.stop();
  }
  hung = await hungServer();
  await owner.update(storageDeletion).set({ claimedUntil: null, nextAttemptAt: new Date() });
  const waiting = start({ ...options, store: hungStore() });
  try {
    await expect.poll(() => hung.counts.opened, WAIT).toBe(DELETE_REQUESTS);
    await expect.poll(() => workerState(workerDb), WAIT).toBe("ok");
    expect(hung.counts.closed).toBe(0);
  } finally {
    hung.close();
    await waiting.stop();
  }
}, 60_000);

test("a deleted workspace stays until its last stored file is gone", async () => {
  const { workspaceId, visitorId } = await space("Leaving");
  const [talk] = await owner
    .insert(conversation)
    .values({ workspaceId, visitorId })
    .returning({ id: conversation.id });
  const [said] = await owner
    .insert(message)
    .values({
      workspaceId,
      conversationId: talk?.id ?? "",
      seq: 1n,
      kind: "image",
      clientId: "image-1",
      authorVisitorId: visitorId,
    })
    .returning({ id: message.id });
  await owner.insert(attachment).values({
    workspaceId,
    messageId: said?.id ?? "",
    storageKey: `${workspaceId}/image`,
    byteSize: 1,
    contentType: "image/webp",
    width: 1,
    height: 1,
  });
  await owner.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, workspaceId));
  const deleting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let isFileGone = false;
  const store: ObjectStore = {
    async put() {},
    async get() {
      return null;
    },
    async delete() {
      deleting.resolve();
      await release.promise;
      isFileGone = true;
    },
  };
  const rowsLeft = () => owner.$count(workspace, eq(workspace.id, workspaceId));
  const worker = start({ store, deleteTimeoutMs: NEVER_MS });
  try {
    await deleting.promise;
    await expect.poll(() => owner.$count(message, eq(message.workspaceId, workspaceId))).toBe(0);
    // More passes of the loop, each with a purge, while the file is still there.
    for (let pass = 0; pass < 3; pass++) {
      await scheduleAndWaitForSend(await space(`Neighbour ${pass}`));
    }
    expect(await rowsLeft()).toBe(1);
    expect(isFileGone).toBe(false);
    release.resolve();
    await expect.poll(rowsLeft, WAIT).toBe(0);
    expect(isFileGone).toBe(true);
  } finally {
    release.resolve();
    await worker.stop();
  }
}, 60_000);

async function pendingReply(attempts: number) {
  const { workspaceId, visitorId, operatorId } = await space("Replies");
  await owner.update(visitor).set({ email: "reader@example.com" }).where(eq(visitor.id, visitorId));
  const conversationId = randomUUID();
  const messageId = randomUUID();
  await owner.insert(conversation).values({ id: conversationId, workspaceId, visitorId });
  await owner.insert(message).values({
    workspaceId,
    conversationId,
    id: messageId,
    seq: 1n,
    kind: "text",
    body: "Reply",
    authorOperatorId: operatorId,
    clientId: randomUUID(),
  });
  await owner.insert(alertDelivery).values({
    workspaceId,
    conversationId,
    visitorId,
    messageId,
    channel: "email",
    eventSeq: 1n,
    attempts,
  });
  return { workspaceId, visitorId, messageId };
}

test("a worker that stops while planning an email leaves it for the next worker", async () => {
  const { messageId } = await pendingReply(0);
  const sent: string[] = [];
  const mailer = {
    async send(to: string) {
      sent.push(to);
    },
  };
  // Hold the reply while the worker tries to lock it for the email.
  let stopped: Promise<void> | undefined;
  await owner.transaction(async (tx) => {
    await tx.select().from(message).where(eq(message.id, messageId)).for("update");
    const worker = start({ mailer });
    try {
      await untilWaiting(owner);
    } finally {
      stopped = worker.stop();
    }
  });
  await stopped;
  expect(sent).toEqual([]);
  const next = start({ mailer });
  try {
    await expect.poll(() => sent, WAIT).toEqual(["reader@example.com"]);
  } finally {
    await next.stop();
  }
});

test("operators see a failed reply after the final worker crash", async () => {
  const { workspaceId, visitorId } = await pendingReply(MAX_ATTEMPTS);
  const notices: unknown[] = [];
  const worker = start({
    signals: {
      ...noLive,
      tell(id, notice) {
        notices.push([id, notice]);
      },
    },
  });
  try {
    await expect
      .poll(async () => (await owner.select().from(alertDelivery))[0]?.outcome, WAIT)
      .toBe("failed");
  } finally {
    await worker.stop();
  }
  expect(notices).toEqual([[workspaceId, { kind: "receipts", visitorId }]]);
});
