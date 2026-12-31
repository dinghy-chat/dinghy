// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { type App, createApp } from "../../apps/server/src/app.ts";
import { type Auth, createAuth } from "../../apps/server/src/auth.ts";
import {
  alertDelivery,
  lifecycleEmail,
  message,
  operator,
  subscription,
  visitor,
  workspace,
} from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { createSignals } from "../../apps/server/src/live.ts";
import type { Mailer } from "../../apps/server/src/mailer.ts";
import { appendMessage } from "../../apps/server/src/messages.ts";
import { createTestDatabase, type TestDatabase } from "../../apps/server/test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../../apps/server/test/env.ts";
import { signIn } from "../../apps/server/test/operators.ts";
import { PLANS, TRIAL_DAYS, TRIAL_STORAGE_GB } from "../plans.ts";
import { type BillingOptions, createBilling } from "./billing.ts";
import { GRACE_DAYS, READ_ONLY_DAYS, runLifecycle } from "./lifecycle.ts";
import { workspacePlan } from "./limits.ts";
import type { Notice } from "./telegram.ts";
import { type FakeStripe, LARGER_PRICES, startFakeStripe } from "./test/fake-stripe.ts";
import { cloudRequests, deliver, sessionIdOf } from "./test/requests.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const logger = pino({ level: "silent" });
const ok = async () => {};
const request = cloudRequests();

let database: TestDatabase;
let db: Database;
let workerDb: Database;
let owner: Database;
let valkey: Redis;
let stripe: FakeStripe;
let app: App;
let auth: Auth;
let clock: Date;
const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

const mails: { to: string; subject: string; text: string }[] = [];
const mailer: Mailer = {
  async send(to, subject, text) {
    mails.push({ to, subject, text });
  },
};
const notices: Notice[] = [];
const firstPayments: string[] = [];

const keys = (): BillingOptions => ({
  ...stripe.billing,
  planChanges: { prices: LARGER_PRICES, portalId: "bpc_plans" },
  now: () => clock,
});

/** One pass of the worker. The claim of an earlier pass ran out by then. */
async function work() {
  await owner.update(subscription).set({ claimedUntil: null });
  await runLifecycle({
    db: workerDb,
    billing: createBilling(keys(), workerDb, logger, createSignals(valkey, logger)),
    logger,
    mailer,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    notify: async (_topic, notice) => {
      notices.push(notice);
    },
    onFirstPayment: (workspaceId) => firstPayments.push(workspaceId),
  });
}

interface Account {
  email: string;
  cookie: string;
}
async function newAccount(): Promise<Account> {
  const email = `owner-${randomUUID()}@example.com`;
  return { email, cookie: await signIn(app, auth, email) };
}

async function newWorkspace({ cookie }: Account, name = `Shop ${randomUUID().slice(0, 8)}`) {
  const created = await request(app, "POST", "/v1/operator/workspaces", {
    cookie,
    body: {
      name: "Ada",
      workspaceName: name,
      discovery: { source: "blog" },
      reminderPlan: "cloud",
    },
  });
  expect(created.status).toBe(200);
  return { id: ((await created.json()) as { workspaceId: string }).workspaceId, name };
}

/** Opens Checkout, and answers the session's ID and whether it starts a trial. */
async function checkout(workspaceId: string, { cookie }: Account, plan = "cloud") {
  const response = await request(
    app,
    "POST",
    `/v1/operator/workspaces/${workspaceId}/checkout?plan=${plan}`,
    { cookie },
  );
  expect(response.status).toBe(200);
  const id = sessionIdOf(await response.json());
  const params = stripe.sessions.get(id)?.params;
  return { id, params, isTrial: params?.has("subscription_data[trial_period_days]") === true };
}

/** A workspace in its free trial, with the emails after the first one dropped. */
async function trialWorkspace(plan = "cloud") {
  const account = await newAccount();
  const { id, name } = await newWorkspace(account);
  const started = stripe.startTrial((await checkout(id, account, plan)).id, clock);
  expect((await deliver(app, stripe.completed(id, started.id))).status).toBe(200);
  await work();
  await owner
    .delete(lifecycleEmail)
    .where(and(eq(lifecycleEmail.workspaceId, id), isNull(lifecycleEmail.sentAt)));
  return { ...account, id, name, stripeSubscription: started };
}
type Trial = Awaited<ReturnType<typeof trialWorkspace>>;

/** Stripe's subscription changes, and its webhook arrives. */
async function stripeSays(trial: Trial, status: string) {
  trial.stripeSubscription.status = status;
  const event = stripe.event("customer.subscription.updated", {
    id: trial.stripeSubscription.id,
    object: "subscription",
    status,
    metadata: { workspace_id: trial.id },
  });
  expect((await deliver(app, event)).status).toBe(200);
}

/** A reply email that waits, as the trial sent its emails of the day. Answers until when. */
async function replyThatWaits({ id: workspaceId }: Trial) {
  const visitorId = randomUUID();
  const until = new Date(clock.getTime() + 23 * HOUR_MS);
  await owner.insert(visitor).values({ workspaceId, id: visitorId, tokenHash: randomUUID() });
  await withWorkspace(db, workspaceId, (tx) =>
    appendMessage(
      tx,
      workspaceId,
      { kind: "visitor", visitorId },
      { clientId: randomUUID(), body: "Hi" },
    ),
  );
  const [written] = await owner
    .select({ conversationId: message.conversationId, messageId: message.id })
    .from(message)
    .where(and(eq(message.workspaceId, workspaceId), eq(message.authorVisitorId, visitorId)));
  if (written === undefined) throw new Error("No message");
  await owner.insert(alertDelivery).values({
    ...written,
    workspaceId,
    visitorId,
    eventSeq: 1n,
    channel: "email",
    nextAttemptAt: until,
  });
  await owner
    .update(subscription)
    .set({ trialEmailsResetAt: until })
    .where(eq(subscription.workspaceId, workspaceId));
  return until;
}

const rowOf = async (workspaceId: string) => {
  const [row] = await owner
    .select()
    .from(subscription)
    .where(eq(subscription.workspaceId, workspaceId));
  if (row === undefined) throw new Error("No subscription");
  return row;
};
const billingOf = async ({ id, cookie }: Pick<Trial, "id" | "cookie">) =>
  (await (
    await request(app, "GET", `/v1/operator/workspaces/${id}/billing`, { cookie })
  ).json()) as { state: string; date: string | null };
const meOf = async ({ cookie }: Account) =>
  (await (await request(app, "GET", "/v1/operator/me", { cookie })).json()) as {
    canTry?: true;
    workspaces: { workspaceId: string; active: boolean; readOnly: boolean; trial?: unknown }[];
  };
const mailsTo = (email: string) => mails.filter((mail) => mail.to === email);

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  workerDb = database.connect("worker", 5).db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  stripe = await startFakeStripe();
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({
    auth,
    db,
    logger,
    valkey,
    trustedProxyHops: 1,
    limitScale: 100,
    checks: { postgres: ok, valkey: ok },
    cloud: { billing: keys() },
  });
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await stripe.stop();
  await database.drop();
});

beforeEach(async () => {
  // One run sends 20 emails, so those that earlier tests left would come first.
  await owner.delete(lifecycleEmail).where(isNull(lifecycleEmail.sentAt));
  clock = new Date("2027-03-01T12:00:00Z");
  mails.length = 0;
  notices.length = 0;
  firstPayments.length = 0;
});

test("Checkout asks for no card on every plan, and cancels a trial that ends without one", async () => {
  for (const [plan, price] of [
    ["cloud", stripe.billing.priceId],
    ...Object.entries(LARGER_PRICES),
  ] as const) {
    const account = await newAccount();
    const { params } = await checkout((await newWorkspace(account)).id, account, plan);
    expect(params?.get("line_items[0][price]")).toBe(price);
    expect(params?.get("payment_method_collection")).toBe("if_required");
    expect(params?.get("subscription_data[trial_period_days]")).toBe(String(TRIAL_DAYS));
    expect(
      params?.get("subscription_data[trial_settings][end_behavior][missing_payment_method]"),
    ).toBe("cancel");
  }
});

test("a trial turns the workspace on, and its $0 invoice is not a payment", async () => {
  const trial = await trialWorkspace("business");
  const end = new Date(clock.getTime() + TRIAL_DAYS * DAY_MS);
  expect(await rowOf(trial.id)).toMatchObject({
    status: "trialing",
    activatedAt: clock,
    trialEndsAt: end,
    firstPaidAt: null,
  });
  expect(await billingOf(trial)).toMatchObject({ state: "trial", date: end.toISOString() });
  const me = await meOf(trial);
  expect(me.canTry).toBeUndefined();
  expect(me.workspaces).toMatchObject([
    { active: true, trial: { endsAt: end.toISOString(), emailsWaitUntil: null } },
  ]);
  expect(mailsTo(trial.email)).toHaveLength(1);
  expect(mails[0]?.text).toContain(`Your ${TRIAL_DAYS}-day free trial has started`);
  expect(mails[0]?.text).toContain("The trial runs until March 15, 2027.");
  expect(notices).toEqual([
    {
      title: "⏳ Trial started",
      fields: [
        ["Workspace", { name: trial.name, id: trial.id }],
        ["Owner", trial.email],
        ["Trial ends", "2027-03-15"],
      ],
    },
  ]);
  const plan = () => withWorkspace(db, trial.id, (tx) => workspacePlan(tx, trial.id));
  expect(await plan()).toEqual({ ...PLANS.business, storageGB: TRIAL_STORAGE_GB });
  await owner
    .update(subscription)
    .set({ firstPaidAt: clock })
    .where(eq(subscription.workspaceId, trial.id));
  expect(await plan()).toEqual(PLANS.business);
});

test("the worker finds the first payment after the trial, with no webhook at all", async () => {
  const trial = await trialWorkspace();
  mails.length = 0;
  notices.length = 0;
  const waitsUntil = await replyThatWaits(trial);
  later(TRIAL_DAYS * DAY_MS);
  // Stripe makes the subscription active at once, and charges about an hour later.
  trial.stripeSubscription.status = "active";
  await work();
  expect(await rowOf(trial.id)).toMatchObject({ status: "active", firstPaidAt: null });
  expect(mails).toEqual([]);

  later(HOUR_MS);
  stripe.settleTrial(trial.stripeSubscription.id);
  await work();
  expect((await rowOf(trial.id)).firstPaidAt).toEqual(clock);
  expect((await billingOf(trial)).state).toBe("active");
  expect((await meOf(trial)).workspaces[0]?.trial).toBeUndefined();
  expect(mailsTo(trial.email).map((mail) => mail.subject)).toEqual([
    `Thanks for subscribing to ${trial.name}`,
  ]);
  await expect.poll(() => notices.map((notice) => notice.title)).toEqual(["🎉 New customer"]);
  expect(firstPayments).toEqual([trial.id]);
  // The reply past the day's number no longer waits for the next day.
  const [reply] = await owner
    .select({ at: alertDelivery.nextAttemptAt })
    .from(alertDelivery)
    .where(eq(alertDelivery.workspaceId, trial.id));
  expect(reply?.at.getTime()).toBeLessThan(waitsUntil.getTime());

  // It is found once.
  later(HOUR_MS);
  await work();
  expect(mails).toHaveLength(1);
});

test("owners with no card get 1 reminder, 3 days before the trial ends", async () => {
  const account = await newAccount();
  const { id, name } = await newWorkspace(account);
  const started = stripe.startTrial((await checkout(id, account)).id, clock);
  expect((await deliver(app, stripe.completed(id, started.id))).status).toBe(200);
  const reminders = () =>
    mailsTo(account.email).filter((mail) => mail.subject.startsWith("Your free trial"));
  later((TRIAL_DAYS - 3) * DAY_MS - HOUR_MS);
  await work();
  expect(reminders()).toEqual([]);
  later(HOUR_MS);
  await work();
  expect(reminders().map((mail) => mail.subject)).toEqual([
    `Your free trial of ${name} ends on March 15, 2027`,
  ]);
  expect(reminders()[0]?.text).toContain("add a payment method");
  expect(reminders()[0]?.text).toContain("If you don't, we charge nothing.");

  // Later news about the trial sends no second one.
  await stripeSays({ ...account, id, name, stripeSubscription: started }, "trialing");
  later(DAY_MS);
  await work();
  expect(reminders()).toHaveLength(1);
});

test("an owner who added a card gets no reminder of the trial's end", async () => {
  const trial = await trialWorkspace();
  await stripeSays(trial, "trialing");
  mails.length = 0;
  later((TRIAL_DAYS - 3) * DAY_MS);
  stripe.paymentMethods.subscription = { id: "pm_trial" };
  try {
    await work();
  } finally {
    stripe.paymentMethods.subscription = null;
  }
  expect(mails).toEqual([]);
});

test("a canceled trial gets the reminder of a canceled plan, and only that one", async () => {
  const trial = await trialWorkspace();
  await stripeSays(trial, "trialing");
  trial.stripeSubscription.cancel_at_period_end = true;
  await stripeSays(trial, "trialing");
  await work();
  mails.length = 0;
  later((TRIAL_DAYS - 3) * DAY_MS);
  await work();
  expect(mailsTo(trial.email).map((mail) => mail.subject)).toEqual([
    `${trial.name} ends on March 15, 2027`,
  ]);
});

test("a trial that ends without a card closes the workspace, and says the trial ended", async () => {
  const trial = await trialWorkspace();
  mails.length = 0;
  notices.length = 0;
  later(TRIAL_DAYS * DAY_MS);
  await stripeSays(trial, "canceled");
  await work();
  expect((await billingOf(trial)).state).toBe("read_only");
  expect(mailsTo(trial.email)).toHaveLength(1);
  expect(mails[0]?.text).toContain(`The free trial of ${trial.name} has ended`);
  expect(mails[0]?.text).not.toContain("ubscribe again");
  await expect
    .poll(() => notices.map((notice) => notice.title))
    .toEqual(["🔒 Trial ended without a payment"]);

  // Paying later has no second trial, and it is a first payment.
  const again = await checkout(trial.id, trial);
  expect(again.isTrial).toBe(false);
  mails.length = 0;
  const paid = stripe.pay(again.id);
  expect((await deliver(app, stripe.completed(trial.id, paid.id))).status).toBe(200);
  await work();
  expect(await rowOf(trial.id)).toMatchObject({ firstPaidAt: clock, readOnlyAt: null });
  expect(mails.map((mail) => mail.subject)).toEqual([`Thanks for subscribing to ${trial.name}`]);
});

test("a first charge that fails keeps the trial's limits until a retry clears", async () => {
  const trial = await trialWorkspace();
  mails.length = 0;
  later(TRIAL_DAYS * DAY_MS + HOUR_MS);
  await stripeSays(trial, "past_due");
  expect((await billingOf(trial)).state).toBe("payment_failed");
  expect((await meOf(trial)).workspaces[0]?.trial).toBeDefined();
  await work();
  later(DAY_MS);
  stripe.settleTrial(trial.stripeSubscription.id);
  await stripeSays(trial, "active");
  await work();
  expect((await rowOf(trial.id)).firstPaidAt).toEqual(clock);
  expect(mails.map((mail) => mail.subject)).toEqual([
    `The payment for ${trial.name} didn't go through`,
    `Thanks for subscribing to ${trial.name}`,
  ]);
});

test("the worker finds a retry that cleared, with no webhook, and writes nothing until then", async () => {
  const trial = await trialWorkspace();
  later(TRIAL_DAYS * DAY_MS + HOUR_MS);
  await stripeSays(trial, "past_due");
  later(DAY_MS);
  const { revision } = await rowOf(trial.id);
  await work();
  expect((await rowOf(trial.id)).revision).toBe(revision);
  trial.stripeSubscription.status = "active";
  stripe.settleTrial(trial.stripeSubscription.id);
  await work();
  expect(await rowOf(trial.id)).toMatchObject({
    status: "active",
    firstPaidAt: clock,
    paymentFailedAt: null,
  });
});

test("an invoice that a coupon settled for $0 keeps the trial's limits", async () => {
  const trial = await trialWorkspace();
  mails.length = 0;
  later(TRIAL_DAYS * DAY_MS + HOUR_MS);
  stripe.settleTrial(trial.stripeSubscription.id, 0);
  await stripeSays(trial, "active");
  await work();
  expect((await rowOf(trial.id)).firstPaidAt).toBeNull();
  expect((await billingOf(trial)).state).toBe("active");
  expect(mails).toEqual([]);

  // The next month has no coupon.
  later(30 * DAY_MS);
  stripe.settleTrial(trial.stripeSubscription.id);
  await work();
  expect((await rowOf(trial.id)).firstPaidAt).toEqual(clock);
});

test("subscribing again with a coupon that takes the whole price is no first payment", async () => {
  const trial = await trialWorkspace();
  later(TRIAL_DAYS * DAY_MS);
  await stripeSays(trial, "canceled");
  await work();
  const again = await checkout(trial.id, trial);
  // The worker counts this payment, so the return page does not.
  expect(again.params?.get("success_url")).toContain("&first=1");
  stripe.discounts.next = [{ promotion_code: null, source: { coupon: { id: "free" } } }];
  const paid = stripe.pay(again.id);
  expect((await deliver(app, stripe.completed(trial.id, paid.id))).status).toBe(200);
  expect(await rowOf(trial.id)).toMatchObject({ status: "active", firstPaidAt: null });
});

test("a trial whose events never came still counts when a coupon pays for the next plan", async () => {
  const account = await newAccount();
  const { id } = await newWorkspace(account);
  stripe.startTrial((await checkout(id, account)).id, clock).status = "canceled";
  const again = await checkout(id, account);
  expect(again.isTrial).toBe(false);
  stripe.discounts.next = [{ promotion_code: null, source: { coupon: { id: "free" } } }];
  expect((await deliver(app, stripe.completed(id, stripe.pay(again.id).id))).status).toBe(200);
  expect(await rowOf(id)).toMatchObject({ status: "active", firstPaidAt: null });
  expect((await meOf(account)).workspaces[0]?.trial).toBeDefined();
  // The return page counts this one, as no trial ran here.
  expect(again.params?.get("success_url")).not.toContain("&first=1");
  await work();
  expect(mailsTo(account.email)[0]?.text).toContain("Thanks for subscribing.");
  expect(notices.map((notice) => notice.title)).not.toContain("⏳ Trial started");
});

test("the storage warning names the trial's limit, not the plan's", async () => {
  const trial = await trialWorkspace("business");
  mails.length = 0;
  const visitorId = randomUUID();
  await owner
    .insert(visitor)
    .values({ workspaceId: trial.id, id: visitorId, tokenHash: randomUUID() });
  await withWorkspace(db, trial.id, (tx) =>
    appendMessage(
      tx,
      trial.id,
      { kind: "visitor", visitorId },
      {
        clientId: randomUUID(),
        attachment: {
          type: "image",
          attachmentId: randomUUID(),
          storageKey: `${trial.id}/${randomUUID()}`,
          byteSize: 950_000_000,
          contentType: "image/png",
          width: 1,
          height: 1,
        },
      },
    ),
  );
  await owner
    .update(subscription)
    .set({ nextUsageCheck: clock })
    .where(eq(subscription.workspaceId, trial.id));
  await work();
  expect(mailsTo(trial.email)[0]?.text).toContain("has used 0.95 GB of its 1 GB");
});

test("a first charge that never clears closes the workspace after the grace", async () => {
  const trial = await trialWorkspace();
  later(TRIAL_DAYS * DAY_MS);
  await stripeSays(trial, "past_due");
  later(GRACE_DAYS * DAY_MS);
  await work();
  expect(await billingOf(trial)).toMatchObject({
    state: "read_only",
    date: new Date(clock.getTime() + READ_ONLY_DAYS * DAY_MS).toISOString(),
  });
});

test("a canceled trial shows its end, and undoing it promises no renewal", async () => {
  const trial = await trialWorkspace();
  mails.length = 0;
  trial.stripeSubscription.cancel_at_period_end = true;
  await stripeSays(trial, "trialing");
  expect((await billingOf(trial)).state).toBe("ending");
  await work();
  trial.stripeSubscription.cancel_at_period_end = false;
  await stripeSays(trial, "trialing");
  expect((await billingOf(trial)).state).toBe("trial");
  await work();
  expect(mails.map((mail) => mail.subject)).toEqual([
    `${trial.name} stays on until March 15, 2027`,
  ]);
});

test("an account gets 1 trial, whichever workspace it starts in", async () => {
  const account = await newAccount();
  expect((await meOf(account)).canTry).toBe(true);
  const first = await newWorkspace(account);
  const second = await newWorkspace(account);
  const left = await checkout(first.id, account);
  expect(left.isTrial).toBe(true);

  // The claim moves with the owner, and the first Checkout can no longer start a trial.
  const used = await checkout(second.id, account);
  expect(used.isTrial).toBe(true);
  expect(stripe.sessions.get(left.id)?.expired).toBe(true);

  const started = stripe.startTrial(used.id, clock);
  // The other workspace asks before the webhook came. Stripe already has the trial.
  expect((await checkout(first.id, account)).isTrial).toBe(false);
  expect((await deliver(app, stripe.completed(second.id, started.id))).status).toBe(200);
  expect((await meOf(account)).canTry).toBeUndefined();
  const third = await newWorkspace(account);
  expect((await checkout(third.id, account)).isTrial).toBe(false);
});

test("a Checkout under way when another workspace takes the trial closes itself", async () => {
  const account = await newAccount();
  const first = await newWorkspace(account);
  const second = await newWorkspace(account);
  // The customer exists already, so the other workspace can look for this one's Checkouts.
  stripe.expire((await checkout(first.id, account)).id);
  let used: Awaited<ReturnType<typeof checkout>> | undefined;
  stripe.hooks.beforeCheckoutCreate = async () => {
    used = await checkout(second.id, account);
  };
  const late = await request(app, "POST", `/v1/operator/workspaces/${first.id}/checkout`, account);
  expect(late.status).toBe(503);
  expect(used?.isTrial).toBe(true);
  const open = [...stripe.sessions.values()].filter(
    (session) =>
      !session.expired &&
      [first.id, second.id].includes(session.params.get("client_reference_id") ?? ""),
  );
  expect(open.map((session) => session.id)).toEqual([used?.id]);
});

test("a Checkout under way starts no trial after the trial left, started and was asked for again", async () => {
  const account = await newAccount();
  const first = await newWorkspace(account);
  const second = await newWorkspace(account);
  stripe.expire((await checkout(first.id, account)).id);
  const path = `/v1/operator/workspaces/${first.id}/checkout`;
  stripe.hooks.beforeCheckoutCreate = async () => {
    stripe.startTrial((await checkout(second.id, account)).id, clock);
    // Its webhook is late. Asking again brings the claim back here, and closes it. Stripe refuses
    // that create, as the first one still runs under the same key.
    stripe.failures.checkout = 1;
    stripe.failures.checkoutStatus = 409;
    const again = await request(app, "POST", path, account);
    stripe.failures.checkoutStatus = 500;
    expect(again.status).toBeGreaterThanOrEqual(500);
  };
  const late = await request(app, "POST", path, account);
  expect(late.status).toBe(503);
  const open = [...stripe.sessions.values()].filter(
    (session) => !session.expired && session.params.get("client_reference_id") === first.id,
  );
  expect(open).toEqual([]);
});

test("a trial of a deleted workspace counts, also when its events never came", async () => {
  const account = await newAccount();
  const { id } = await newWorkspace(account);
  stripe.startTrial((await checkout(id, account)).id, clock);
  await owner
    .update(workspace)
    .set({ deletedAt: new Date(0) })
    .where(eq(workspace.id, id));
  await work();
  await owner.delete(subscription).where(eq(subscription.workspaceId, id));
  expect((await meOf(account)).canTry).toBeUndefined();
  expect((await checkout((await newWorkspace(account)).id, account)).isTrial).toBe(false);
});

test("a first payment counts when Stripe ends the subscription before Dinghy looks", async () => {
  const trial = await trialWorkspace();
  later(TRIAL_DAYS * DAY_MS + HOUR_MS);
  stripe.settleTrial(trial.stripeSubscription.id);
  await stripeSays(trial, "canceled");
  expect(await rowOf(trial.id)).toMatchObject({ status: "canceled", firstPaidAt: clock });
  mails.length = 0;
  await work();
  expect(firstPayments).toEqual([trial.id]);
  expect(mails.map((mail) => mail.subject)).not.toContain(
    `Thanks for subscribing to ${trial.name}`,
  );
});

test("a payment whose events never come opens the workspace when the owner tries again", async () => {
  const trial = await trialWorkspace();
  later(TRIAL_DAYS * DAY_MS);
  await stripeSays(trial, "canceled");
  await work();
  stripe.pay((await checkout(trial.id, trial)).id);
  expect((await billingOf(trial)).state).toBe("read_only");
  const again = await request(app, "POST", `/v1/operator/workspaces/${trial.id}/checkout`, trial);
  expect(again.status).toBe(409);
  expect((await billingOf(trial)).state).toBe("active");
  expect(await rowOf(trial.id)).toMatchObject({ firstPaidAt: clock, readOnlyAt: null });
});

test("a move of the trial that stopped halfway is finished before the next Checkout", async () => {
  const account = await newAccount();
  const first = await newWorkspace(account);
  const second = await newWorkspace(account);
  const left = await checkout(first.id, account);
  stripe.failures.expire = 1;
  const move = () => request(app, "POST", `/v1/operator/workspaces/${second.id}/checkout`, account);
  expect((await move()).status).toBe(500);
  expect(stripe.sessions.get(left.id)?.expired).toBeUndefined();
  expect((await checkout(second.id, account)).isTrial).toBe(true);
  expect(stripe.sessions.get(left.id)?.expired).toBe(true);
});

test("a trial that Stripe canceled before its first webhook still counts as used", async () => {
  for (const webhookFirst of [true, false]) {
    const account = await newAccount();
    const first = await newWorkspace(account);
    const started = stripe.startTrial((await checkout(first.id, account)).id, clock);
    started.status = "canceled";
    if (webhookFirst) {
      expect((await deliver(app, stripe.completed(first.id, started.id))).status).toBe(200);
      expect((await meOf(account)).canTry).toBeUndefined();
    }
    const second = await newWorkspace(account);
    expect((await checkout(second.id, account)).isTrial).toBe(false);
    expect((await checkout(first.id, account)).isTrial).toBe(false);
  }
});

test("an open Checkout that asks for a payment gives way to one with the trial", async () => {
  const account = await newAccount();
  const { id } = await newWorkspace(account);
  const closed = (trialClosedAt: Date | null) =>
    owner.update(operator).set({ trialClosedAt }).where(eq(operator.email, account.email));
  await closed(new Date(0));
  const old = await checkout(id, account);
  expect(old.isTrial).toBe(false);
  // As for a Checkout from before the trial existed.
  await closed(null);
  const fresh = await checkout(id, account);
  expect(fresh.isTrial).toBe(true);
  expect(stripe.sessions.get(old.id)?.expired).toBe(true);
  expect((await checkout(id, account)).id).toBe(fresh.id);
});

test("deleting the trial's workspace gives no second trial", async () => {
  const trial = await trialWorkspace();
  const [row] = await owner
    .select({ startedAt: operator.trialClosedAt })
    .from(operator)
    .where(eq(operator.email, trial.email));
  expect(row?.startedAt).toEqual(clock);
  await owner.delete(subscription).where(eq(subscription.workspaceId, trial.id));
  const next = await newWorkspace(trial);
  expect((await checkout(next.id, trial)).isTrial).toBe(false);
});

test("a payment without a trial is a first payment at once, and closes the trial", async () => {
  const account = await newAccount();
  const { id, name } = await newWorkspace(account);
  const closed = (trialClosedAt: Date | null) =>
    owner.update(operator).set({ trialClosedAt }).where(eq(operator.email, account.email));
  await closed(new Date(0));
  const session = await checkout(id, account);
  // Only the payment closes it from here.
  await closed(null);
  expect(session.isTrial).toBe(false);
  expect(session.params?.has("payment_method_collection")).toBe(false);
  expect((await deliver(app, stripe.completed(id, stripe.pay(session.id).id))).status).toBe(200);
  expect(await rowOf(id)).toMatchObject({ firstPaidAt: clock, trialEndsAt: null });
  expect((await meOf(account)).canTry).toBeUndefined();
  expect((await checkout((await newWorkspace(account)).id, account)).isTrial).toBe(false);
  await work();
  expect(mailsTo(account.email).map((mail) => mail.subject)).toEqual([`${name} is ready`]);
  expect(mails[0]?.text).toContain("Thanks for subscribing.");
  expect(firstPayments).toEqual([]);
});

test("the reminder of an abandoned Checkout offers the trial to an account that can still try", async () => {
  const account = await newAccount();
  const { id } = await newWorkspace(account);
  stripe.expire((await checkout(id, account)).id);
  const [queued] = await owner
    .select({ dueAt: lifecycleEmail.dueAt })
    .from(lifecycleEmail)
    .where(and(eq(lifecycleEmail.workspaceId, id), eq(lifecycleEmail.kind, "checkout")));
  clock = queued?.dueAt ?? clock;
  await work();
  const reminders = mailsTo(account.email).filter((mail) => mail.text.includes("free trial"));
  expect(reminders).toHaveLength(1);
  expect(reminders[0]?.text).toContain(`The trial is free for ${TRIAL_DAYS} days`);
});
