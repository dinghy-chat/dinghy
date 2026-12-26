import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { hungServer } from "../test/hung-server.ts";
import {
  attachment,
  conversation,
  message,
  operator,
  outboundMessage,
  storageDeletion,
  twoFactorRemoval,
  visitor,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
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
  await database.migrate();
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

/** A scheduled message whose time came. Answers whether the worker took it. */
async function dueMessage({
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
  return async () => {
    const [now] = await owner
      .select({ status: outboundMessage.status })
      .from(outboundMessage)
      .where(eq(outboundMessage.id, row?.id ?? ""));
    return now?.status;
  };
}

test("a scheduled message goes out while the file store hangs", async () => {
  const acme = await space("Acme");
  await owner
    .insert(storageDeletion)
    .values({ workspaceId: acme.workspaceId, storageKey: randomUUID() });
  const worker = start({ store: hungStore(), deleteTimeoutMs: NEVER_MS });
  try {
    await expect.poll(() => hung.counts.opened, WAIT).toBe(DELETE_REQUESTS);
    const status = await dueMessage(acme);
    await expect.poll(status, WAIT).toBe("sent");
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
    const status = await dueMessage(acme);
    await expect.poll(status, WAIT).toBe("sent");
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
    const status = await dueMessage(acme);
    await expect.poll(status, WAIT).toBe("sent");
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
      const status = await dueMessage(await space(`Neighbour ${pass}`));
      await expect.poll(status, WAIT).toBe("sent");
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
