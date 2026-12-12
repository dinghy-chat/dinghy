import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import * as schema from "./db/schema.ts";
import {
  operator,
  pushSubscription,
  storageDeletion,
  visitor,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { createSignals, OPERATORS, WORKER_CHANNEL } from "./live.ts";
import { appendMessage } from "./messages.ts";
import type { Push } from "./push.ts";
import { startWorker } from "./worker.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
/** Longer than any test here, so only a wake can end the worker's idle wait. */
const LONG_POLL_MS = 60_000;

let database: TestDatabase;
let app: Database;
let workerDb: Database;
let space: NewWorkspace;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  app = database.connect("app").db;
  workerDb = database.connect("worker").db;
  space = await createWorkspace(app, "A", ["https://app.example.com"]);
  const owner = database.connect("migrator").db;
  const operatorId = randomUUID();
  await owner.insert(operator).values({ id: operatorId, name: "Anna", email: "anna@example.com" });
  await owner.insert(workspaceMember).values({ workspaceId: space.id, operatorId, role: "member" });
  await owner.insert(pushSubscription).values({
    operatorId,
    endpoint: "https://push.example.com/anna",
    p256dh: "key",
    auth: "auth",
  });
});

afterAll(async () => {
  await database.drop();
});

async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function visitorWrites() {
  const visitorId = randomUUID();
  await withWorkspace(app, space.id, async (tx) => {
    await tx.insert(visitor).values({ workspaceId: space.id, id: visitorId, tokenHash: visitorId });
    await appendMessage(
      tx,
      space.id,
      { kind: "visitor", visitorId },
      { clientId: randomUUID(), body: "Hello" },
    );
  });
}

test("a wake ends the idle worker's wait, so a new alert goes out at once", async () => {
  let hookClaims = 0;
  const traced = drizzle(database.connect("worker").pool, {
    schema,
    logger: {
      logQuery(query) {
        if (query.includes("UPDATE webhook_delivery AS row")) hookClaims++;
      },
    },
  });
  let pushes = 0;
  const push: Push = {
    publicKey: "test",
    async send() {
      pushes += 1;
      return "sent";
    },
  };
  // The wake reaches the pass, whose new delivery rows must then wake the sends, as both loops
  // would otherwise wait the whole poll.
  const worker = startWorker({
    push,
    db: traced,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: LONG_POLL_MS,
  });
  try {
    // The first pass finds nothing, and the worker waits.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await visitorWrites();
    expect(pushes).toBe(0);
    worker.wake();
    await until(async () => pushes === 1);
    // Only the startup check. The new push must not poll for webhooks.
    expect(hookClaims).toBe(1);
  } finally {
    await worker.stop();
  }
});

test("a new alert reaches the operator while a file deletion waits for storage", async () => {
  const owner = database.connect("migrator").db;
  await withWorkspace(owner, space.id, (tx) =>
    tx.insert(storageDeletion).values({ workspaceId: space.id, storageKey: randomUUID() }),
  );
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let sent = false;
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: LONG_POLL_MS,
    store: {
      async put() {},
      async get() {
        return null;
      },
      delete() {
        started.resolve();
        return finish.promise;
      },
    },
    push: {
      publicKey: "test",
      async send() {
        sent = true;
        return "sent";
      },
    },
  });
  try {
    await started.promise;
    await visitorWrites();
    worker.wake();
    await expect.poll(() => sent, { timeout: 3000 }).toBe(true);
  } finally {
    finish.resolve();
    await worker.stop();
  }
});

test("a wake for the operators also wakes the worker, and a visitor's alone does not", async () => {
  const publisher = new Redis(VALKEY_URL);
  const listener = new Redis(VALKEY_URL);
  try {
    const heard: string[] = [];
    listener.on("message", (channel: string) => heard.push(channel));
    await listener.subscribe(WORKER_CHANNEL);
    const signals = createSignals(publisher, logger);
    signals.wake(space.id, randomUUID());
    signals.wake(space.id, OPERATORS);
    await until(async () => heard.length > 0);
    // Published in order on one connection, so the visitor's wake would have arrived first.
    expect(heard).toEqual([WORKER_CHANNEL]);
  } finally {
    publisher.disconnect();
    listener.disconnect();
  }
});
