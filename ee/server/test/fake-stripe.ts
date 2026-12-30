// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { createHmac } from "node:crypto";
import http from "node:http";
import type { listedSubscription, paidInvoice, refundOf } from "./fake-account.ts";

export const STRIPE_SECRET_KEY = "sk_test_fake_key_for_tests";
export const STRIPE_WEBHOOK_SECRET = "whsec_fake_secret_for_tests";
export const STRIPE_PRICE_ID = "price_fake_monthly";
export const LARGER_PRICES = { plus: "price_fake_plus", business: "price_fake_business" };
const PRICE = {
  unit_amount: 900,
  currency: "usd",
  recurring: { interval: "month", interval_count: 1 },
};

export function priceFor(id: string) {
  return {
    ...PRICE,
    id,
    unit_amount: id === LARGER_PRICES.plus ? 1900 : id === LARGER_PRICES.business ? 3900 : 900,
  };
}

interface FakeSession {
  id: string;
  url: string;
  params: URLSearchParams;
  /** Set once the session is paid, when it is no longer open. */
  paid?: boolean;
  /** Set once the session expires without a payment. */
  expired?: boolean;
}

/** An invoice's discount, with its promotion code and coupon expanded. */
interface FakeDiscount {
  promotion_code: { code: string } | null;
  source: { coupon: { id: string; name?: string } & Record<string, unknown> };
}

interface FakeSubscription {
  id: string;
  customer: string;
  status: string;
  current_period_end: number;
  trial_end?: number;
  schedule?: string;
  items: { data: [{ price: ReturnType<typeof priceFor> }] };
  cancellation_details?: { feedback: string; comment: string };
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  metadata: Record<string, string>;
}

/** Signs a payload the way Stripe does, for the Stripe-Signature header. */
export function signStripePayload(
  payload: string,
  secret = STRIPE_WEBHOOK_SECRET,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/**
 * The few Stripe API calls that billing makes, with idempotency keys, plus a page that stands in
 * for Checkout. It is a fake of Stripe, never of Postgres or Valkey.
 */
export async function startFakeStripe() {
  let next = 0;
  const customers: string[] = [];
  const sessions = new Map<string, FakeSession>();
  const schedules = new Map<string, unknown>();
  const subscriptions = new Map<string, FakeSubscription>();
  const replies = new Map<string, { params: string; reply: [number, unknown] }>();
  const counts = { subscriptionFetches: 0, cancels: 0 };
  /** The subscriptions' own payment method, which tests set. Null leaves the customer's default. */
  const paymentMethods: { subscription: unknown } = { subscription: null };
  /** Invoices, newest last, which a payment adds, with the discounts tests set on the next one. */
  const invoices: {
    id: string;
    customer: string;
    subscription: string;
    created: number;
    status: string;
    amount_paid: number;
    discounts: FakeDiscount[];
  }[] = [];
  /** What the lists of the whole account answer, oldest first. Tests add to them. */
  const account: {
    invoices: ReturnType<typeof paidInvoice>[];
    subscriptions: ReturnType<typeof listedSubscription>[];
    refunds: ReturnType<typeof refundOf>[];
  } = { invoices: [], subscriptions: [], refunds: [] };
  /** A page of a list, newest first, after the row that `starting_after` names. */
  const pageOf = (rows: { id: string }[], params: URLSearchParams) => {
    const newest = [...rows].reverse();
    const from = newest.findIndex(({ id }) => id === params.get("starting_after")) + 1;
    const to = from + Number(params.get("limit") ?? 10);
    return { data: newest.slice(from, to), has_more: to < newest.length };
  };
  const discounts: { next: FakeDiscount[] } = { next: [] };
  /** Billing portal sessions, by ID, with the customer and return URL they were made for. */
  const portals = new Map<string, URLSearchParams>();
  /** How many coming Checkout creates fail, with which status, as Stripe does at times. */
  /** `checkoutMade` creates fail after Stripe made the session, as when its answer is lost. */
  const failures = {
    checkout: 0,
    checkoutStatus: 500,
    checkoutMade: 0,
    cancel: 0,
    expire: 0,
    planUpdate: 0,
  };
  /** The session list hooks land a payment just before or after one read. */
  const hooks: {
    beforeSessionList: (() => void) | null;
    afterSessionList: (() => void) | null;
    /** Runs once, before the next Checkout create is handled, and holds it until it settles. */
    beforeCheckoutCreate: (() => Promise<void>) | null;
    /** Runs once, before the next customer create is handled, and holds it until it settles. */
    beforeCustomerCreate: (() => Promise<void>) | null;
    /** Runs after each cancel and before its answer, as Stripe sends its webhook meanwhile. */
    afterCancel: ((subscription: FakeSubscription) => Promise<void>) | null;
  } = {
    beforeSessionList: null,
    afterSessionList: null,
    beforeCheckoutCreate: null,
    beforeCustomerCreate: null,
    afterCancel: null,
  };
  /** Customers deleted in the dashboard, which Stripe still answers for, as deleted. */
  const deletedCustomers = new Set<string>();
  let origin = "";

  const handle = (method: string, path: string, params: URLSearchParams): [number, unknown] => {
    const customerPath = /^\/v1\/customers\/([A-Za-z0-9_]+)$/.exec(path);
    if (method === "GET" && customerPath !== null) {
      const id = customerPath[1] ?? "";
      if (!customers.includes(id)) return [404, { error: { type: "invalid_request_error" } }];
      return [200, { id, ...(deletedCustomers.has(id) && { deleted: true }) }];
    }
    if (method === "POST" && path === "/v1/customers") {
      const id = `cus_${++next}`;
      customers.push(id);
      return [200, { id }];
    }
    if (method === "POST" && path === "/v1/checkout/sessions") {
      if (failures.checkout > 0) {
        failures.checkout--;
        return [failures.checkoutStatus, { error: { type: "api_error" } }];
      }
      const id = `cs_${++next}`;
      const session = { id, url: `${origin}/pay/${id}`, params };
      sessions.set(id, session);
      if (failures.checkoutMade > 0) {
        failures.checkoutMade--;
        return [500, { error: { type: "api_error" } }];
      }
      return [200, { id, url: session.url }];
    }
    // Assume the worst for a deleted customer: Stripe refuses lists filtered by it.
    if (method === "GET" && deletedCustomers.has(params.get("customer") ?? "")) {
      return [404, { error: { type: "invalid_request_error" } }];
    }
    if (method === "GET" && !params.has("customer") && !params.has("subscription")) {
      if (path === "/v1/subscriptions") return [200, pageOf(account.subscriptions, params)];
      if (path === "/v1/refunds") return [200, pageOf(account.refunds, params)];
      if (path === "/v1/invoices") {
        const since = Number(params.get("created[gte]") ?? 0);
        return [
          200,
          pageOf(
            account.invoices.filter(({ created }) => created >= since),
            params,
          ),
        ];
      }
    }
    if (method === "GET" && path === "/v1/subscriptions") {
      const customer = params.get("customer");
      const data = [...subscriptions.values()].filter(
        (one) =>
          one.customer === customer &&
          (one.status !== "canceled" || params.get("status") === "all"),
      );
      return [200, { data }];
    }
    if (method === "GET" && path === "/v1/checkout/sessions") {
      const customer = params.get("customer");
      const before = hooks.beforeSessionList;
      hooks.beforeSessionList = null;
      before?.();
      // Newest first, as Stripe lists them.
      const data = [...sessions.values()]
        .reverse()
        .filter((one) => one.params.get("customer") === customer)
        .map((one) => ({
          id: one.id,
          url: one.url,
          metadata: Object.fromEntries(
            [...one.params]
              .filter(([key]) => key.startsWith("metadata["))
              .map(([key, value]) => [key.slice(9, -1), value]),
          ),
          status: one.paid ? "complete" : one.expired ? "expired" : "open",
        }))
        .filter((one) => !params.has("status") || one.status === params.get("status"))
        .slice(0, Number(params.get("limit") ?? 10));
      const after = hooks.afterSessionList;
      hooks.afterSessionList = null;
      after?.();
      return [200, { data }];
    }
    if (method === "GET" && path.startsWith("/v1/prices/")) {
      return [200, priceFor(path.slice("/v1/prices/".length))];
    }
    if (method === "GET" && path.startsWith("/v1/subscription_schedules/")) {
      return [200, schedules.get(path.slice("/v1/subscription_schedules/".length))];
    }
    if (method === "GET" && path === "/v1/invoices") {
      const data = invoices
        .filter((one) =>
          params.has("subscription")
            ? one.subscription === params.get("subscription")
            : one.customer === params.get("customer"),
        )
        .filter((one) => !params.has("status") || one.status === params.get("status"))
        .filter((one) => one.created >= Number(params.get("created[gte]") ?? 0))
        .reverse()
        .slice(0, Number(params.get("limit") ?? 10))
        .map((one) => ({
          ...one,
          total: one.amount_paid,
          currency: "usd",
          hosted_invoice_url: `${origin}/invoice/${one.id}`,
        }));
      return [200, { data }];
    }
    if (method === "POST" && path === "/v1/billing_portal/sessions") {
      if (!customers.includes(params.get("customer") ?? "")) {
        return [400, { error: { type: "invalid_request_error" } }];
      }
      if (params.get("flow_data[type]") === "subscription_update" && failures.planUpdate > 0) {
        failures.planUpdate--;
        return [400, { error: { type: "invalid_request_error" } }];
      }
      const id = `bps_${++next}`;
      portals.set(id, params);
      return [200, { id, url: `${origin}/portal/${id}` }];
    }
    const expiring = /^\/v1\/checkout\/sessions\/([A-Za-z0-9_]+)\/expire$/.exec(path);
    if (method === "POST" && expiring !== null) {
      if (failures.expire > 0) {
        failures.expire--;
        return [500, { error: { type: "api_error" } }];
      }
      const session = sessions.get(expiring[1] ?? "");
      // Stripe expires only an open session.
      if (session === undefined || session.paid || session.expired) {
        return [400, { error: { type: "invalid_request_error" } }];
      }
      session.expired = true;
      return [200, { id: session.id, status: "expired" }];
    }
    const found = /^\/v1\/subscriptions\/([A-Za-z0-9_]+)$/.exec(path);
    if (method === "DELETE" && found !== null) {
      if (failures.cancel > 0) {
        failures.cancel--;
        return [500, { error: { type: "api_error" } }];
      }
      const subscription = subscriptions.get(found[1] ?? "");
      if (subscription === undefined || subscription.status === "canceled") {
        return [404, { error: { type: "invalid_request_error" } }];
      }
      counts.cancels++;
      subscription.status = "canceled";
      return [200, subscription];
    }
    if (method === "GET" && found !== null) {
      counts.subscriptionFetches++;
      const subscription = subscriptions.get(found[1] ?? "");
      if (subscription === undefined) return [404, { error: { type: "invalid_request_error" } }];
      // As Stripe answers with the expansions billing asks for: the card is the customer's default,
      // and a trial starts with none.
      const card = { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 };
      const expand = params.getAll("expand[]");
      return [
        200,
        {
          ...subscription,
          ...(expand.includes("default_payment_method") && {
            default_payment_method: paymentMethods.subscription,
          }),
          ...(expand.includes("customer.invoice_settings.default_payment_method") && {
            customer: {
              id: subscription.customer,
              invoice_settings: {
                default_payment_method:
                  subscription.trial_end === undefined ? { id: "pm_1", card } : null,
              },
            },
          }),
        },
      ];
    }
    return [404, { error: { type: "invalid_request_error" } }];
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.method === "GET" && url.pathname.startsWith("/pay/")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Fake Checkout</title><h1>Fake Checkout</h1>");
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/portal/")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Fake portal</title><h1>Fake billing portal</h1>");
      return;
    }
    if (req.headers.authorization !== `Bearer ${STRIPE_SECRET_KEY}`) {
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    // A GET carries its parameters in the query, and a POST in its form body.
    const params =
      req.method === "GET"
        ? url.searchParams
        : new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      const before = hooks.beforeCheckoutCreate;
      hooks.beforeCheckoutCreate = null;
      await before?.();
    }
    if (req.method === "POST" && url.pathname === "/v1/customers") {
      const before = hooks.beforeCustomerCreate;
      hooks.beforeCustomerCreate = null;
      await before?.();
    }
    const key = req.headers["idempotency-key"];
    const cacheKey = typeof key === "string" ? `${req.method} ${url.pathname} ${key}` : null;
    const savedReply = cacheKey === null ? undefined : replies.get(cacheKey);
    if (savedReply && savedReply.params !== params.toString()) {
      res
        .writeHead(400, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { type: "idempotency_error" } }));
      return;
    }
    let reply = savedReply?.reply;
    if (reply === undefined) {
      reply = handle(req.method ?? "GET", url.pathname, params);
      // Stripe saves a 5xx under its key, but not a 4xx it rejected before running the request.
      const saved = reply[0];
      if (cacheKey !== null && (saved < 400 || saved >= 500))
        replies.set(cacheKey, { params: params.toString(), reply });
      const [status, body] = reply;
      if (req.method === "DELETE" && status === 200) {
        await hooks.afterCancel?.(body as FakeSubscription);
      }
    }
    const [status, body] = reply;
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;

  /** A signed webhook body and header. */
  function event(type: string, object: Record<string, unknown>) {
    const id = `evt_${++next}`;
    const payload = JSON.stringify({ id, object: "event", type, data: { object } });
    return { id, payload, signature: signStripePayload(payload) };
  }

  return {
    billing: {
      secretKey: STRIPE_SECRET_KEY,
      webhookSecret: STRIPE_WEBHOOK_SECRET,
      priceId: STRIPE_PRICE_ID,
      apiBase: origin,
    },
    account,
    customers,
    sessions,
    subscriptions,
    schedules,
    counts,
    portals,
    paymentMethods,
    discounts,
    failures,
    hooks,
    /** Pays a session: Stripe makes a subscription with the session's metadata. */
    pay(sessionId: string, status = "active"): FakeSubscription {
      const session = sessions.get(sessionId);
      if (session === undefined) throw new Error(`No session ${sessionId}`);
      session.paid = true;
      const id = `sub_${++next}`;
      const subscription: FakeSubscription = {
        id,
        items: {
          data: [
            { price: priceFor(session.params.get("line_items[0][price]") ?? STRIPE_PRICE_ID) },
          ],
        },
        customer: session.params.get("customer") ?? "",
        status,
        current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400,
        metadata: { workspace_id: session.params.get("client_reference_id") ?? "" },
      };
      subscriptions.set(id, subscription);
      const invoice = { customer: subscription.customer, subscription: id, discounts: [] };
      const paid = discounts.next;
      discounts.next = [];
      // A coupon in a test takes the whole price.
      const amount = paid.length > 0 ? 0 : subscription.items.data[0].price.unit_amount;
      invoices.push(
        { ...invoice, id: `in_${++next}`, created: 0, status: "draft", amount_paid: 0 },
        {
          ...invoice,
          id: `in_${++next}`,
          created: Math.floor(Date.now() / 1000),
          status: "paid",
          amount_paid: amount,
          discounts: paid,
        },
      );
      return subscription;
    },
    /**
     * Starts the trial that the session asks for, with the $0 invoice that Stripe settles at once.
     */
    startTrial(sessionId: string, now: Date): FakeSubscription {
      const session = sessions.get(sessionId);
      const days = Number(session?.params.get("subscription_data[trial_period_days]") ?? 0);
      if (session === undefined || days === 0) throw new Error(`No trial in ${sessionId}`);
      const subscription = this.pay(sessionId, "trialing");
      const start = Math.floor(now.getTime() / 1000);
      subscription.trial_end = start + days * 86_400;
      subscription.current_period_end = subscription.trial_end;
      const zero = invoices.at(-1);
      if (zero !== undefined) Object.assign(zero, { created: start, amount_paid: 0 });
      return subscription;
    },
    /**
     * Settles the first invoice after a trial, as Stripe does about an hour after its end. A coupon
     * can leave nothing to collect.
     */
    settleTrial(subscriptionId: string, amount?: number) {
      const found = subscriptions.get(subscriptionId);
      if (found?.trial_end === undefined) throw new Error(`No trial in ${subscriptionId}`);
      invoices.push({
        id: `in_${++next}`,
        customer: found.customer,
        subscription: subscriptionId,
        created: found.trial_end,
        status: "paid",
        amount_paid: amount ?? found.items.data[0].price.unit_amount,
        discounts: [],
      });
    },
    /** Deletes a customer, as someone can in Stripe's dashboard. */
    deleteCustomer(customerId: string) {
      deletedCustomers.add(customerId);
    },
    /** Expires an unpaid session, as Stripe does after 24 hours. */
    expire(sessionId: string) {
      const session = sessions.get(sessionId);
      if (session === undefined) throw new Error(`No session ${sessionId}`);
      session.expired = true;
    },
    completed(workspaceId: string, subscriptionId: string) {
      return event("checkout.session.completed", {
        object: "checkout.session",
        client_reference_id: workspaceId,
        subscription: subscriptionId,
      });
    },
    event,
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export type FakeStripe = Awaited<ReturnType<typeof startFakeStripe>>;
