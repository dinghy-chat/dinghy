// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import { createApp } from "../../apps/server/src/app.ts";
import { createAuth } from "../../apps/server/src/auth.ts";
import {
  cloudDay,
  conversation,
  operator,
  session,
  siteHour,
  subscription,
  visitor,
  widgetSiteSeen,
  workspace,
} from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { createLiveVisitors } from "../../apps/server/src/live-visitors.ts";
import { appendMessage } from "../../apps/server/src/messages.ts";
import { createSetup } from "../../apps/server/src/setup.ts";
import { DAY_MS, HOUR_MS } from "../../apps/server/src/time.ts";
import { createWorkspace } from "../../apps/server/src/workspaces.ts";
import { createTestDatabase, type TestDatabase } from "../../apps/server/test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../../apps/server/test/env.ts";
import { addOperator, signIn } from "../../apps/server/test/operators.ts";
import { customers, sampleCloud, totals } from "./admin-data.ts";
import type { CloudSettings } from "./index.ts";
import { invoiceLine, listedSubscription, paidInvoice } from "./test/fake-account.ts";
import { LARGER_PRICES, startFakeStripe } from "./test/fake-stripe.ts";

let database: TestDatabase;
let db: Database;
let owner: Database;
let worker: Database;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  owner = database.connect("migrator").db;
  worker = database.connect("worker").db;
});
afterAll(() => database.drop());

const path = "/v1/operator/cloud-admin";
const logger = pino({ level: "silent" });
const ok = async () => {};
async function pass(id: string) {
  await owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, id));
  await owner.update(session).set({ twoFactorAt: new Date() }).where(eq(session.userId, id));
}
test("only the configured Cloud account after two-step sign-in can read the Dinghy Cloud report", async () => {
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const app = (cloud?: CloudSettings) =>
    createApp({ auth, db, logger, cloud, checks: { postgres: ok, valkey: ok } });
  const { id: workspaceId } = await createWorkspace(db, "East Pier", []);
  onTestFinished(async () => {
    await owner
      .update(workspace)
      .set({ deletedAt: new Date() })
      .where(eq(workspace.id, workspaceId));
  });
  await owner.insert(subscription).values({
    workspaceId,
    stripeCustomerId: "cus_one",
    plan: "plus",
    activatedAt: new Date(),
    firstPaidAt: new Date(),
    currentPeriodEnd: new Date(Date.now() + 28 * DAY_MS),
    status: "active",
  });
  await owner
    .update(workspace)
    .set({ signupSource: "pricing", reportedSource: "ai", sourceDetail: "Claude" })
    .where(eq(workspace.id, workspaceId));
  const admin = await addOperator({ owner });
  const other = await addOperator({ owner, workspaceId, role: "owner" });
  const workspaceAdmin = await addOperator({ owner, workspaceId, role: "admin" });
  const stripe = await startFakeStripe();
  onTestFinished(() => stripe.stop());
  // The customer pays $14.25 of the $19 list price.
  stripe.account.invoices.push(
    paidInvoice("sub_one", new Date(), invoiceLine(LARGER_PRICES.plus, 1900, { discount: 475 })),
  );
  stripe.account.subscriptions.push(listedSubscription("sub_one"));
  const cloud = app({
    signup: "early",
    adminId: admin.id,
    billing: { ...stripe.billing, planChanges: { prices: LARGER_PRICES, portalId: "bpc" } },
  });
  const cookie = await signIn(cloud, auth, admin.email);
  const get = (cookie: string, url = path) => cloud.request(url, { headers: { cookie } });
  expect((await cloud.request(path)).status).toBe(401);
  expect((await get(cookie)).status).toBe(404);
  const me = async (session: string) => (await get(session, "/v1/operator/me")).json();
  expect(await me(cookie)).toHaveProperty("excludeFromAnalytics", true);
  for (const account of [other, workspaceAdmin]) {
    const otherCookie = await signIn(cloud, auth, account.email);
    await pass(account.id);
    expect((await get(otherCookie)).status).toBe(404);
    const profile = await me(otherCookie);
    expect(profile).not.toHaveProperty("cloudAdmin");
    expect(profile).not.toHaveProperty("excludeFromAnalytics");
  }
  await owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, admin.id));
  expect((await get(cookie)).status).toBe(401);
  const waiting = await me(cookie);
  expect(waiting).toHaveProperty("excludeFromAnalytics", true);
  expect(waiting).not.toHaveProperty("cloudAdmin");
  await pass(admin.id);
  expect(await me(cookie)).toMatchObject({ cloudAdmin: true, excludeFromAnalytics: true });
  const page = await get(cookie);
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-store");
  const text = await page.text();
  expect(JSON.parse(text)).toMatchObject({
    teams: [
      {
        id: workspaceId,
        billing: { state: "active" },
        signupSource: "pricing",
        reportedSource: "ai",
        sourceDetail: "Claude",
        price: 14.25,
        issues: [],
      },
    ],
    now: { subscriptions: 1 },
    revenue: {
      changes: [{ customer: "cus_one", plan: "plus", plans: { plus: 14.25 } }],
      payments: [{ usd: 14.25 }],
    },
  });
  expect(text).not.toContain(other.email);
  // One person, by the ID that PostHog has.
  const people = `${path}/people`;
  expect(await (await get(cookie, `${people}/${other.id}`)).json()).toEqual({
    person: { name: other.email, email: other.email, workspaceIds: [workspaceId] },
  });
  expect(await (await get(cookie, `${people}/${randomUUID()}`)).json()).toEqual({ person: null });
  expect((await get(cookie, `${people}/other`)).status).toBe(404);
  const otherCookie = await signIn(cloud, auth, other.email);
  await pass(other.id);
  expect((await get(otherCookie, `${people}/${other.id}`)).status).toBe(404);
  await owner
    .update(subscription)
    .set({ cancelAtPeriodEnd: true })
    .where(eq(subscription.workspaceId, workspaceId));
  expect(await (await get(cookie)).json()).toMatchObject({
    teams: [{ billing: { state: "ending" }, issues: ["ending"] }],
    now: { endingUsd: 14.25 },
  });
  // Without Stripe, the rest of the report still answers, and no price stands in for the revenue.
  await stripe.stop();
  expect(await (await get(cookie)).json()).toMatchObject({
    teams: [{ id: workspaceId, price: null }],
    now: { subscriptions: 1 },
    revenue: null,
  });
  expect(
    (await cloud.request(path, { headers: { cookie, authorization: "Bearer bogus" } })).ok,
  ).toBe(false);
  // The same signed-in session has no dashboard on a self-hosted server, on Cloud
  // without a designated operator, or after the designation moves to another account.
  for (const server of [
    app(),
    app({ signup: "early" }),
    app({ signup: "early", adminId: other.id }),
  ]) {
    expect((await server.request(path, { headers: { cookie } })).status).toBe(404);
  }
  await owner.delete(session).where(eq(session.userId, admin.id));
  expect((await get(cookie)).status).toBe(401);
});

test("customer counts, billing grace, real replies and overdue follow-ups use only their own workspace", async () => {
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const { id } = await createWorkspace(db, "Monthly", ["https://site.example"]);
  const free = await createWorkspace(db, "Free", []);
  const pending = await createWorkspace(db, "Waiting", [], { active: false });
  await owner.insert(subscription).values({
    workspaceId: id,
    stripeCustomerId: "cus_monthly",
    plan: "business",
    activatedAt: ago(10),
    firstPaidAt: ago(10),
    status: "past_due",
    paymentFailedAt: ago(2),
  });
  const member = await addOperator({ owner, workspaceId: id });
  const chat = async (kind?: "test" | "blocked") => {
    const visitorId = randomUUID();
    await owner
      .insert(visitor)
      .values({ workspaceId: id, id: visitorId, tokenHash: randomUUID(), isTest: kind === "test" });
    const result = await withWorkspace(db, id, (tx) =>
      appendMessage(
        tx,
        id,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body: "Never show this message" },
      ),
    );
    if (kind === "blocked") {
      await owner
        .update(visitor)
        .set({ blockedAt: ago(2) })
        .where(eq(visitor.id, visitorId));
    }
    return result.message.conversationId;
  };
  const first = await chat();
  await withWorkspace(db, id, (tx) =>
    appendMessage(
      tx,
      id,
      { kind: "operator", operatorId: member.id, conversationId: first },
      { clientId: randomUUID(), body: "Private answer" },
    ),
  );
  const waiting = await chat();
  const snoozed = await chat();
  await chat("test");
  await chat("blocked");
  const welcome = await chat();
  await owner
    .update(conversation)
    .set({ waitingSince: ago(3), createdAt: ago(3) })
    .where(eq(conversation.workspaceId, id));
  await owner.update(conversation).set({ waitingSince: null }).where(eq(conversation.id, first));
  await owner
    .update(conversation)
    .set({ snoozedAt: ago(1) })
    .where(eq(conversation.id, snoozed));
  await owner.update(conversation).set({ welcome: true }).where(eq(conversation.id, welcome));
  const valkey = new Redis(VALKEY_URL);
  onTestFinished(() => valkey.disconnect());
  const setup = createSetup({
    db,
    logger,
    valkey,
    liveVisitors: createLiveVisitors(valkey, logger),
  });
  await setup.siteRefused(id, "https://wrong-site.example");
  const rows = await customers(db, undefined, new Date(), setup);
  expect(rows.map((t) => t.id)).not.toContain(free.id);
  expect(rows.find((t) => t.id === pending.id)).toMatchObject({ paying: false, price: 0 });
  expect(rows.find((t) => t.id === id)).toMatchObject({
    paying: true,
    waiting: 1,
    chats: 4,
    answered: 1,
    eligible: 4,
    fast: 0,
    late: true,
    refused: true,
  });
  expect(JSON.stringify(rows)).not.toContain("wrong-site.example");
  expect(JSON.stringify(rows)).not.toContain("Never show");
  expect(totals(rows, now)).toMatchObject({
    subscriptions: 1,
    atRiskUsd: 39,
    listUsd: 39,
    waiting: 1,
    replying: 1,
  });
  expect((await customers(db, undefined, now, "sample")).map((t) => t.id)).toEqual([id]);
  expect((await customers(db, id, now, setup)).some((t) => t.id === id)).toBe(false);
  await owner.update(conversation).set({ status: "closed" }).where(eq(conversation.id, waiting));
  await owner
    .update(workspace)
    .set({ widgetSeenAt: ago(8) })
    .where(eq(workspace.id, id));
  await owner.insert(widgetSiteSeen).values({
    workspaceId: id,
    origin: "https://site.example",
    firstSeenAt: ago(8),
    lastSeenAt: ago(3),
  });
  await owner.insert(siteHour).values(
    [3, 4, 5, 6, 7].map((n) => ({
      workspaceId: id,
      hour: ago(n),
      visits: 2,
      pageViews: 2,
      peak: 1,
      peakAt: ago(n),
      pages: {},
      referrers: {},
      titles: {},
    })),
  );
  expect((await customers(db, undefined, now, setup)).find((t) => t.id === id)).toMatchObject({
    waiting: 0,
    late: false,
    silent: true,
  });
  const notices: string[] = [];
  const sample = () =>
    sampleCloud(worker, db, undefined, async (_, n) => {
      notices.push(JSON.stringify(n));
    });
  await Promise.all([sample()(now), sample()(now)]);
  expect(notices).toHaveLength(1);
  expect(notices[0]).not.toContain("cus_monthly");
  const history = await db.select().from(cloudDay);
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ subscriptions: 1, lostWidgets: 1, listUsd: 39 });
  await owner
    .update(subscription)
    .set({ readOnlyAt: now, status: "canceled" })
    .where(eq(subscription.workspaceId, id));
  await sample()(new Date(now.getTime() + 24 * HOUR_MS));
  const days = await db.select().from(cloudDay).orderBy(cloudDay.day);
  expect(days.map((d) => d.listUsd)).toEqual([39, 0]);
});
