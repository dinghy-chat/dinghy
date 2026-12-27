import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { createTestDatabase } from "../test/database.ts";
import { SITE } from "../test/visitors.ts";
import { conversation, siteHour, visitor } from "./db/schema.ts";
import { withWorkspace } from "./db/tenant.ts";
import { readSiteStats } from "./site-hours.ts";
import { createWorkspace } from "./workspaces.ts";

test("in Kolkata, visits and chats both start with the first UTC hour after local midnight", async ({
  onTestFinished,
}) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.drop());
  const owner = database.connect("migrator").db;
  const { id: workspaceId } = await createWorkspace(owner, "Kolkata", [SITE]);
  // Local midnight is 18:30 UTC. In each period the 18:45 chat belongs to the
  // excluded 18:00 hour, and the 19:00 chat starts the first included hour.
  const rows = ["2026-11-04", "2026-11-11"].flatMap((day) =>
    ["18:45", "19:00"].map((time) => ({
      id: randomUUID(),
      createdAt: new Date(`${day}T${time}:00Z`),
      hour: new Date(`${day}T${time.slice(0, 2)}:00:00Z`),
    })),
  );
  await owner
    .insert(visitor)
    .values(rows.map(({ id }) => ({ workspaceId, id, tokenHash: randomUUID() })));
  await owner
    .insert(conversation)
    .values(rows.map(({ id, createdAt }) => ({ workspaceId, visitorId: id, createdAt })));
  await owner.insert(siteHour).values(
    rows.map(({ hour }) => ({
      workspaceId,
      hour,
      visits: 1,
      pageViews: 1,
      peak: 0,
      pages: {},
      titles: {},
      referrers: {},
    })),
  );
  const stats = await withWorkspace(database.connect("app").db, workspaceId, (tx) =>
    readSiteStats(tx, workspaceId, {
      days: 7,
      timeZone: "Asia/Kolkata",
      now: new Date("2026-11-18T10:30:00Z"),
    }),
  );
  expect(stats).toMatchObject({
    visits: 1,
    chats: 1,
    previous: { visits: 1, chats: 1 },
    series: [1, 0, 0, 0, 0, 0, 0],
  });
});
