import { eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { expect, test } from "vitest";
import { createTestDatabase } from "../test/database.ts";
import { VALKEY_URL } from "../test/env.ts";
import { SITE } from "../test/visitors.ts";
import { siteHour } from "./db/schema.ts";
import { HOURS_KEY, hourKey, hourOf, rollUpHours } from "./site-hours.ts";
import { MINUTE_MS } from "./time.ts";
import { createWorkspace } from "./workspaces.ts";

test("a rerun skips an unchanged hour but saves a new peak time or title alone", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  await database.migrate();
  const owner = database.connect("migrator").db;
  const worker = database.connect("worker").db;
  const { id } = await createWorkspace(owner, "Rerun", [SITE]);
  const now = Date.UTC(2026, 0, 1, 12);
  const key = hourKey(id, hourOf(now));
  const valkey = new Redis(VALKEY_URL, { keyPrefix: `${id}:` });
  onTestFinished(async () => {
    await valkey.del(HOURS_KEY, key);
    valkey.disconnect();
  });
  const title = `t:${SITE}/`;
  await valkey.hset(key, { v: 1, pv: 1, "m:1": 1, [`p:${SITE}/`]: 1, [title]: "Home" });
  await valkey.sadd(HOURS_KEY, key);
  const rollUp = async () => {
    await rollUpHours(worker, valkey, now);
    const [row] = await owner
      .select({ ctid: sql<string>`ctid`, peakAt: siteHour.peakAt, titles: siteHour.titles })
      .from(siteHour)
      .where(eq(siteHour.workspaceId, id));
    return row;
  };

  const first = await rollUp();
  expect(first?.peakAt).toEqual(new Date(now + MINUTE_MS));
  // Even an update with identical values gives the row a new ctid.
  expect(await rollUp()).toEqual(first);
  await valkey.hset(key, { "m:1": 0, "m:2": 1 });
  expect((await rollUp())?.peakAt).toEqual(new Date(now + 2 * MINUTE_MS));
  await valkey.hset(key, title, "Welcome");
  expect((await rollUp())?.titles).toEqual({ [`${SITE}/`]: "Welcome" });
});
