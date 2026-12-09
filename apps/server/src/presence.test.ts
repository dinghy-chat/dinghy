import { randomUUID } from "node:crypto";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { VALKEY_URL } from "../test/env.ts";
import { createPresence, createVisitorPresence } from "./presence.ts";

const logger = pino({ level: "silent" });
const connections: Redis[] = [];
function connect(): Redis {
  const client = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });
  connections.push(client);
  return client;
}

// Two connections and two objects, as two server instances have.
let first: ReturnType<typeof createPresence>;
let second: ReturnType<typeof createPresence>;

beforeAll(() => {
  first = createPresence(connect(), logger);
  second = createPresence(connect(), logger);
});

afterAll(() => {
  for (const client of connections) client.disconnect();
});

const space = () => randomUUID();
const visible = (viewing: string | null, left: string | null) => ({
  viewing,
  left,
  hidden: false,
  away: false,
});

describe("across two instances", () => {
  test("each instance sees what the other wrote", async () => {
    const workspace = space();
    const conversation = randomUUID();
    const anna = randomUUID();
    const ben = randomUUID();
    await first.beat(workspace, anna, visible(conversation, null));
    const state = await second.beat(workspace, ben, visible(conversation, null));
    expect(state?.viewers[conversation]?.sort()).toEqual([anna, ben].sort());
    expect((await first.online(workspace))?.sort()).toEqual([anna, ben].sort());
    expect((await second.online(workspace))?.sort()).toEqual([anna, ben].sort());
  });

  test("a leave on one instance clears it for the other", async () => {
    const workspace = space();
    const conversation = randomUUID();
    const anna = randomUUID();
    await first.beat(workspace, anna, visible(conversation, null));
    await second.leave(workspace, anna, conversation);
    expect(await first.online(workspace)).toEqual([]);
    const state = await first.beat(workspace, randomUUID(), visible(null, null));
    expect(state?.viewers).toEqual({});
  });
});

describe("clearing", () => {
  test("an operator who disconnects with no goodbye expires", async () => {
    const short = createPresence(connect(), logger, 100);
    const workspace = space();
    const conversation = randomUUID();
    await short.beat(workspace, randomUUID(), visible(conversation, null));
    expect(await short.online(workspace)).not.toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Nothing removed the entry, and the time alone ends it.
    expect(await short.online(workspace)).toEqual([]);
    const state = await short.beat(workspace, randomUUID(), visible(null, null));
    expect(state?.viewers).toEqual({});
  });

  test("a heartbeat keeps an operator present past the first expiry", async () => {
    const short = createPresence(connect(), logger, 200);
    const workspace = space();
    const anna = randomUUID();
    const conversation = randomUUID();
    await short.beat(workspace, anna, visible(conversation, null));
    await new Promise((resolve) => setTimeout(resolve, 120));
    await short.beat(workspace, anna, visible(conversation, null));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await short.online(workspace)).not.toEqual([]);
  });

  test("moving to another conversation leaves the first", async () => {
    const workspace = space();
    const anna = randomUUID();
    const one = randomUUID();
    const two = randomUUID();
    await first.beat(workspace, anna, visible(one, null));
    const state = await first.beat(workspace, anna, visible(two, one));
    expect(state?.viewers).toEqual({ [two]: [anna] });
  });

  test("leaving one conversation with the app still open stays online", async () => {
    const workspace = space();
    const anna = randomUUID();
    const one = randomUUID();
    await first.beat(workspace, anna, visible(one, null));
    const state = await first.beat(workspace, anna, visible(null, one));
    expect(state?.viewers).toEqual({});
    expect(await first.online(workspace)).not.toEqual([]);
  });

  test("a closing tab ends its conversation's mark, and keeps the operator online", async () => {
    const workspace = space();
    const anna = randomUUID();
    const conversation = randomUUID();
    await first.beat(workspace, anna, visible(conversation, null));
    await second.close(workspace, anna, conversation);
    expect(await first.online(workspace)).toEqual([anna]);
    const state = await first.beat(workspace, randomUUID(), visible(null, null));
    expect(state?.viewers).toEqual({});
  });

  test("a workspace that everyone left does not keep its key", async () => {
    const client = connect();
    const short = createPresence(client, logger, 50);
    const workspace = space();
    await short.beat(workspace, randomUUID(), visible(null, null));
    // The key lasts twice a hidden tab's mark, 4 times the visible one.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(await client.exists(`dinghy:presence:${workspace}`)).toBe(0);
  });
});

describe("a hidden tab", () => {
  const hidden = (left: string | null) => ({ viewing: null, left, hidden: true, away: false });

  test("stays online 4 times as long as a visible one, and views nothing", async () => {
    const short = createPresence(connect(), logger, 100);
    const workspace = space();
    const anna = randomUUID();
    const conversation = randomUUID();
    await short.beat(workspace, anna, visible(conversation, null));
    const state = await short.beat(workspace, anna, hidden(conversation));
    expect(state?.viewers).toEqual({});
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await short.online(workspace)).toEqual([anna]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await short.online(workspace)).toEqual([]);
  });

  test("a visible beat from another of the operator's tabs does not cut its mark short", async () => {
    const short = createPresence(connect(), logger, 100);
    const workspace = space();
    const anna = randomUUID();
    await short.beat(workspace, anna, hidden(null));
    // Anna's other tab, visible, beats after the hidden one and then closes.
    await short.beat(workspace, anna, visible(null, null));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await short.online(workspace)).toEqual([anna]);
  });
});

describe("away", () => {
  const away = (viewing: string | null) => ({ viewing, left: null, hidden: false, away: true });

  test("says what the operator views, and does not count them online", async () => {
    const workspace = space();
    const anna = randomUUID();
    const conversation = randomUUID();
    const state = await first.beat(workspace, anna, away(conversation));
    expect(state?.viewers).toEqual({ [conversation]: [anna] });
    expect(await first.online(workspace)).toEqual([]);
  });

  test("an away beat ends the online mark at once", async () => {
    const workspace = space();
    const anna = randomUUID();
    const ben = randomUUID();
    await first.beat(workspace, anna, visible(null, null));
    await first.beat(workspace, ben, visible(null, null));
    await first.beat(workspace, anna, away(null));
    expect(await first.online(workspace)).toEqual([ben]);
  });
});

test("one workspace sees nothing from another", async () => {
  const one = space();
  const two = space();
  const conversation = randomUUID();
  await first.beat(one, randomUUID(), visible(conversation, null));
  expect(await first.online(two)).toEqual([]);
  const state = await first.beat(two, randomUUID(), visible(null, null));
  expect(state?.viewers).toEqual({});
});

describe("with Valkey down", () => {
  test("no Valkey means unknown, and nothing throws", async () => {
    const none = createPresence(null, logger);
    expect(await none.online(space())).toBeNull();
    expect(await none.beat(space(), randomUUID(), visible(null, null))).toBeNull();
    await expect(none.leave(space(), randomUUID(), null)).resolves.toBeUndefined();
  });

  test("a failing Valkey means unknown, and nothing throws", async () => {
    const broken = new Redis("redis://127.0.0.1:1", {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    broken.on("error", () => {});
    connections.push(broken);
    const presence = createPresence(broken, logger);
    expect(await presence.online(space())).toBeNull();
    expect(await presence.beat(space(), randomUUID(), visible(null, null))).toBeNull();
  });
});

describe("visitor presence", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("a visitor is online while a stream is open on any instance, and offline at the last close", async () => {
    const one = createVisitorPresence(connect(), logger);
    const two = createVisitorPresence(connect(), logger);
    const workspace = space();
    const visitor = randomUUID();
    expect(await two.online(workspace, visitor)).toBe(false);
    const first = one.open(workspace, visitor);
    const again = one.open(workspace, visitor);
    const elsewhere = two.open(workspace, visitor);
    expect(await two.online(workspace, visitor)).toBe(true);
    expect(await one.online(space(), visitor)).toBe(false);
    first.release();
    first.release();
    elsewhere.release();
    expect(await one.online(workspace, visitor)).toBe(true);
    again.release();
    expect(await two.online(workspace, visitor)).toBe(false);
  });

  test("an open stream stays online past the lease, and a dead instance's visitors lapse", async () => {
    const client = connect();
    const dying = createVisitorPresence(client, logger, 300);
    const other = createVisitorPresence(connect(), logger, 300);
    const workspace = space();
    const visitor = randomUUID();
    dying.open(workspace, visitor);
    await wait(450);
    expect(await other.online(workspace, visitor)).toBe(true);
    client.disconnect();
    await wait(350);
    expect(await other.online(workspace, visitor)).toBe(false);
  });

  test("idle streams cost one write per renewal, not one per stream", async () => {
    const client = connect();
    const presence = createVisitorPresence(client, logger, 300);
    const workspace = space();
    const held = Array.from({ length: 50 }, () => presence.open(workspace, randomUUID()));
    await wait(50);
    const sent = vi.spyOn(client, "sendCommand");
    // Three renewals, every 100 ms.
    await wait(320);
    const commands = sent.mock.calls.length;
    sent.mockRestore();
    // A renewal is one transaction of 8 commands. One timer per stream would send 50 times as many.
    expect(commands).toBeGreaterThan(0);
    expect(commands).toBeLessThanOrEqual(4 * 8);
    for (const stream of held) stream.release();
  });

  test("a renewal sends no member, and a set Valkey lost comes back at the next one", async () => {
    const client = connect();
    const presence = createVisitorPresence(client, logger, 300);
    const workspace = space();
    const visitor = randomUUID();
    const stream = presence.open(workspace, visitor);
    await wait(50);
    expect(await presence.online(workspace, visitor)).toBe(true);
    const sent = vi.spyOn(client, "sendCommand");
    await wait(120);
    const adds = sent.mock.calls.filter(([command]) => command.name === "sadd");
    expect(adds).toEqual([]);
    sent.mockRestore();
    // As after a Valkey restart, which keeps nothing.
    const [held] = await client
      .keys("dinghy:visitors-held:*")
      .then((keys) =>
        Promise.all(
          keys.map(async (key) =>
            (await client.sismember(key, `${workspace}:${visitor}`)) ? key : null,
          ),
        ),
      )
      .then((keys) => keys.filter((key) => key !== null));
    if (held === undefined) throw new Error("The visitor's set is missing");
    await client.del(held);
    expect(await presence.online(workspace, visitor)).toBe(false);
    await wait(120);
    expect(await presence.online(workspace, visitor)).toBe(true);
    stream.release();
  });

  test("a set Valkey lost comes back whole, though a new visitor wrote it again first", async () => {
    const client = connect();
    const presence = createVisitorPresence(client, logger, 300);
    const workspace = space();
    const earlier = randomUUID();
    const stream = presence.open(workspace, earlier);
    await wait(50);
    const [held] = await client
      .keys("dinghy:visitors-held:*")
      .then((keys) =>
        Promise.all(
          keys.map(async (key) =>
            (await client.sismember(key, `${workspace}:${earlier}`)) ? key : null,
          ),
        ).then((found) => found.filter((key) => key !== null)),
      );
    if (held === undefined) throw new Error("The visitor's set is missing");
    // As after a Valkey restart, then a new visitor's stream before the next renewal. Both go out
    // on one connection before any timer runs, so no renewal comes between them.
    const deleted = client.del(held);
    const newer = randomUUID();
    const next = presence.open(workspace, newer);
    await deleted;
    await wait(120);
    expect(await presence.online(workspace, newer)).toBe(true);
    expect(await presence.online(workspace, earlier)).toBe(true);
    stream.release();
    next.release();
  });

  test("no Valkey means unknown", async () => {
    const none = createVisitorPresence(null, logger);
    none.open(space(), randomUUID()).release();
    expect(await none.online(space(), randomUUID())).toBeNull();
  });
});
