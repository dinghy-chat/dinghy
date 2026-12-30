// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { z } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import type { App } from "../../apps/server/src/app.ts";
import type { Auth } from "../../apps/server/src/auth.ts";
import { subscription, workspace } from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { failure } from "../../apps/server/src/errors.ts";
import { type RateLimit, tooManyRequests } from "../../apps/server/src/rate-limit.ts";
import { TRIAL_DAYS } from "../plans.ts";
import { type Billing, type BillingOptions, priceForPlan } from "./billing.ts";
import {
  billingDetailsRoute,
  billingStateRoute,
  checkoutRoute,
  portalRoute,
  SHOWN_INVOICE,
} from "./billing-api.ts";
import { billingState, ENDED, PAID } from "./lifecycle.ts";
import {
  checkoutObject,
  flatPrice,
  STRIPE_ID,
  StripeError,
  stripeInvoices,
  stripeList,
  stripePrice,
  stripeSubscriptionDetails,
  subscriptionObject,
  verifyStripeSignature,
  webhookEvent,
} from "./stripe.ts";

const FORBIDDEN = failure("forbidden", "Only the owner can pay for this workspace.");
const ALREADY_ACTIVE = failure("already_active", "This workspace is already paid for.");
const PAYMENT_PENDING = failure(
  "payment_pending",
  "A payment for this workspace is in progress. It opens once Stripe confirms it.",
);
const NO_CUSTOMER = failure("no_customer", "This workspace has no billing account yet.");
const RETRY_LATER = failure(
  "checkout_retry_later",
  "Stripe did not answer the last try. Try again in a few minutes.",
);
const WORKSPACE_DELETED = failure("workspace_deleted", "This workspace was deleted.");
/** How long after a failed create the attempt moves on, if no session tagged with it turned up. */
const CHECKOUT_FAILURE_WAIT_MS = 10 * 60_000;

/** How many invoices the billing page lists, newest first, drafts included before the filter. */
const INVOICE_LIMIT = 24;

interface BillingRouteOptions {
  auth: Auth;
  billing: BillingOptions;
  client: Billing;
  db: Database;
  rateLimit: RateLimit;
}

/** Checkout, the billing state and the webhook. Call this only with billing on. */
export function registerBillingRoutes(
  app: App,
  { auth, billing, client, db, rateLimit }: BillingRouteOptions,
) {
  const publicUrl = String(auth.options.baseURL);
  const { stripe, apply, expireCheckout } = client;

  app.openapi(checkoutRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const wait = await rateLimit.hit("checkout", c.get("operatorId"), 10, 60);
    if (wait !== null) return tooManyRequests(c, wait);
    const id = c.get("memberWorkspaceId");
    const readWorkspace = async () => {
      const [row] = await withWorkspace(db, id, (tx) =>
        tx
          .select({
            name: workspace.name,
            active: workspace.active,
            deletedAt: workspace.deletedAt,
            customerId: subscription.stripeCustomerId,
            readOnlyAt: subscription.readOnlyAt,
            status: subscription.status,
            activatedAt: subscription.activatedAt,
            trialEndsAt: subscription.trialEndsAt,
            firstPaidAt: subscription.firstPaidAt,
            plan: subscription.plan,
          })
          .from(workspace)
          .leftJoin(subscription, eq(subscription.workspaceId, workspace.id))
          .where(eq(workspace.id, id)),
      );
      return row?.deletedAt === null ? row : undefined;
    };
    const current = await readWorkspace();
    if (current === undefined) return c.json(WORKSPACE_DELETED, 410);
    // A read-only workspace can pay again, and so can one whose subscription ended before the
    // worker made it read-only. The checks below still stop a second live subscription.
    const ended =
      current.readOnlyAt !== null || (current.status !== null && ENDED.has(current.status));
    if (current.active && !ended) return c.json(ALREADY_ACTIVE, 409);

    const plan = c.req.valid("query").plan ?? current.plan ?? "cloud";
    const price = priceForPlan(billing, plan);
    if (price === undefined)
      return c.json(failure("invalid_request", "This plan is unavailable."), 400);

    // One customer per workspace, so every Checkout for it reuses the same one.
    if (current.customerId === null) {
      const customer = z.object({ id: z.string().regex(STRIPE_ID) }).parse(
        await stripe(
          "POST",
          "/v1/customers",
          {
            name: current.name,
            email: c.get("operatorEmail"),
            "metadata[workspace_id]": id,
          },
          `dinghy-customer-${id}`,
        ),
      );
      // Under the workspace row's lock, which `chat free` also takes, so a workspace it turned on
      // while Stripe answered never gets a subscription.
      const isFreed = await withWorkspace(db, id, async (tx) => {
        const [locked] = await tx
          .select({ active: workspace.active })
          .from(workspace)
          .where(eq(workspace.id, id))
          .for("no key update");
        if (locked?.active === true) return true;
        await tx
          .insert(subscription)
          .values({ workspaceId: id, stripeCustomerId: customer.id })
          .onConflictDoNothing();
        return false;
      });
      if (isFreed) return c.json(ALREADY_ACTIVE, 409);
    }
    const [stored] = await withWorkspace(db, id, (tx) =>
      tx
        .select({
          customerId: subscription.stripeCustomerId,
          attempt: subscription.checkoutAttempt,
          failedAt: subscription.checkoutFailedAt,
        })
        .from(subscription)
        .where(eq(subscription.workspaceId, id)),
    );
    if (stored === undefined) throw new Error("A workspace's billing row is missing");

    // A workspace that was ever on had its trial, or paid without one.
    const hasTrial =
      current.activatedAt === null && (await client.claimTrial(c.get("operatorId"), id));
    let attempt = stored.attempt;
    let lastSession = "first";
    if (current.customerId !== null) {
      // A Checkout from another tab, or a paid one whose webhook is late, must not lead to a
      // second subscription. Stripe is the record here, because the webhook may not have come.
      // Sessions are read before subscriptions: Stripe makes the subscription before it marks the
      // session complete, so a payment that lands between the two reads is still caught.
      const customer = encodeURIComponent(current.customerId);
      const newest = stripeList.parse(
        await stripe("GET", `/v1/checkout/sessions?customer=${customer}&limit=1`),
      ).data[0];
      const subscriptions = await client.listSubscriptions(current.customerId);
      const live = subscriptions.find((one) => !ENDED.has(one.status ?? ""));
      if (live !== undefined) {
        // Its webhook may never come, and then only this turns the workspace on.
        if (PAID.has(live.status ?? "")) await apply(null, id, live.id);
        return c.json(PAYMENT_PENDING, 409);
      }
      if (stored.failedAt !== null) {
        // A create under this attempt got a 5xx, and Stripe may have made its session anyway. A
        // new key now could make a second one, so the attempt moves on only once that session
        // turns up, or once the failure is old enough that no create under it is still running.
        // Every create under one attempt carries its tag, and a create runs only when the newest
        // session is not open. So only an open newest session with this tag is the failed one.
        const madeAnyway =
          newest?.status === "open" && newest.metadata?.dinghy_attempt === String(attempt);
        const waited = client.now().getTime() - stored.failedAt.getTime();
        if (!madeAnyway && waited < CHECKOUT_FAILURE_WAIT_MS) {
          c.header("retry-after", String(Math.ceil((CHECKOUT_FAILURE_WAIT_MS - waited) / 1000)));
          return c.json(RETRY_LATER, 503);
        }
        // Requests at the same moment all move to the same next attempt, so they still share a key.
        await withWorkspace(db, id, (tx) =>
          tx
            .update(subscription)
            .set({ checkoutAttempt: attempt + 1, checkoutFailedAt: null })
            .where(
              and(eq(subscription.workspaceId, id), eq(subscription.checkoutAttempt, attempt)),
            ),
        );
        attempt += 1;
      }
      if (newest?.status === "open" && newest.url) {
        // The button said whether a trial starts. An older Checkout may ask for the other thing.
        if (
          (newest.metadata?.dinghy_plan ?? "cloud") === plan &&
          (newest.metadata?.dinghy_trial === "true") === hasTrial
        )
          return c.json({ url: newest.url }, 200);
        // Only a successful expiry rules out a payment in the other tab.
        await expireCheckout(newest.id);
      }
      lastSession = newest?.id ?? "first";
    }

    const back = publicUrl.replace(/\/$/, "");
    // The worker reports the first payment after a trial that ran, so the return page must not.
    const isFirstPayment =
      current.activatedAt !== null && current.trialEndsAt !== null && current.firstPaidAt === null;
    // Requests at the same moment see the same newest session and attempt, so they share a key and
    // Stripe makes one session. An expired session changes the key. Stripe keeps a 5xx under its
    // key, so after a 5xx the attempt moves on, as above. A timeout, a 409 for a create still
    // running, or a 4xx that Stripe did not save keeps the key, because the first create may still
    // finish under it.
    const created = await stripe(
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "subscription",
        customer: stored.customerId,
        client_reference_id: id,
        "line_items[0][price]": price,
        "line_items[0][quantity]": "1",
        // Stripe sells as the merchant of record, and so collects and files the sales tax and VAT.
        "managed_payments[enabled]": "true",
        // The page shows a field for a promotion code made in the Stripe dashboard.
        allow_promotion_codes: "true",
        "metadata[workspace_id]": id,
        "metadata[dinghy_attempt]": String(attempt),
        "metadata[dinghy_plan]": plan,
        "metadata[dinghy_trial]": String(hasTrial),
        "subscription_data[metadata][workspace_id]": id,
        // No card for the trial. Without one at its end, Stripe cancels and charges nothing.
        ...(hasTrial && {
          payment_method_collection: "if_required",
          "subscription_data[trial_period_days]": String(TRIAL_DAYS),
          "subscription_data[trial_settings][end_behavior][missing_payment_method]": "cancel",
        }),
        success_url: `${back}/billing/return?workspace=${id}${isFirstPayment ? "&first=1" : ""}`,
        cancel_url: `${back}/?workspace=${id}${plan === "cloud" ? "" : `&plan=${plan}`}`,
      },
      `dinghy-checkout-${id}-${lastSession}-${attempt}`,
    ).catch(async (error: unknown) => {
      // Two plans must share one key, or two tabs could both pay. A conflict can also mean
      // Stripe saved a failure we never received, so use the same recovery as a saved 5xx.
      if (error instanceof StripeError && (error.status >= 500 || error.keyConflict)) {
        await withWorkspace(db, id, (tx) =>
          tx
            .update(subscription)
            .set({ checkoutFailedAt: client.now() })
            .where(
              and(eq(subscription.workspaceId, id), eq(subscription.checkoutAttempt, attempt)),
            ),
        );
        if (error.keyConflict) return null;
      }
      throw error;
    });
    if (created === null) return c.json(RETRY_LATER, 503);
    const session = z.object({ id: z.string().regex(STRIPE_ID), url: z.url() }).parse(created);
    // Another workspace took the trial while the create ran, and may have looked for this session
    // before Stripe had it.
    if (hasTrial && !(await client.holdsTrial(c.get("operatorId"), id))) {
      await client.expireOpen(stored.customerId);
      return c.json(RETRY_LATER, 503);
    }
    // The owner may have deleted the workspace while the create ran, after its billing was
    // cleared. Nobody may pay for it then.
    if ((await readWorkspace()) === undefined) {
      await expireCheckout(session.id);
      return c.json(WORKSPACE_DELETED, 410);
    }
    return c.json({ url: session.url }, 200);
  });

  const billingRow = (id: string) =>
    withWorkspace(db, id, async (tx) => {
      const [row] = await tx
        .select({ active: workspace.active, subscription })
        .from(workspace)
        .leftJoin(subscription, eq(subscription.workspaceId, workspace.id))
        .where(eq(workspace.id, id));
      return row;
    });

  app.openapi(billingStateRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const row = await billingRow(c.get("memberWorkspaceId"));
    if (row === undefined) throw new Error("A member's workspace is missing");
    return c.json(
      {
        ...billingState(row.active, row.subscription, client.now()),
        ...(billing.planChanges && { plan: row.subscription?.plan ?? "cloud" }),
      },
      200,
    );
  });

  /** The price, the card and the newest invoices, read from Stripe on each view. */
  async function details(customerId: string | null, subscriptionId: string | null) {
    const [subscribed, invoices] = await Promise.all([
      subscriptionId === null
        ? null
        : stripe(
            "GET",
            `/v1/subscriptions/${encodeURIComponent(subscriptionId)}` +
              "?expand[]=default_payment_method" +
              "&expand[]=customer.invoice_settings.default_payment_method",
          ).then((found) => stripeSubscriptionDetails.parse(found)),
      customerId === null
        ? []
        : stripe(
            "GET",
            `/v1/invoices?customer=${encodeURIComponent(customerId)}&limit=${INVOICE_LIMIT}`,
          ).then((found) => stripeInvoices.parse(found).data),
    ]);
    // A subscriber pays the price of their subscription, which may differ from today's plan.
    const price =
      subscribed?.items.data[0]?.price ??
      stripePrice.parse(await stripe("GET", `/v1/prices/${encodeURIComponent(billing.priceId)}`));
    // The method Stripe charges, and only then its card: a bank debit has none to show.
    const method =
      subscribed?.default_payment_method ??
      subscribed?.customer.invoice_settings?.default_payment_method;
    const card = method?.card ?? null;
    return {
      price: flatPrice(price),
      hasPaymentMethod: method != null,
      card:
        card === null
          ? null
          : {
              brand: card.brand,
              last4: card.last4,
              expMonth: card.exp_month,
              expYear: card.exp_year,
            },
      // A draft is not billed yet, so the owner sees only the ones Stripe finalized.
      invoices: invoices.flatMap((invoice) => {
        const status = SHOWN_INVOICE.safeParse(invoice.status);
        if (!status.success) return [];
        return [
          {
            id: invoice.id,
            date: new Date(invoice.created * 1000).toISOString(),
            amount: invoice.total,
            currency: invoice.currency,
            status: status.data,
            url: invoice.hosted_invoice_url ?? null,
          },
        ];
      }),
    };
  }

  app.openapi(billingDetailsRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const wait = await rateLimit.hit("billing-details", c.get("operatorId"), 30, 60);
    if (wait !== null) return tooManyRequests(c, wait);
    const row = await billingRow(c.get("memberWorkspaceId"));
    const stored = row?.subscription ?? null;
    return c.json(
      await details(stored?.stripeCustomerId ?? null, stored?.stripeSubscriptionId ?? null),
      200,
    );
  });

  app.openapi(portalRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const wait = await rateLimit.hit("billing-portal", c.get("operatorId"), 10, 60);
    if (wait !== null) return tooManyRequests(c, wait);
    const id = c.get("memberWorkspaceId");
    const stored = (await billingRow(id))?.subscription;
    if (!stored) return c.json(NO_CUSTOMER, 409);
    const changePlan = c.req.valid("query").change === "plan";
    const options = {
      customer: stored.stripeCustomerId,
      return_url: `${publicUrl.replace(/\/$/, "")}/settings/billing?workspace=${id}`,
    };
    const open = (params: Record<string, string>) =>
      stripe("POST", "/v1/billing_portal/sessions", { ...options, ...params });
    let result: unknown;
    if (changePlan) {
      if (
        !billing.planChanges ||
        !stored.stripeSubscriptionId ||
        stored.cancelAtPeriodEnd ||
        !PAID.has(stored.status ?? "")
      )
        return c.json(NO_CUSTOMER, 409);
      const configuration = billing.planChanges.portalId;
      result = await open({
        configuration,
        "flow_data[type]": "subscription_update",
        "flow_data[subscription_update][subscription]": stored.stripeSubscriptionId,
        "flow_data[after_completion][type]": "redirect",
        "flow_data[after_completion][redirect][return_url]": options.return_url,
      }).catch((error: unknown) => {
        // A scheduled downgrade can block a direct update. The portal lets the owner undo it.
        if (error instanceof StripeError && error.status === 400) return open({ configuration });
        throw error;
      });
    } else {
      result = await open({});
    }
    const session = z.object({ url: z.url() }).parse(result);
    return c.json({ url: session.url }, 200);
  });

  app.post("/v1/stripe/webhook", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    // The exact bytes, because the signature covers them and a parsed body would not match.
    const payload = await c.req.text();
    if (!verifyStripeSignature(payload, c.req.header("stripe-signature"), billing.webhookSecret)) {
      return c.json(failure("bad_signature", "The signature does not match."), 400);
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(payload);
    } catch {
      return c.json(failure("invalid_request", "The request is not valid."), 400);
    }
    const event = webhookEvent.safeParse(parsedJson);
    if (!event.success) return c.json(failure("invalid_request", "The request is not valid."), 400);
    const { id, type, data } = event.data;
    let target: { workspaceId: string; subscriptionId: string } | null = null;
    if (type === "checkout.session.completed") {
      const object = checkoutObject.safeParse(data.object);
      if (object.success) {
        target = {
          workspaceId: object.data.client_reference_id,
          subscriptionId: object.data.subscription,
        };
      }
    } else if (
      type === "subscription_schedule.updated" ||
      type === "subscription_schedule.created"
    ) {
      const schedule = z
        .object({ subscription: z.string().regex(STRIPE_ID) })
        .safeParse(data.object);
      if (schedule.success) {
        const current = await client.fetchSubscription(schedule.data.subscription);
        const object = subscriptionObject.safeParse(current);
        if (object.success)
          target = { workspaceId: object.data.metadata.workspace_id, subscriptionId: current.id };
      }
    } else if (type.startsWith("customer.subscription.")) {
      const object = subscriptionObject.safeParse(data.object);
      if (object.success) {
        target = { workspaceId: object.data.metadata.workspace_id, subscriptionId: object.data.id };
      }
    }
    // Stripe stops retrying an event that gets a 2xx, and these hold nothing for Dinghy.
    if (target !== null) await apply(id, target.workspaceId, target.subscriptionId);
    return c.json({ received: true }, 200);
  });
}
