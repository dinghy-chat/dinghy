import { randomUUID } from "node:crypto";
import { type Command, Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, expect, test, vi } from "vitest";
import { VALKEY_URL } from "../test/env.ts";
import { sha256Hex } from "./identity.ts";
import { createRateLimit, createSlots } from "./rate-limit.ts";

const logger = pino({ level: "silent" });
const valkey = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });

afterAll(() => valkey.disconnect());

test("slots admit up to their count, and send their script by its hash after the first time", async () => {
  await valkey.ping();
  const sent = vi.spyOn(valkey, "sendCommand");
  const slots = createSlots(valkey, logger);
  const key = `dinghy:test-slots:${randomUUID()}`;
  const first = await slots.take(key, 2, 10_000);
  expect(await slots.take(key, 2, 10_000)).not.toBeNull();
  expect(await slots.take(key, 2, 10_000)).toBeNull();
  first?.release();
  await valkey.ping();
  expect(await slots.take(key, 2, 10_000)).not.toBeNull();
  const scripts = sent.mock.calls
    .map(([command]) => (command as Command).name)
    .filter((name) => name === "eval" || name === "evalsha");
  sent.mockRestore();
  expect(scripts).toEqual(["eval", "evalsha", "evalsha", "evalsha"]);
});

test("a refusal in the last fraction of a second asks for one second", async () => {
  const subject = randomUUID();
  const key = `dinghy:limit:ending:${sha256Hex(subject)}`;
  await valkey.set(key, 1, "PX", 400);
  const limit = createRateLimit(valkey, logger);
  expect(await limit.hit("ending", subject, 1, 3600)).toBe(1);
});
