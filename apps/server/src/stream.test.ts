import { spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { Redis } from "iovalkey";
import { SignJWT } from "jose";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import {
  AUTH_SECRET,
  fromSocket,
  NODE_COMPILE_CACHE,
  PUBLIC_URL,
  VALKEY_URL,
} from "../test/env.ts";
import { hostToken } from "../test/host-tokens.ts";
import { sendOperatorMessage } from "../test/messages.ts";
import { newVisitor as createVisitor, SITE as ORIGIN, visitorSays } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { message, operator, visitor, workspace, workspaceMember } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { createLive, type Live, noLive } from "./live.ts";
import { deleteMessage } from "./message-changes.ts";
import { appendMessage, setConversationStatus } from "./messages.ts";
import { openLiveStream, type StreamOptions } from "./stream.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const WAIT_MS = 8000;
const OPERATOR = "00000000-0000-4000-8000-0000000000f2";
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let a: NewWorkspace;

function publisherForTest(url = VALKEY_URL) {
  const publisher = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  publisher.on("error", () => {});
  const live = createLive(publisher, url, logger);
  onTestFinished(() => {
    live.stop();
    publisher.disconnect();
  });
  return live;
}

function instance(stream?: Partial<StreamOptions>, url = VALKEY_URL): { app: App; live: Live } {
  const live = publisherForTest(url);
  const app = createApp({
    db,
    logger,
    live,
    checks: { postgres: ok, valkey: ok },
    stream: { heartbeatMs: 25_000, lifetimeMs: 60_000, ...stream },
  });
  return { app, live };
}

const newVisitor = (app: App, key = a.publicKey) => createVisitor(app, key);
const send = (app: App, token: string, clientId: string, body: string) =>
  visitorSays(app, a.publicKey, token, body, { clientId });

interface StreamEvent {
  event: string;
  id: string | undefined;
  data: Record<string, unknown>;
}

/** A small client that reads the stream the way the widget will: with fetch and a bearer token. */
async function connect(
  app: App,
  token: string,
  after?: string,
  origin = ORIGIN,
  key = a.publicKey,
  address?: string,
  newest = false,
) {
  const query = `?newest=${newest}${after === undefined ? "" : `&after=${after}`}`;
  const response = await app.request(
    `/v1/widget/${key}/stream${query}`,
    { headers: { origin, authorization: `Bearer ${token}` } },
    address === undefined ? undefined : fromSocket(address),
  );
  // Cancelling the body is what a real disconnect does to the server's stream.
  const reader = response.status === 200 ? response.body?.getReader() : undefined;
  const events: StreamEvent[] = [];
  let rawText = "";
  let ended = false;
  let readError: unknown;
  const reading = (async () => {
    if (reader === undefined) return;
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const chunk = await reader.read().catch(() => null);
      if (!chunk || chunk.done) break;
      const { value } = chunk;
      const text = decoder.decode(value, { stream: true });
      rawText += text;
      buffer += text;
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end === -1) break;
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const field = (name: string) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}: `))
            ?.slice(name.length + 2);
        const event = field("event");
        if (event !== undefined) {
          events.push({ event, id: field("id"), data: JSON.parse(field("data") ?? "{}") });
        }
      }
    }
    ended = true;
  })().catch((error: unknown) => {
    readError = error;
  });
  const close = () => {
    reader?.cancel().catch(() => {});
  };
  onTestFinished(async () => {
    close();
    await reading;
    if (readError !== undefined) throw readError;
  });
  const messages = () => events.filter((e) => e.event === "message").map((e) => e.data.body);
  return {
    response,
    events,
    messages,
    raw: () => rawText,
    ended: () => ended,
    reading,
    close,
    async until(predicate: () => boolean, what: string) {
      const deadline = Date.now() + WAIT_MS;
      while (!predicate()) {
        if (readError !== undefined) throw readError;
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for ${what}. Saw ${JSON.stringify(events)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    lastCursor: () => events.filter((e) => e.id !== undefined).at(-1)?.id,
    async expectUnauthorized() {
      await this.until(() => events.some((e) => e.event === "close"), "the refusal");
      expect(events.at(-1)?.data.reason).toBe("unauthorized");
      expect(messages()).toEqual([]);
    },
    async ready() {
      await this.until(() => events.some((e) => e.event === "ready"), "ready");
    },
  };
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 20).db;
  owner = database.connect("migrator").db;
  a = await createWorkspace(db, "A", [ORIGIN]);
  await owner.insert(operator).values({ id: OPERATOR, name: "Anna", email: "anna@example.com" });
  await owner
    .insert(workspaceMember)
    .values({ workspaceId: a.id, operatorId: OPERATOR, role: "owner" });
});

afterAll(async () => {
  await database.drop();
});

describe("delivery", () => {
  test("a stream tells a proxy such as nginx not to buffer it", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    const client = await connect(app, token);
    expect(client.response.headers.get("x-accel-buffering")).toBe("no");
    await client.ready();
    client.close();
  });

  test("a stream replays history, then reports ready", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    await send(app, token, "m1", "first");
    await send(app, token, "m2", "second");
    const client = await connect(app, token);
    expect(client.response.headers.get("content-type")).toContain("text/event-stream");
    expect(client.response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    await client.ready();
    expect(client.messages()).toEqual(["first", "second"]);
  });

  test("a message sent to one instance reaches a client on another", async () => {
    const one = instance();
    const two = instance();
    const { token } = await newVisitor(one.app);
    const client = await connect(two.app, token);
    await client.ready();
    await send(one.app, token, "across", "hello from one");
    await client.until(() => client.messages().length === 1, "the message");
    expect(client.messages()).toEqual(["hello from one"]);
  });

  test("a reply from an operator reaches the visitor", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const { conversationId } = await send(app, token, "q", "question");
    const client = await connect(app, token);
    await client.ready();
    await sendOperatorMessage(db, a.id, OPERATOR, conversationId, "answer");
    live.wake(a.id, visitorId);
    await client.until(() => client.messages().length === 2, "the reply");
    expect(client.events.filter((e) => e.event === "message").at(-1)?.data.fromVisitor).toBe(false);
  });

  test("a close reaches the visitor as a status line, live", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const { conversationId } = await send(app, token, "c", "question");
    const client = await connect(app, token);
    await client.ready();
    await withWorkspace(db, a.id, (tx) =>
      setConversationStatus(tx, a.id, conversationId, "closed", {
        kind: "operator",
        operatorId: OPERATOR,
      }),
    );
    live.wake(a.id, visitorId);
    await client.until(() => client.messages().length === 2, "the status line");
    const line = client.events.filter((e) => e.event === "message").at(-1)?.data;
    expect(line).toMatchObject({ kind: "closed", body: null });
  });

  test("a signal for one visitor delivers nothing to another", async () => {
    const { app } = instance();
    const first = await newVisitor(app);
    const second = await newVisitor(app);
    const recipient = await connect(app, first.token);
    const client = await connect(app, second.token);
    await Promise.all([recipient.ready(), client.ready()]);
    await send(app, first.token, "private", "private text");
    await recipient.until(
      () => recipient.messages().includes("private text"),
      "the private message",
    );
    expect(client.messages()).toEqual([]);
    expect(client.raw()).not.toContain("private text");
  });

  test("a stream connects from a cursor and skips what it has", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    await send(app, token, "c1", "seen");
    const first = await connect(app, token);
    await first.ready();
    const cursor = first.lastCursor();
    first.close();
    await send(app, token, "c2", "new");
    const second = await connect(app, token, cursor);
    await second.ready();
    expect(second.messages()).toEqual(["new"]);
  });

  test("a stale generation gets a resync, then the full history", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    await send(app, token, "r1", "one");
    const client = await connect(app, token, "999.5");
    await client.ready();
    expect(client.events.map((e) => e.event)).toEqual(["resync", "message", "ready"]);
  });
});

describe("a stream that starts with the newest messages", () => {
  const PAGE = 50;
  const connectNewest = (app: App, token: string, after?: string) =>
    connect(app, token, after, ORIGIN, a.publicKey, undefined, true);
  const readyOf = (client: { events: StreamEvent[] }) =>
    client.events.find((e) => e.event === "ready")?.data as { cursor: string; hasOlder?: boolean };

  /** A visitor with one question, then replies "2", "3" and so on, up to `count` messages. */
  async function longChat(app: App, count: number) {
    const { token, visitorId } = await newVisitor(app);
    const { conversationId } = await send(app, token, "1", "1");
    await withWorkspace(db, a.id, async (tx) => {
      for (let n = 2; n <= count; n += 1) {
        const author = { kind: "operator" as const, operatorId: OPERATOR, conversationId };
        await appendMessage(tx, a.id, author, { clientId: `${conversationId}-${n}`, body: `${n}` });
      }
    });
    return { token, visitorId, conversationId };
  }
  const numbers = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => `${from + index}`);

  test("it sends the newest page in order, says that older ones exist, then follows", async () => {
    const { app, live } = instance();
    const { token, visitorId, conversationId } = await longChat(app, PAGE + 2);
    const client = await connectNewest(app, token);
    await client.ready();
    expect(client.messages()).toEqual(numbers(3, PAGE + 2));
    expect(readyOf(client).hasOlder).toBe(true);
    await sendOperatorMessage(db, a.id, OPERATOR, conversationId, "live");
    live.wake(a.id, visitorId);
    await client.until(() => client.messages().length > PAGE, "the reply");
    expect(client.messages().slice(PAGE)).toEqual(["live"]);

    // The cursor of `ready` brings only what came after it.
    const again = await connectNewest(app, token, readyOf(client).cursor);
    await again.ready();
    expect(again.messages()).toEqual(["live"]);
    expect(readyOf(again).hasOlder).toBeUndefined();
  });

  test("a short history comes whole", async () => {
    const { app } = instance();
    const { token } = await longChat(app, PAGE);
    const client = await connectNewest(app, token);
    await client.ready();
    expect(client.messages()).toEqual(numbers(1, PAGE));
    expect(readyOf(client).hasOlder).toBe(false);
  });

  test("a client that does not ask for it still gets the whole history", async () => {
    const { app } = instance();
    const { token } = await longChat(app, PAGE + 2);
    const client = await connect(app, token);
    await client.ready();
    expect(client.messages()).toEqual(numbers(1, PAGE + 2));
    expect(readyOf(client)).not.toHaveProperty("hasOlder");
  });

  test("a client that drops inside the page gets the whole page again", async () => {
    const { app } = instance();
    const { token } = await longChat(app, PAGE + 2);
    const client = await connectNewest(app, token);
    await client.ready();
    const middle = client.events.filter((e) => e.event === "message")[10]?.id;
    expect(middle).toMatch(/^\d+\.0$/);
    const again = await connectNewest(app, token, middle);
    await again.ready();
    expect(again.messages()).toEqual(numbers(3, PAGE + 2));
    expect(readyOf(again).hasOlder).toBe(true);
  });

  test("a stale generation gets a resync, then the newest page", async () => {
    const { app } = instance();
    const { token } = await longChat(app, PAGE + 2);
    const client = await connectNewest(app, token, "999.5");
    await client.ready();
    expect(client.events[0]?.event).toBe("resync");
    expect(client.messages()).toEqual(numbers(3, PAGE + 2));
    expect(readyOf(client).hasOlder).toBe(true);
  });

  test("an edit of a message older than the page arrives as a change", async () => {
    const { app, live } = instance();
    const { token, visitorId, conversationId } = await longChat(app, PAGE + 2);
    const client = await connectNewest(app, token);
    await client.ready();
    await withWorkspace(db, a.id, async (tx) => {
      const [second] = await tx
        .select({ id: message.id })
        .from(message)
        .where(and(eq(message.conversationId, conversationId), eq(message.body, "2")));
      const editor = { operatorId: OPERATOR, mayDeleteAnyone: true };
      await deleteMessage(tx, a.id, conversationId, second?.id ?? "", editor);
    });
    live.wake(a.id, visitorId);
    await client.until(() => client.messages().length > PAGE, "the delete");
    expect(client.events.at(-1)?.data).toMatchObject({ body: null, deleted: true });
  });
});

describe("lost signals", () => {
  test("one wake delivers both committed messages in order", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    const write = (clientId: string, body: string) =>
      withWorkspace(db, a.id, (tx) =>
        appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId, body }),
      );
    await write("older", "older");
    await write("newer", "newer");
    live.wake(a.id, visitorId);
    await client.until(() => client.messages().length === 2, "both messages");
    expect(client.messages()).toEqual(["older", "newer"]);
    const cursor = client.lastCursor();
    client.close();
    const after = await connect(app, token, cursor);
    await after.ready();
    expect(after.messages()).toEqual([]);
  });

  test("a connected client recovers when the subscriber loses its connection", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    const admin = new Redis(VALKEY_URL);
    // The signal for this send goes nowhere, and the stream itself stays connected.
    await admin.call("CLIENT", "KILL", "TYPE", "pubsub");
    await send(app, token, "killed", "sent while away");
    admin.disconnect();
    await client.until(() => client.messages().length === 1, "the message after a reconnect");
    expect(client.ended()).toBe(false);
  });

  test("after a reconnect, the streams wake a few at a time, not all at once", async () => {
    const live = publisherForTest();
    const woken: number[] = [];
    const session = { wake: () => void woken.push(Date.now()), close() {} };
    await Promise.all(
      Array.from({ length: 1000 }, (_, index) => live.subscribe(a.id, `v${index}`, session)),
    );
    // The first connection wakes them too, so wait for that round to end.
    await expect.poll(() => woken.length, { timeout: 5000 }).toBe(1000);
    woken.length = 0;
    const admin = new Redis(VALKEY_URL);
    await admin.call("CLIENT", "KILL", "TYPE", "pubsub");
    admin.disconnect();
    await expect.poll(() => woken.length, { timeout: 5000 }).toBeGreaterThan(0);
    const first = woken[0] ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(woken.filter((at) => at - first < 150).length).toBeLessThan(500);
    await expect.poll(() => woken.length, { timeout: 5000 }).toBe(1000);
  });

  test("when a sender dies before publishing, the lifetime cap delivers the message", async () => {
    const { app } = instance({ lifetimeMs: 300 });
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    // It commits and never publishes.
    await withWorkspace(db, a.id, (tx) =>
      appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId: "dead", body: "kept" }),
    );
    await client.until(() => client.events.some((e) => e.event === "close"), "the lifetime cap");
    expect(client.events.at(-1)?.data.reason).toBe("lifetime");
    const reconnected = await connect(app, token);
    await reconnected.ready();
    expect(reconnected.messages()).toEqual(["kept"]);
  });

  test("a send succeeds with Valkey down, and a stream still catches up", async () => {
    const { app } = instance({}, "redis://127.0.0.1:1");
    const { token } = await newVisitor(app);
    const started = Date.now();
    await send(app, token, "down", "still stored");
    expect(Date.now() - started).toBeLessThan(1000);
    const client = await connect(app, token);
    await client.ready();
    expect(client.messages()).toEqual(["still stored"]);
  });
});

/** Forwards to Valkey only once started, so a test can boot an instance with Valkey down. */
async function valkeyProxy() {
  const free = net.createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const { port } = free.address() as net.AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  const target = new URL(VALKEY_URL);
  const sockets = new Set<net.Socket>();
  let broken = false;
  const proxy = net.createServer((client) => {
    client.on("error", () => {});
    if (broken) {
      sockets.add(client);
      client.on("data", () => client.write("!! not the protocol\r\n"));
      return;
    }
    const upstream = net.connect(Number(target.port), target.hostname);
    sockets.add(client).add(upstream);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });
  return {
    url: `redis://127.0.0.1:${port}`,
    start: () => new Promise<void>((resolve) => proxy.listen(port, "127.0.0.1", resolve)),
    /** Answers every connection with bytes that are not Valkey's protocol, a fatal error. */
    breakProtocol() {
      broken = true;
    },
    heal() {
      broken = false;
      for (const socket of sockets) socket.destroy();
    },
  };
}

describe("Valkey down at boot", () => {
  test("a stream opened during the outage gets the message when Valkey comes up", async () => {
    const proxy = await valkeyProxy();
    const { app } = instance({}, proxy.url);
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    await withWorkspace(db, a.id, (tx) =>
      appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId: "boot", body: "kept" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.messages()).toEqual([]);
    await proxy.start();
    await client.until(() => client.messages().length === 1, "the message");
  }, 20_000);

  test("another stream's cleanup cannot orphan a stream that is still subscribing", async () => {
    const proxy = await valkeyProxy();
    const { app } = instance({}, proxy.url);
    const first = await newVisitor(app);
    const second = await newVisitor(app);
    // The first stream waits for its subscription while the second opens and closes.
    const firstClient = connect(app, first.token);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const secondClient = await connect(app, second.token);
    await secondClient.ready();
    secondClient.close();
    await secondClient.reading;
    const client = await firstClient;
    await client.ready();
    await proxy.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The stream still receives signals, so a revoke reaches it.
    const other = instance();
    // Repeated, because a new instance drops a signal until its publisher has connected.
    const revoking = setInterval(() => other.live.revoke(a.id, first.visitorId), 100);
    await client
      .until(() => client.events.some((e) => e.event === "close"), "the revoke")
      .finally(() => clearInterval(revoking));
    expect(client.events.at(-1)?.data.reason).toBe("revoked");
  }, 20_000);
});

describe("a failed subscribe", () => {
  test("it does not block later streams in the workspace", async () => {
    const proxy = await valkeyProxy();
    proxy.breakProtocol();
    await proxy.start();
    const { app } = instance({}, proxy.url);
    const first = await newVisitor(app);
    const firstClient = await connect(app, first.token);
    await firstClient.ready();
    const second = await newVisitor(app);
    const secondClient = await connect(app, second.token);
    await secondClient.ready();
    proxy.heal();

    // Once Valkey answers again, a stream that subscribed during the failure gets signals.
    const other = instance();
    const revoking = setInterval(() => other.live.revoke(a.id, first.visitorId), 100);
    await firstClient
      .until(() => firstClient.events.some((e) => e.event === "close"), "the revoke")
      .finally(() => clearInterval(revoking));
    expect(firstClient.events.at(-1)?.data.reason).toBe("revoked");
    expect(secondClient.ended()).toBe(false);
  }, 20_000);
});

async function subscribers(workspaceId: string) {
  const admin = new Redis(VALKEY_URL);
  try {
    const reply = (await admin.call("PUBSUB", "NUMSUB", `dinghy:signals:${workspaceId}`)) as [
      string,
      number,
    ];
    return Number(reply[1]);
  } finally {
    admin.disconnect();
  }
}

describe("a client that stops reading", () => {
  test("the lifetime cap still releases its resources", async () => {
    const own = await createWorkspace(db, "Stalled", [ORIGIN]);
    const { app } = instance({ lifetimeMs: 200 });
    const { token } = await newVisitor(app, own.publicKey);
    await visitorSays(app, own.publicKey, token, "never read", { clientId: "s" });
    // This client never reads the body, so the first write blocks.
    const response = await app.request(`/v1/widget/${own.publicKey}/stream`, {
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    onTestFinished(() => response.body?.cancel());
    await expect.poll(() => subscribers(own.id), { timeout: 2000, interval: 10 }).toBe(1);
    await expect.poll(() => subscribers(own.id), { timeout: 5000 }).toBe(0);
  }, 10_000);
});

describe("access", () => {
  /** An instance that counts open streams in Valkey, as every real install does. */
  function counted() {
    const valkey = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });
    onTestFinished(() => valkey.disconnect());
    const live = publisherForTest();
    return createApp({
      db,
      logger,
      live,
      valkey,
      ipSecret: AUTH_SECRET,
      checks: { postgres: ok, valkey: ok },
      stream: { heartbeatMs: 25_000, lifetimeMs: 60_000 },
    });
  }
  // A new address each run, because these counts live in Valkey and outlast the test database.
  const randomAddress = () =>
    `198.18.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;
  const open = (app: App, token: string, address: string) =>
    connect(app, token, undefined, ORIGIN, a.publicKey, address);

  test("one visitor cannot hold more than 10 streams, and another visitor still connects", async () => {
    const app = counted();
    const address = randomAddress();
    const { token } = await newVisitor(app);
    const streams = [];
    for (let index = 0; index < 10; index++) {
      const stream = await open(app, token, address);
      expect(stream.response.status).toBe(200);
      streams.push(stream);
    }
    const refused = await open(app, token, address);
    expect(refused.response.status).toBe(429);
    expect(refused.response.headers.get("retry-after")).not.toBeNull();
    expect((await open(app, (await newVisitor(app)).token, address)).response.status).toBe(200);
    streams[0]?.close();
    await expect
      .poll(async () => {
        const again = await open(app, token, address);
        again.close();
        return again.response.status;
      })
      .toBe(200);
  });

  test("one address cannot hold more than 50 streams, and another address still connects", async () => {
    const app = counted();
    const address = randomAddress();
    for (let person = 0; person < 5; person++) {
      const { token } = await newVisitor(app);
      for (let index = 0; index < 10; index++) {
        expect((await open(app, token, address)).response.status).toBe(200);
      }
    }
    const { token } = await newVisitor(app);
    const refused = await open(app, token, address);
    expect(refused.response.status).toBe(429);
    // The cap is per address, so the same visitor still opens from another one.
    expect((await open(app, token, randomAddress())).response.status).toBe(200);
  });

  async function shortToken(subject: string, secondsLeft: number): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(a.publicKey)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + secondsLeft)
      .sign(new TextEncoder().encode(a.signingSecret));
  }

  test("a stream with no valid token is refused", async () => {
    const { app } = instance();
    const client = await connect(app, "dbt_wrong");
    expect(client.response.status).toBe(401);
  });

  test("a stream from another site is refused", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    const client = await connect(app, token, undefined, "https://evil.example.com");
    expect(client.response.status).toBe(403);
  });

  test("a long replay checks access before each page", async () => {
    let reads = 0;
    const route = new Hono();
    route.get("/", (c) =>
      openLiveStream(c, {
        live: noLive,
        logger,
        options: { heartbeatMs: 25_000, lifetimeMs: 60_000 },
        workspaceId: a.id,
        subscriber: "anyone",
        expiresAt: undefined,
        after: undefined,
        read: async () => {
          reads++;
          if (reads > 1) return null;
          return {
            items: [{ event: "change", seq: 1n, data: {} }],
            cursor: { generation: 1, seq: 1n },
            hasMore: true,
            resync: false,
          };
        },
      }),
    );
    const response = await route.request("/");
    const text = await response.text();
    expect(reads).toBe(2);
    expect(text.match(/^event: .+$/gm)).toEqual(["event: change", "event: close"]);
    expect(text).toContain('"reason":"unauthorized"');
  });

  test("an older tab's token does not overwrite newer user data", async () => {
    const { app } = instance();
    const now = Math.floor(Date.now() / 1000);
    const token = (plan: string, issuedAt: number) =>
      hostToken(a, "two-tabs", { attributes: { plan } }, issuedAt);
    const older = await token("free", now - 60);
    const newer = await token("pro", now);
    const client = await connect(app, older);
    await client.ready();
    await send(app, newer, "upgrade", "hello");
    await client.until(() => client.messages().length === 1, "the wake");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(visitor).where(eq(visitor.userId, "two-tabs")),
    );
    expect(row?.attributes).toEqual({ plan: "pro" });
  });

  test("a stream closes when its token expires", async () => {
    const { app } = instance();
    const client = await connect(app, await shortToken("expiring", 2));
    await client.ready();
    await client.until(() => client.events.some((e) => e.event === "close"), "the expiry");
    expect(client.events.at(-1)?.data.reason).toBe("expired");
  }, 10_000);

  test("a revoke signal closes the stream at once, on another instance too", async () => {
    const one = instance();
    const two = instance();
    const { token, visitorId } = await newVisitor(one.app);
    const client = await connect(two.app, token);
    await client.ready();
    one.live.revoke(a.id, visitorId);
    await client.until(() => client.events.some((e) => e.event === "close"), "the revoke");
    expect(client.events.at(-1)?.data.reason).toBe("revoked");
  });

  test("when a revoke signal is lost, the next read closes the stream before it sends data", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    // The site loses access, and no revoke signal goes out.
    await withWorkspace(db, a.id, (tx) =>
      tx.update(workspace).set({ allowedOrigins: [] }).where(eq(workspace.id, a.id)),
    );
    try {
      await withWorkspace(db, a.id, (tx) =>
        appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId: "late", body: "late" }),
      );
      live.wake(a.id, visitorId);
      await client.expectUnauthorized();
    } finally {
      await withWorkspace(db, a.id, (tx) =>
        tx
          .update(workspace)
          .set({ allowedOrigins: [ORIGIN] })
          .where(eq(workspace.id, a.id)),
      );
    }
  });
  test("when a token stops working, the next read closes the stream before it sends data", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    await withWorkspace(db, a.id, (tx) =>
      appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId: "gone", body: "gone" }),
    );
    // A token unused for a year has expired, and nothing signals it.
    await withWorkspace(db, a.id, (tx) =>
      tx
        .update(visitor)
        .set({ tokenUsedAt: sql`now() - interval '2 years'` })
        .where(eq(visitor.id, visitorId)),
    );
    live.wake(a.id, visitorId);
    await client.expectUnauthorized();
  });

  test("when the workspace is suspended, the next read closes the stream before it sends data", async () => {
    const own = await createWorkspace(db, "Suspended later", [ORIGIN]);
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app, own.publicKey);
    const client = await connect(app, token, undefined, ORIGIN, own.publicKey);
    await client.ready();
    await withWorkspace(db, own.id, (tx) =>
      appendMessage(tx, own.id, { kind: "visitor", visitorId }, { clientId: "late", body: "late" }),
    );
    await owner.update(workspace).set({ suspendedAt: new Date() }).where(eq(workspace.id, own.id));
    live.wake(own.id, visitorId);
    await client.expectUnauthorized();
  });

  test("when the signing secret changes, the next read closes a signed-in stream before it sends data", async () => {
    const own = await createWorkspace(db, "Rotated later", [ORIGIN]);
    const { app, live } = instance();
    const token = await hostToken(own, "rotated");
    const client = await connect(app, token, undefined, ORIGIN, own.publicKey);
    await client.ready();
    const [signedIn] = await withWorkspace(db, own.id, (tx) =>
      tx.select({ id: visitor.id }).from(visitor).where(eq(visitor.userId, "rotated")),
    );
    if (signedIn === undefined) throw new Error("the stream made no visitor");
    await withWorkspace(db, own.id, (tx) =>
      appendMessage(
        tx,
        own.id,
        { kind: "visitor", visitorId: signedIn.id },
        { clientId: "late", body: "late" },
      ),
    );
    // The site rotates its secret, and nothing signals it.
    await owner
      .update(workspace)
      .set({ signingSecret: "a-new-secret-the-old-token-was-not-signed-with" })
      .where(eq(workspace.id, own.id));
    live.wake(own.id, signedIn.id);
    await client.expectUnauthorized();
  });

  test("a wake checks access and reads its page in one transaction", async () => {
    const { app, live } = instance();
    const { token, visitorId } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    await withWorkspace(db, a.id, (tx) =>
      appendMessage(tx, a.id, { kind: "visitor", visitorId }, { clientId: "one", body: "one" }),
    );
    let checkouts = 0;
    const count = () => {
      checkouts += 1;
    };
    db.$client.on("acquire", count);
    try {
      live.wake(a.id, visitorId);
      await client.until(() => client.messages().length === 1, "the wake");
    } finally {
      db.$client.off("acquire", count);
    }
    expect(checkouts).toBe(1);
  });
});

describe("the connection", () => {
  async function webServer() {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("./main.ts", import.meta.url)), "web"],
      {
        env: {
          ...process.env,
          NODE_COMPILE_CACHE,
          AUTH_SECRET,
          PUBLIC_URL,
          DATABASE_URL: database.url("app"),
          VALKEY_URL,
          PORT: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    await expect.poll(() => output.includes("listening"), { timeout: 10_000 }).toBe(true);
    const port = JSON.parse(output.split("\n").find((l) => l.includes("listening")) ?? "{}").port;

    return {
      port,
      async stop() {
        const started = Date.now();
        child.kill("SIGTERM");
        expect(await exited).toBe(0);
        expect(Date.now() - started).toBeLessThan(8000);
      },
    };
  }

  test("a stream sends a heartbeat", async () => {
    const { app } = instance({ heartbeatMs: 50 });
    const { token } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    await client.until(() => client.raw().includes(": ping"), "a heartbeat");
  });

  test("an open stream holds no database connection", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    const client = await connect(app, token);
    await client.ready();
    const { rows } = await owner.execute<{ state: string }>(
      sql`select state from pg_stat_activity
          where datname = current_database() and usename = 'dinghy_app' and state <> 'idle'`,
    );
    expect(rows).toEqual([]);
    client.close();
  });

  test("a client that disconnects releases its subscription", async () => {
    const own = await createWorkspace(db, "Own channel", [ORIGIN]);
    const { app } = instance();
    const { token } = await newVisitor(app, own.publicKey);
    const client = await connect(app, token, undefined, ORIGIN, own.publicKey);
    await client.ready();
    expect(await subscribers(own.id)).toBe(1);
    client.close();
    await client.reading;
    await expect.poll(() => subscribers(own.id), { timeout: 2000 }).toBe(0);
  });

  test("stopping an instance with a stalled client finishes before Docker's kill timeout", async () => {
    const own = await createWorkspace(db, "Stalled stop", [ORIGIN]);
    const { app } = instance();
    const { token, visitorId } = await newVisitor(app, own.publicKey);
    const conversationRow = await withWorkspace(db, own.id, (tx) =>
      appendMessage(tx, own.id, { kind: "visitor", visitorId }, { clientId: "c", body: "first" }),
    );
    // Far more history than the socket buffers hold, so the server's writes block.
    await owner.execute(sql`
      insert into message (workspace_id, conversation_id, seq, kind, author_visitor_id, client_id, body)
      select ${own.id}::uuid, ${conversationRow.message.conversationId}::uuid, 1000 + n, 'text',
             ${visitorId}::uuid, 'bulk-' || n, repeat('x', 10000)
      from generate_series(1, 3000) as n
    `);
    const { port, stop } = await webServer();
    // A raw socket that sends the request and then never reads.
    const socket = net.connect(port, "127.0.0.1");
    socket.pause();
    onTestFinished(() => {
      socket.destroy();
    });
    let failure: Error | undefined;
    socket.on("error", (error) => {
      failure = error;
    });
    socket.write(
      `GET /v1/widget/${own.publicKey}/stream HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nAuthorization: Bearer ${token}\r\n\r\n`,
    );
    await expect.poll(() => subscribers(own.id), { timeout: 5000 }).toBe(1);
    expect(failure).toBeUndefined();
    await stop();
  }, 30_000);

  test("stopping an instance with a live stream finishes before Docker's kill timeout", async () => {
    const { app } = instance();
    const { token } = await newVisitor(app);
    const { port, stop } = await webServer();
    const response = await fetch(`http://127.0.0.1:${port}/v1/widget/${a.publicKey}/stream`, {
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    onTestFinished(() => reader?.cancel());
    const decoder = new TextDecoder();
    let text = "";
    const readAll = (async () => {
      while (reader !== undefined) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value);
      }
    })();
    await expect.poll(() => text.includes("event: ready"), { timeout: 5000 }).toBe(true);

    await stop();
    await readAll;
    expect(text).toContain('"reason":"stopping"');
  }, 25_000);
});
