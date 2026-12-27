import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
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

const WAIT = { interval: 20, timeout: 5000 };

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

const POLL_QUERY = "select true from event where needs_alert";

function traceWorker(onQuery?: (query: string) => void) {
  const fanOut: string[] = [];
  const db = drizzle(database.connect("worker").pool, {
    schema,
    logger: {
      logQuery(query) {
        if (query.includes(POLL_QUERY)) fanOut.push("poll");
        if (query.includes("skip locked")) {
          if (query.includes('"needs_alert"')) fanOut.push("alerts");
          if (query.includes('"needs_webhook"')) fanOut.push("webhooks");
        }
        onQuery?.(query);
      },
    },
  });
  return { db, fanOut };
}

test("a wake ends the idle worker's wait, so a new alert goes out at once", async () => {
  let hookClaims = 0;
  const { db, fanOut } = traceWorker((query) => {
    if (query.includes("UPDATE webhook_delivery AS row")) hookClaims++;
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
    db,
    appDb: app,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: LONG_POLL_MS,
  });
  try {
    await expect.poll(() => fanOut, WAIT).toContain("webhooks");
    await expect.poll(() => hookClaims, WAIT).toBe(1);
    await visitorWrites();
    expect(pushes).toBe(0);
    worker.wake();
    await expect.poll(() => pushes, WAIT).toBe(1);
    // Only the startup check. The new push must not poll for webhooks.
    expect(hookClaims).toBe(1);
    expect(fanOut).not.toContain("poll");
  } finally {
    await worker.stop();
  }
});

const startPolling = (db: Database) =>
  startWorker({ db, appDb: app, logger, publicUrl: PUBLIC_URL, secret: AUTH_SECRET, pollMs: 20 });

test("empty polls skip both queues and still let the worker record its next heartbeat", async () => {
  let beats = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  const { db, fanOut } = traceWorker((query) => {
    if (query.includes('insert into "worker_heartbeat"')) beats++;
    // Let another heartbeat fall due without waiting 30 seconds.
    if (query.includes(POLL_QUERY)) vi.advanceTimersByTime(31_000);
  });
  const worker = startPolling(db);
  try {
    await expect.poll(() => beats, WAIT).toBeGreaterThanOrEqual(2);
    expect(fanOut.slice(0, 2)).toEqual(["alerts", "webhooks"]);
    expect(new Set(fanOut.slice(2))).toEqual(new Set(["poll"]));
  } finally {
    await worker.stop();
    vi.useRealTimers();
  }
});

test("a poll finds an alert without a wake and only the busy repeat checks webhooks", async () => {
  const { db, fanOut } = traceWorker();
  const worker = startPolling(db);
  try {
    await expect.poll(() => fanOut, WAIT).toContain("poll");
    await visitorWrites();
    await expect.poll(() => fanOut.slice(2), WAIT).toContain("webhooks");
    // The alert stage claims the message, then checks for more. The repeat runs both stages.
    const first = fanOut.indexOf("alerts", 2);
    expect(fanOut.slice(first - 1, first + 4)).toEqual([
      "poll",
      "alerts",
      "alerts",
      "alerts",
      "webhooks",
    ]);
  } finally {
    await worker.stop();
  }
});

test("when the poll fails the worker still checks both queues", async () => {
  const { db, fanOut } = traceWorker((query) => {
    if (query.includes(POLL_QUERY)) throw new Error("poll failed");
  });
  const worker = startPolling(db);
  try {
    await expect
      .poll(() => fanOut.slice(0, 5), WAIT)
      .toEqual(["alerts", "webhooks", "poll", "alerts", "webhooks"]);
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
    const afterVisitor = randomUUID();
    const afterOperators = randomUUID();
    await listener.subscribe(WORKER_CHANNEL, afterVisitor, afterOperators);
    const signals = createSignals(publisher, logger);
    // The same connection publishes each marker after all messages for that wake.
    signals.wake(space.id, randomUUID());
    await publisher.publish(afterVisitor, "");
    signals.wake(space.id, OPERATORS);
    await publisher.publish(afterOperators, "");
    await expect.poll(() => heard.at(-1), WAIT).toBe(afterOperators);
    expect(heard).toEqual([afterVisitor, WORKER_CHANNEL, afterOperators]);
  } finally {
    publisher.disconnect();
    listener.disconnect();
  }
});
