import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { addOperator, signedInOperator } from "../test/operators.ts";
import { asOperator, fromOwnAddress, type Server } from "../test/requests.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import {
  apiKey,
  apiKeyCredential,
  attachment,
  businessHours,
  conversation,
  conversationLabel,
  draftReply,
  event,
  label,
  message,
  pageView,
  replyAddress,
  savedReply,
  subscription,
  visitor,
  webhook,
  webhookDelivery,
  widgetSiteSeen,
  workspace,
  workspaceLogo,
  workspaceMember,
} from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { noLive } from "./live.ts";
import { createRateLimit } from "./rate-limit.ts";
import { localStore, type ObjectStore } from "./storage.ts";
import { createUploads } from "./uploads.ts";
import { startWorker } from "./worker.ts";
import { purgeDeletedWorkspaces, registerWorkspaceDelete } from "./workspace-delete.ts";
import { createWorkspace, widgetWorkspace } from "./workspaces.ts";

// The owner's delete and the worker's purge on a self-hosted install, with no cloud settings.
// The cloud's cases, with Stripe, are in ee/server/lifecycle.test.ts.

const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let workerDb: Database;
let owner: Database;
let valkey: Redis;
let auth: Auth;
let app: Server;
let store: ObjectStore;
let directory: string;

const workspaceRow = async (workspaceId: string) =>
  (await owner.select().from(workspace).where(eq(workspace.id, workspaceId)))[0];

const subscriptionRow = async (workspaceId: string) =>
  (await owner.select().from(subscription).where(eq(subscription.workspaceId, workspaceId)))[0];

/** Tenant tables that still hold a row of this workspace. */
async function leftovers(workspaceId: string): Promise<string[]> {
  const tables = await owner.execute<{ table_name: string }>(
    sql`select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'workspace_id'`,
  );
  const left: string[] = [];
  for (const { table_name } of tables.rows) {
    const found = await owner.execute<{ count: string }>(
      sql`select count(*) as count from ${sql.identifier(table_name)} where workspace_id = ${workspaceId}`,
    );
    if (Number(found.rows[0]?.count) > 0) left.push(table_name);
  }
  return left;
}

/** Runs the real worker, with no cloud settings, until the workspace row is gone. */
async function purgeUntilGone(workspaceId: string, files: ObjectStore = store) {
  const worker = startWorker({
    db: workerDb,
    appDb: db,
    logger,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    store: files,
    pollMs: 20,
    lifecycleMs: 20,
  });
  try {
    await expect
      .poll(() => workspaceRow(workspaceId), { timeout: 10_000, interval: 50 })
      .toBeUndefined();
  } finally {
    await worker.stop();
  }
  expect(await readdir(join(directory, "uploads", workspaceId)).catch(() => [])).toEqual([]);
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 20).db;
  workerDb = database.connect("worker", 10).db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  directory = await mkdtemp(join(tmpdir(), "dinghy-workspace-delete-"));
  store = localStore(join(directory, "uploads"));
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = fromOwnAddress(
    createApp({
      auth,
      db,
      logger,
      valkey,
      uploads: createUploads({ store, secret: AUTH_SECRET, publicUrl: PUBLIC_URL }),
      trustedProxyHops: 1,
      limitScale: 100,
      checks: { postgres: ok, valkey: ok },
    }),
  );
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

describe("the owner's delete", () => {
  test("works on a self-hosted install, with no Stripe", async () => {
    // A self-hosted server keeps its last workspace, so this one is not the last.
    await createWorkspace(db, "Stays", []);
    const created = await ownedWorkspace("Home");
    // A visitor's page journey, so the check below covers it.
    const [seen] = await owner
      .insert(visitor)
      .values({ workspaceId: created.id, tokenHash: "home-visitor" })
      .returning({ id: visitor.id });
    await owner.insert(pageView).values({
      workspaceId: created.id,
      visitorId: seen?.id ?? "",
      path: "https://home.example/pricing",
    });
    // A key's reply and a webhook's delivery, whose foreign keys the purge must delete in order.
    const [key] = await owner
      .insert(apiKey)
      .values({
        workspaceId: created.id,
        name: "Bot",
        tokenHash: "home-key",
        createdBy: created.ownerId,
      })
      .returning({ id: apiKey.id });
    const [talk] = await owner
      .insert(conversation)
      .values({
        workspaceId: created.id,
        visitorId: seen?.id ?? "",
        humanSince: new Date(),
        handoffByApiKeyId: key?.id ?? "",
      })
      .returning({ id: conversation.id });
    const [said] = await owner
      .insert(message)
      .values({
        workspaceId: created.id,
        conversationId: talk?.id ?? "",
        seq: 1n,
        kind: "text",
        clientId: "bot-1",
        body: "Hello",
        authorApiKeyId: key?.id ?? "",
      })
      .returning({ id: message.id });
    const [hook] = await owner
      .insert(webhook)
      .values({
        workspaceId: created.id,
        url: "https://hooks.example.com",
        secret: "whsec_home",
        events: ["message.created"],
      })
      .returning({ id: webhook.id });
    await owner.insert(webhookDelivery).values({
      workspaceId: created.id,
      webhookId: hook?.id ?? "",
      eventId: crypto.randomUUID(),
      type: "message.created",
      conversationId: talk?.id ?? "",
      messageId: said?.id ?? "",
    });
    // A grant's token, a sent draft and a site, whose foreign keys the purge must also order.
    await owner.insert(apiKeyCredential).values({
      workspaceId: created.id,
      apiKeyId: key?.id ?? "",
      kind: "refresh",
      tokenHash: "home-refresh",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await owner.insert(draftReply).values({
      workspaceId: created.id,
      conversationId: talk?.id ?? "",
      apiKeyId: key?.id ?? "",
      clientId: "draft-1",
      body: "Hello",
      replyToMessageId: said?.id ?? "",
      resolved: "sent",
      resolvedByOperatorId: created.ownerId,
      resolvedAt: new Date(),
      sentMessageId: said?.id ?? "",
    });
    await owner
      .insert(widgetSiteSeen)
      .values({ workspaceId: created.id, origin: "https://home.example" });
    // A saved reply and a label on the conversation, which go with the workspace row by cascade.
    await owner
      .insert(savedReply)
      .values({ workspaceId: created.id, shortcut: "hello", body: "Hello" });
    // A reply address, which goes with its conversation by its foreign key.
    await owner.insert(replyAddress).values({
      workspaceId: created.id,
      tokenHash: "home-reply",
      visitorId: seen?.id ?? "",
      conversationId: talk?.id ?? "",
    });
    await owner.insert(businessHours).values({
      workspaceId: created.id,
      enabled: true,
      timeZone: "Europe/Paris",
      week: { mon: [["09:00", "18:00"]], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    });
    const [tag] = await owner
      .insert(label)
      .values({ workspaceId: created.id, name: "Billing" })
      .returning({ id: label.id });
    await owner.insert(conversationLabel).values({
      workspaceId: created.id,
      conversationId: talk?.id ?? "",
      labelId: tag?.id ?? "",
    });
    // A logo, which goes with the workspace row by its foreign key.
    await owner
      .insert(workspaceLogo)
      .values({ workspaceId: created.id, data: Buffer.from("logo") });
    // The widget's request keeps the key's lookup, and the delete must still reach it.
    const appearance = () => app.request(`/v1/widget/${created.publicKey}/appearance`);
    expect((await appearance()).status).toBe(200);
    const response = await deleteAs(created, "Home");
    expect(response.status).toBe(200);
    expect((await appearance()).status).toBe(404);
    // No billing to clear, so the real worker's next pass purges it at once.
    await purgeUntilGone(created.id);
    expect(await leftovers(created.id)).toEqual([]);
  });
});

describe("the purge of a large workspace", () => {
  /** More rows than one batch removes, and a stored file. */
  const EVENTS = 2500;
  async function largeWorkspace(name: string, events = EVENTS) {
    const space = await ownedWorkspace(name);
    await owner.insert(event).values(
      Array.from({ length: events }, (_, index) => ({
        workspaceId: space.id,
        seq: BigInt(index + 1),
        kind: "workspace.changed" as const,
        payload: {},
      })),
    );
    const [guest] = await owner
      .insert(visitor)
      .values({ workspaceId: space.id, tokenHash: `large-${space.id}` })
      .returning({ id: visitor.id });
    const [talk] = await owner
      .insert(conversation)
      .values({ workspaceId: space.id, visitorId: guest?.id ?? "" })
      .returning({ id: conversation.id });
    const [said] = await owner
      .insert(message)
      .values({
        workspaceId: space.id,
        conversationId: talk?.id ?? "",
        seq: 1n,
        kind: "image",
        clientId: "large-1",
        authorVisitorId: guest?.id ?? "",
      })
      .returning({ id: message.id });
    const storageKey = `${space.id}/${randomUUID()}`;
    await store.put(storageKey, new Uint8Array([1]), "image/webp");
    await owner.insert(attachment).values({
      workspaceId: space.id,
      messageId: said?.id ?? "",
      storageKey,
      byteSize: 1,
      contentType: "image/webp",
      width: 1,
      height: 1,
    });
    return { ...space, storageKey };
  }
  const eventsOf = (workspaceId: string) => owner.$count(event, eq(event.workspaceId, workspaceId));

  test("goes on after a crash, and the workspace stays gone and its neighbour whole", async () => {
    const neighbour = await largeWorkspace("Neighbour");
    const large = await largeWorkspace("Large");
    const before = await leftovers(neighbour.id);
    expect((await deleteAs(large, "Large")).status).toBe(200);
    // One batch commits, and then the worker crashes.
    expect(await purgeDeletedWorkspaces(workerDb)).toBe(true);
    const left = await eventsOf(large.id);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(EVENTS);
    expect((await app.request(`/v1/widget/${large.publicKey}/appearance`)).status).toBe(404);
    const settings = `/v1/operator/workspaces/${large.id}/settings`;
    expect((await asOperator(app, large.cookie, "GET", settings)).status).toBe(404);

    await purgeUntilGone(large.id);
    expect(await leftovers(large.id)).toEqual([]);
    expect(await leftovers(neighbour.id)).toEqual(before);
    expect(await eventsOf(neighbour.id)).toBe(EVENTS);
    expect(await store.get(neighbour.storageKey)).not.toBeNull();
  });

  test("lets the worker's other jobs run between its batches", async () => {
    // The file's delete runs beside the batches, so there are enough of them to outlast it.
    await createWorkspace(db, "Neighbour", []);
    const large = await largeWorkspace("Busy", 4 * EVENTS);
    expect((await deleteAs(large, "Busy")).status).toBe(200);
    // The first batch queues the file, whose delete is another job.
    let eventsAtFile = 0;
    await purgeUntilGone(large.id, {
      ...store,
      async delete(key, signal) {
        if (key === large.storageKey) eventsAtFile = await eventsOf(large.id);
        await store.delete(key, signal);
      },
    });
    expect(eventsAtFile).toBeGreaterThan(0);
  });
});

describe("a self-hosted install", () => {
  // With no cloud settings, the worker runs no subscription lifecycle at all, so no clock matters.
  test("never goes read-only, however long it runs", async () => {
    const created = await createWorkspace(db, "Forever", []);
    const worker = startWorker({
      db: workerDb,
      appDb: db,
      logger,
      publicUrl: PUBLIC_URL,
      secret: AUTH_SECRET,
      store,
      pollMs: 20,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await worker.stop();
    expect(await widgetWorkspace(db, created.publicKey)).not.toBeNull();
    expect(await workspaceRow(created.id)).toMatchObject({ active: true, deletedAt: null });
    expect(await subscriptionRow(created.id)).toBeUndefined();
  });
});

/** A workspace with an owner who is signed in. */
async function ownedWorkspace(name: string) {
  const created = await createWorkspace(db, name, []);
  const { id: ownerId, cookie } = await signedInOperator({
    app,
    auth,
    owner,
    workspaceId: created.id,
  });
  return { ...created, ownerId, cookie };
}

/** Marks every other workspace deleted for `work`, then brings them back for the other tests. */
async function asOnlyWorkspaces(keep: string[], work: () => Promise<void>) {
  const others = await owner
    .update(workspace)
    .set({ deletedAt: new Date() })
    .where(and(isNull(workspace.deletedAt), notInArray(workspace.id, keep)))
    .returning({ id: workspace.id });
  try {
    await work();
  } finally {
    const ids = others.map((one) => one.id);
    if (ids.length > 0) {
      await owner.update(workspace).set({ deletedAt: null }).where(inArray(workspace.id, ids));
    }
  }
}

const deleteAs = (space: { id: string; cookie: string }, name: string, server = app) =>
  asOperator(server, space.cookie, "DELETE", `/v1/operator/workspaces/${space.id}`, { name });

const settingsOf = async (space: { id: string; cookie: string }) => {
  const response = await asOperator(
    app,
    space.cookie,
    "GET",
    `/v1/operator/workspaces/${space.id}/settings`,
  );
  return (await response.json()) as {
    deletion: { conversations: number; uploads: number; members: number; onlyWorkspace: boolean };
  };
};

describe("the last workspace", () => {
  test("a self-hosted server refuses to delete it, and the settings say why", async () => {
    await createWorkspace(db, "Neighbour", []);
    const last = await ownedWorkspace("Last");

    await asOnlyWorkspaces([last.id], async () => {
      expect((await settingsOf(last)).deletion.onlyWorkspace).toBe(true);
      const response = await deleteAs(last, "Last");
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "last_workspace" } });
      expect(await workspaceRow(last.id)).toMatchObject({ deletedAt: null });
    });
    expect((await settingsOf(last)).deletion.onlyWorkspace).toBe(false);
  });

  test("two owners who delete the last two at once leave one", async () => {
    const first = await ownedWorkspace("First");
    const second = await ownedWorkspace("Second");
    await asOnlyWorkspaces([first.id, second.id], async () => {
      const answers = await Promise.all([deleteAs(first, "First"), deleteAs(second, "Second")]);
      expect(answers.map((one) => one.status).sort()).toEqual([200, 409]);
      const kept = await owner
        .select({ id: workspace.id })
        .from(workspace)
        .where(and(isNull(workspace.deletedAt), inArray(workspace.id, [first.id, second.id])));
      expect(kept).toHaveLength(1);
    });
  });

  test("a failed subscription cancellation leaves the workspace open and logs why", async () => {
    const errors: string[] = [];
    const space = await ownedWorkspace("Subscribed");
    const cloudApp: App = new OpenAPIHono();
    cloudApp.use("*", async (c, next) => {
      c.set("operatorId", space.ownerId);
      c.set("memberWorkspaceId", space.id);
      c.set("memberRole", "owner");
      await next();
    });
    registerWorkspaceDelete(cloudApp, {
      db,
      keepsLastWorkspace: false,
      live: noLive,
      rateLimit: createRateLimit(valkey, logger),
      logger: pino(
        { level: "error" },
        {
          write(line: string) {
            errors.push(JSON.parse(line).msg);
          },
        },
      ),
      async beforeDelete() {
        throw new Error("Billing unavailable");
      },
    });
    expect((await deleteAs(space, "Subscribed", cloudApp)).status).toBe(502);
    expect(await workspaceRow(space.id)).toMatchObject({ deletedAt: null });
    expect(errors).toContain(
      "the workspace was not deleted because subscription cancellation failed",
    );
  });

  test("the cloud has no such limit", async () => {
    const cloudApp = fromOwnAddress(
      createApp({
        auth,
        db,
        logger,
        valkey,
        cloud: { signup: "early" },
        trustedProxyHops: 1,
        limitScale: 100,
        checks: { postgres: ok, valkey: ok },
      }),
    );
    const last = await ownedWorkspace("Cloud Last");
    await asOnlyWorkspaces([last.id], async () => {
      expect((await deleteAs(last, "Cloud Last", cloudApp)).status).toBe(200);
    });
    expect((await workspaceRow(last.id))?.deletedAt).not.toBeNull();
  });
});

test("the settings count what a delete removes", async () => {
  await createWorkspace(db, "Neighbour", []);
  const space = await ownedWorkspace("Counted");

  const teammate = await addOperator({ owner, workspaceId: space.id, role: "member" });
  const gone = await addOperator({ owner, workspaceId: space.id, role: "member" });
  await owner
    .update(workspaceMember)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMember.operatorId, gone.id));
  const [guest] = await owner
    .insert(visitor)
    .values({ workspaceId: space.id, tokenHash: `counted-${teammate.id}` })
    .returning({ id: visitor.id });
  const visitorId = guest?.id ?? "";
  const talks = await owner
    .insert(conversation)
    .values([
      { workspaceId: space.id, visitorId },
      { workspaceId: space.id, visitorId },
    ])
    .returning({ id: conversation.id });
  const [said] = await owner
    .insert(message)
    .values({
      workspaceId: space.id,
      conversationId: talks[0]?.id ?? "",
      seq: 1n,
      kind: "image",
      clientId: "counted-1",
      authorVisitorId: visitorId,
    })
    .returning({ id: message.id });
  await owner.insert(attachment).values({
    workspaceId: space.id,
    messageId: said?.id ?? "",
    storageKey: "counted.webp",
    byteSize: 10,
    contentType: "image/webp",
    width: 1,
    height: 1,
  });
  expect((await settingsOf(space)).deletion).toEqual({
    conversations: 2,
    uploads: 1,
    // The owner and the teammate. A removed member is not on the team.
    members: 2,
    onlyWorkspace: false,
  });
});
