// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { z } from "@hono/zod-openapi";
import { and, eq, inArray, isNull, or, type SQL, sql, TransactionRollbackError } from "drizzle-orm";
import type { Logger } from "pino";
import type { Config } from "../../apps/server/src/config.ts";
import {
  operator,
  stripeEvent,
  subscription,
  workspace,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { noLive, OPERATORS, type Signals } from "../../apps/server/src/live.ts";
import { recordBillingChange } from "../../apps/server/src/messages.ts";
import { forgetWidgetWorkspaces } from "../../apps/server/src/workspaces.ts";
import { PLAN_IDS, PLANS, type Plan } from "../plans.ts";
import { billingEmails, ENDED, FAILING, PAID, queueEmails } from "./lifecycle.ts";
import {
  STRIPE_ID,
  type StripeSubscription,
  stripeApi,
  stripeList,
  stripePrice,
  stripeSubscription,
  stripeSubscriptionDetails,
} from "./stripe.ts";

export interface BillingKeys {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  planChanges?: { prices: Record<Exclude<Plan, "cloud">, string>; portalId: string };
  apiBase: string;
}

export function priceForPlan(billing: BillingKeys, plan: Plan) {
  return plan === "cloud" ? billing.priceId : billing.planChanges?.prices[plan];
}

export interface BillingOptions extends BillingKeys {
  /** Tests hold or fail a webhook here, after its Stripe fetch and before its commit. */
  beforeCommit?: () => Promise<void>;
  /** The clock for lifecycle times, which tests control. */
  now?: () => Date;
}

/** The cloud plan's Stripe keys, or none on a self-hosted install. */
export function billingFromConfig(config: Config): BillingKeys | undefined {
  const {
    STRIPE_SECRET_KEY: secretKey,
    STRIPE_WEBHOOK_SECRET: webhookSecret,
    STRIPE_PRICE_ID: priceId,
    STRIPE_PLUS_PRICE_ID: plus,
    STRIPE_BUSINESS_PRICE_ID: business,
    STRIPE_PLAN_PORTAL_ID: portalId,
  } = config;
  if (
    secretKey === undefined &&
    webhookSecret === undefined &&
    priceId === undefined &&
    plus === undefined &&
    business === undefined &&
    portalId === undefined
  ) {
    return undefined;
  }
  if (secretKey === undefined || webhookSecret === undefined || priceId === undefined) {
    throw new Error("Set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and STRIPE_PRICE_ID together.");
  }
  const keys = { secretKey, webhookSecret, priceId, apiBase: config.STRIPE_API_BASE };
  if (plus === undefined && business === undefined && portalId === undefined) return keys;
  if (
    plus === undefined ||
    business === undefined ||
    portalId === undefined ||
    new Set([priceId, plus, business]).size !== 3
  ) {
    throw new Error(
      "Set STRIPE_PLUS_PRICE_ID, STRIPE_BUSINESS_PRICE_ID and STRIPE_PLAN_PORTAL_ID together. Each plan needs a different Stripe price.",
    );
  }
  return { ...keys, planChanges: { prices: { plus, business }, portalId } };
}

const MAX_APPLY_ATTEMPTS = 5;

const stripeCoupon = z.object({
  id: z.string(),
  name: z.string().nullish(),
  percent_off: z.number().nullish(),
  amount_off: z.number().int().nullish(),
  currency: z.string().nullish(),
  duration: z.string(),
  duration_in_months: z.number().int().nullish(),
});
export type StripeCoupon = z.infer<typeof stripeCoupon>;

/** A subscription's newest invoice, with each discount's promotion code and coupon expanded. */
const stripeChargedInvoices = z.object({
  data: z.array(
    z.object({
      amount_paid: z.number().int(),
      currency: z.string(),
      discounts: z.array(
        z.object({
          promotion_code: z.object({ code: z.string() }).nullish(),
          source: z.object({ coupon: stripeCoupon.nullish() }).nullish(),
        }),
      ),
    }),
  ),
});

/**
 * Billing's calls to Stripe and its writes, shared by the routes and the worker. `signals` wakes
 * the open operator apps after a change to a workspace's billing state, in the web process and in
 * the worker alike.
 */
export function createBilling(
  billing: BillingOptions,
  db: Database,
  logger: Logger,
  signals: Signals = noLive,
) {
  const stripe = stripeApi(billing);
  const now = billing.now ?? (() => new Date());
  /**
   * Wakes the workspace's open operator apps, after a billing change and its event commit. The
   * change may turn the widget on or off.
   */
  function changed(workspaceId: string): void {
    forgetWidgetWorkspaces();
    signals.wake(workspaceId, OPERATORS);
  }

  async function fetchSubscription(subscriptionId: string): Promise<StripeSubscription> {
    return stripeSubscription.parse(
      await stripe("GET", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`),
    );
  }

  /**
   * A subscription's price and the payment method Stripe charges for it: its own first, then the
   * customer's default. Null when there is none, as in a trial that asked for no card.
   */
  async function fetchPayment(subscriptionId: string) {
    const found = stripeSubscriptionDetails.parse(
      await stripe(
        "GET",
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}` +
          "?expand[]=default_payment_method" +
          "&expand[]=customer.invoice_settings.default_payment_method",
      ),
    );
    return {
      price: found.items.data[0]?.price,
      method:
        found.default_payment_method ??
        found.customer.invoice_settings?.default_payment_method ??
        null,
    };
  }

  /** Cancels at once, with no refund. The key makes a retried cancel the same request. */
  function cancelSubscription(id: string): Promise<unknown> {
    return stripe(
      "DELETE",
      `/v1/subscriptions/${encodeURIComponent(id)}`,
      undefined,
      `dinghy-cancel-${id}`,
    );
  }

  /** A customer's subscriptions, without the canceled ones, as Stripe lists them. */
  async function listSubscriptions(customerId: string) {
    return stripeList.parse(
      await stripe("GET", `/v1/subscriptions?customer=${encodeURIComponent(customerId)}&limit=10`),
    ).data;
  }

  /**
   * Expire open Checkouts before the final subscription list, so it includes a payment that
   * just completed. Only an explicit deletion may cancel a paid subscription. When a plan
   * already ended, a read-only transition leaves a new Checkout open for the owner.
   */
  async function settleSubscriptions(
    customerId: string,
    action: "check" | "cancel_unpaid" | "cancel_all",
  ) {
    if (await customerGone(customerId)) return;
    if (action !== "check") await expireOpen(customerId);
    const subscriptions = await listSubscriptions(customerId);
    if (action !== "cancel_all") {
      const paid = subscriptions.find((one) => PAID.has(one.status ?? ""));
      if (paid || action === "check") return paid?.id;
    }
    for (const one of subscriptions) {
      if (!ENDED.has(one.status ?? "")) await cancelSubscription(one.id);
    }
  }

  /**
   * Whether Stripe says the customer was deleted. Deleting a customer cancels its subscriptions, so
   * nothing can charge it again. A 404 is not enough: other keys cannot see a customer that still
   * exists, and its open Checkout could still be paid.
   */
  async function customerGone(customerId: string): Promise<boolean> {
    const found = z
      .object({ deleted: z.boolean().optional() })
      .parse(await stripe("GET", `/v1/customers/${encodeURIComponent(customerId)}`));
    return found.deleted === true;
  }

  const expireCheckout = (id: string) =>
    stripe("POST", `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`, {});

  /** Expires every open Checkout of the customer. */
  async function expireOpen(customerId: string): Promise<void> {
    const open = stripeList.parse(
      await stripe(
        "GET",
        `/v1/checkout/sessions?customer=${encodeURIComponent(customerId)}&status=open&limit=100`,
      ),
    ).data;
    for (const session of open) {
      await expireCheckout(session.id);
    }
  }

  /**
   * Treats the event as a hint. It reads the revision, fetches the current state from Stripe, then
   * commits the event ID and the state together only if the revision has not moved. A slow handler
   * then cannot overwrite newer state, and no network call holds a transaction open. With no event
   * ID, it only copies Stripe's state, as the worker does before a deletion.
   */
  async function apply(eventId: string | null, workspaceId: string, subscriptionId: string) {
    for (let attempt = 0; attempt < MAX_APPLY_ATTEMPTS; attempt++) {
      const seen = await withWorkspace(db, workspaceId, async (tx) => {
        const [done] =
          eventId === null
            ? []
            : await tx
                .select({ id: stripeEvent.eventId })
                .from(stripeEvent)
                .where(
                  and(eq(stripeEvent.workspaceId, workspaceId), eq(stripeEvent.eventId, eventId)),
                );
        const [found] = await tx
          .select({ deletedAt: workspace.deletedAt })
          .from(workspace)
          .where(eq(workspace.id, workspaceId));
        const [row] = await tx
          .select({
            revision: subscription.revision,
            subscriptionId: subscription.stripeSubscriptionId,
            firstPaidAt: subscription.firstPaidAt,
            trialEndsAt: subscription.trialEndsAt,
          })
          .from(subscription)
          .where(eq(subscription.workspaceId, workspaceId));
        return {
          done: done !== undefined || found === undefined,
          deleted: found?.deletedAt != null,
          revision: row?.revision ?? null,
          subscriptionId: row?.subscriptionId ?? null,
          hasPaid: row?.firstPaidAt != null,
          hadTrial: row?.trialEndsAt != null,
        };
      });
      // Applied already, or no such workspace here.
      if (seen.done) return;
      const current = await fetchSubscription(subscriptionId);
      // A signed event names the workspace, and Stripe's own record must agree.
      if (current.metadata?.workspace_id !== workspaceId) {
        logger.warn({ workspaceId }, "a Stripe subscription names another workspace");
        return;
      }
      // A trial's own events may be late, so before a first payment Stripe's list says if there was one.
      const mayHideTrial =
        PAID.has(current.status) && current.trial_end == null && !seen.hasPaid && !seen.hadTrial;
      const trialEnd = mayHideTrial
        ? await pastTrialEnd(current.customer)
        : (current.trial_end ?? null);
      // The account used its trial, even if this event comes after the trial or the workspace ended.
      if (trialEnd !== null) {
        await closeTrial(claimedBy(workspaceId));
      }
      if (seen.deleted) {
        // A Checkout paid as the workspace was deleted. Nothing may charge for it.
        if (!ENDED.has(current.status)) {
          logger.warn({ workspaceId }, "a deleted workspace's new subscription was canceled");
          await cancelSubscription(current.id);
        }
        return;
      }
      // A late event about an old subscription must not end the one that replaced it.
      const stale =
        seen.subscriptionId !== null &&
        seen.subscriptionId !== current.id &&
        ENDED.has(current.status);
      // Without a trial, Checkout turns the subscription active only once the payment cleared. A
      // trial's limits hold until money arrives, so there a $0 invoice is no payment.
      // Stripe may collect it and end the subscription before Dinghy looks, and it still counts.
      const paysFirst =
        !seen.hasPaid &&
        (trialEnd === null && !seen.hadTrial
          ? PAID.has(current.status)
          : current.status !== "trialing" && (await hasPayment(current.id)));
      await billing.beforeCommit?.();
      const periodEnd =
        current.cancel_at ??
        current.current_period_end ??
        current.items?.data[0]?.current_period_end;
      const at = now();
      // A retired price or missing configuration must not demote an existing subscriber.
      const price = current.items?.data[0]?.price.id;
      const plan = price && PLAN_IDS.find((id) => priceForPlan(billing, id) === price);
      if (!plan && PAID.has(current.status))
        logger.warn({ workspaceId }, "unrecognized Stripe subscription price");
      const state = {
        stripeCustomerId: current.customer,
        cancellationFeedback: current.cancellation_details?.feedback ?? null,
        stripeSubscriptionId: current.id,
        status: current.status,
        currentPeriodEnd: periodEnd === undefined ? null : new Date(periodEnd * 1000),
        cancelAtPeriodEnd: (current.cancel_at_period_end ?? false) || current.cancel_at != null,
        // A trial of the past stays on record when a subscription without one replaces it.
        ...(trialEnd !== null && { trialEndsAt: new Date(trialEnd * 1000) }),
        ...(paysFirst && { firstPaidAt: at }),
        // A payment ends a failure and a read-only time. A repeated failure keeps the first time.
        ...(PAID.has(current.status)
          ? {
              ...(plan && { plan }),
              activatedAt: sql`coalesce(${subscription.activatedAt}, ${at.toISOString()}::timestamptz)`,
              paymentFailedAt: null,
              readOnlyAt: null,
            }
          : FAILING.has(current.status)
            ? {
                paymentFailedAt: sql`coalesce(${subscription.paymentFailedAt}, ${at.toISOString()}::timestamptz)`,
              }
            : {}),
      };
      const committed = await withWorkspace(db, workspaceId, async (tx) => {
        if (eventId !== null) {
          const [fresh] = await tx
            .insert(stripeEvent)
            .values({ workspaceId, eventId })
            .onConflictDoNothing()
            .returning({ id: stripeEvent.eventId });
          // Another delivery of this event committed first.
          if (fresh === undefined) return "skipped";
        }
        if (stale) return "skipped";
        // Under the row's lock, so the emails below compare with the state this write replaces,
        // including a read-only time the worker set without moving the revision.
        const [before] = await tx
          .select({
            plan: subscription.plan,
            activatedAt: subscription.activatedAt,
            trialEndsAt: subscription.trialEndsAt,
            firstPaidAt: subscription.firstPaidAt,
            paymentFailedAt: subscription.paymentFailedAt,
            readOnlyAt: subscription.readOnlyAt,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            currentPeriodEnd: subscription.currentPeriodEnd,
          })
          .from(subscription)
          .where(eq(subscription.workspaceId, workspaceId))
          .for("update");
        const written =
          seen.revision === null
            ? await tx
                .insert(subscription)
                .values({
                  workspaceId,
                  ...state,
                  activatedAt: PAID.has(current.status) ? at : null,
                  paymentFailedAt: FAILING.has(current.status) ? at : null,
                  readOnlyAt: null,
                  revision: 1,
                })
                .onConflictDoNothing()
                .returning({ revision: subscription.revision })
            : await tx
                .update(subscription)
                .set({ ...state, revision: sql`${subscription.revision} + 1` })
                .where(
                  and(
                    eq(subscription.workspaceId, workspaceId),
                    eq(subscription.revision, seen.revision),
                  ),
                )
                .returning({ revision: subscription.revision });
        if (written.length === 0) tx.rollback();
        const emails = billingEmails(before, { ...state, paysFirst }, at);
        if (
          before?.activatedAt != null &&
          !before.readOnlyAt &&
          PAID.has(current.status) &&
          plan &&
          !state.cancelAtPeriodEnd
        ) {
          if (PLANS[plan].operators > PLANS[before.plan].operators) {
            emails.push({ kind: "up", occurrenceAt: at, dueAt: at, plan });
          }
          // A schedule can be attached before Stripe fills in the next phase.
          if (current.schedule && state.currentPeriodEnd) {
            emails.push({ kind: "down", occurrenceAt: state.currentPeriodEnd, dueAt: at, plan });
          }
        }
        await queueEmails(tx, workspaceId, emails);
        if (paysFirst) {
          // The trial is for new accounts, so an owner who pays gets none for a next workspace.
          await closeTrial(
            inArray(
              operator.id,
              tx
                .select({ id: workspaceMember.operatorId })
                .from(workspaceMember)
                .where(
                  and(
                    eq(workspaceMember.workspaceId, workspaceId),
                    eq(workspaceMember.role, "owner"),
                    isNull(workspaceMember.removedAt),
                  ),
                ),
            ),
            tx,
          );
        }
        if (PAID.has(current.status)) {
          await tx
            .update(workspace)
            .set({ active: true, waitingSince: null })
            .where(and(eq(workspace.id, workspaceId), eq(workspace.active, false)));
        }
        // In the same commit, so an inbox that misses the signal still finds it from its cursor.
        await recordBillingChange(tx, workspaceId);
        return "written";
      }).catch((error: unknown) => {
        if (error instanceof TransactionRollbackError) return false;
        throw error;
      });
      if (committed === "written") changed(workspaceId);
      if (committed !== false) return;
    }
    // Stripe retries a failed delivery, and the state will have settled by then.
    throw new Error("The subscription kept changing while a webhook applied it");
  }

  /**
   * What the subscription's newest invoice charged, and its coupons, each with the promotion code
   * the customer typed, if any.
   */
  async function latestCharge(subscriptionId: string) {
    const [invoice] = stripeChargedInvoices.parse(
      await stripe(
        "GET",
        `/v1/invoices?subscription=${encodeURIComponent(subscriptionId)}&limit=1` +
          "&expand[]=data.discounts.promotion_code&expand[]=data.discounts.source.coupon",
      ),
    ).data;
    if (invoice === undefined) return null;
    return {
      paid: invoice.amount_paid,
      currency: invoice.currency,
      discounts: invoice.discounts.flatMap(({ promotion_code: promotion, source }) =>
        source?.coupon ? [{ code: promotion?.code ?? null, coupon: source.coupon }] : [],
      ),
    };
  }

  /**
   * Whether Stripe collected money for the subscription. It is active from the trial's last moment,
   * about an hour before its first charge, and a coupon can settle an invoice with none. So neither
   * the status nor a paid invoice says this.
   */
  async function hasPayment(subscriptionId: string): Promise<boolean> {
    const { data } = z
      .object({ data: z.array(z.object({ amount_paid: z.number().int() })) })
      .parse(
        await stripe(
          "GET",
          `/v1/invoices?subscription=${encodeURIComponent(subscriptionId)}&status=paid&limit=100`,
        ),
      );
    return data.some((invoice) => invoice.amount_paid > 0);
  }

  /** The accounts can start no trial after this. */
  async function closeTrial(which: SQL | undefined, tx: Database | Transaction = db) {
    await tx
      .update(operator)
      .set({ trialClosedAt: now() })
      .where(and(isNull(operator.trialClosedAt), which));
  }

  /** The account whose trial claim is at the workspace, or just left it. */
  const claimedBy = (workspaceId: string) =>
    or(eq(operator.trialWorkspaceId, workspaceId), eq(operator.trialMovedFrom, workspaceId));

  /**
   * Closes the trial that a deleted workspace used, before its billing row goes. A late event about
   * it then finds no workspace, and would leave the account a second trial.
   */
  async function closeDeletedTrial(workspaceId: string): Promise<void> {
    if (await hadService(workspaceId, { leaves: false })) await closeTrial(claimedBy(workspaceId));
  }

  /** A customer's subscriptions, with the canceled ones. */
  async function everySubscription(customerId: string) {
    return stripeList.parse(
      await stripe(
        "GET",
        `/v1/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=100`,
      ),
    ).data;
  }

  /** When a trial of the customer ended, or null when it never had one. */
  async function pastTrialEnd(customerId: string): Promise<number | null> {
    const subscriptions = await everySubscription(customerId);
    return subscriptions.find((one) => one.trial_end != null)?.trial_end ?? null;
  }

  /**
   * Whether Stripe ever turned on a subscription for the workspace, canceled ones included, because
   * the webhook that says so may be late. `leaves` first closes its open Checkouts.
   */
  async function hadService(workspaceId: string, { leaves }: { leaves: boolean }) {
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({ customerId: subscription.stripeCustomerId })
        .from(subscription)
        .where(eq(subscription.workspaceId, workspaceId)),
    );
    if (row === undefined || (await customerGone(row.customerId))) return false;
    if (leaves) await expireOpen(row.customerId);
    return (await everySubscription(row.customerId)).some(
      (one) => one.status !== "incomplete" && one.status !== "incomplete_expired",
    );
  }

  /**
   * Claims the account's one free trial for this workspace, before its Checkout. The claim first
   * names the new workspace and the one it leaves, and only then closes the old one's Checkouts. A
   * Checkout under way there finds the claim gone and closes itself, so two cannot both start a
   * trial. A move that stopped halfway is finished by the next claim, whichever workspace asks.
   */
  async function claimTrial(operatorId: string, workspaceId: string): Promise<boolean> {
    const account = eq(operator.id, operatorId);
    for (let attempt = 0; attempt < MAX_APPLY_ATTEMPTS; attempt++) {
      const [found] = await db
        .select({
          holder: operator.trialWorkspaceId,
          movedFrom: operator.trialMovedFrom,
          closedAt: operator.trialClosedAt,
        })
        .from(operator)
        .where(account);
      if (found === undefined || found.closedAt !== null) return false;
      const { holder, movedFrom } = found;
      if (movedFrom !== null) {
        if (await hadService(movedFrom, { leaves: true })) {
          await closeTrial(account);
          return false;
        }
        await db
          .update(operator)
          .set({ trialMovedFrom: null })
          .where(and(account, eq(operator.trialMovedFrom, movedFrom)));
      } else if (holder === workspaceId) {
        if (!(await hadService(workspaceId, { leaves: false }))) return true;
        await closeTrial(account);
        return false;
      } else {
        await db
          .update(operator)
          .set({ trialWorkspaceId: workspaceId, trialMovedFrom: holder })
          .where(
            and(
              account,
              isNull(operator.trialMovedFrom),
              holder === null
                ? isNull(operator.trialWorkspaceId)
                : eq(operator.trialWorkspaceId, holder),
            ),
          );
      }
    }
    throw new Error("The free trial kept moving between workspaces");
  }

  /**
   * Whether the claim is still here and open, once a Checkout with the trial exists. A claim that
   * came back may have closed on the way, and one on the move has not checked the other workspace.
   */
  async function holdsTrial(operatorId: string, workspaceId: string): Promise<boolean> {
    const [found] = await db
      .select({ id: operator.id })
      .from(operator)
      .where(
        and(
          eq(operator.id, operatorId),
          eq(operator.trialWorkspaceId, workspaceId),
          isNull(operator.trialMovedFrom),
          isNull(operator.trialClosedAt),
        ),
      );
    return found !== undefined;
  }

  // Only an expired session is safely abandoned. An open one can be in use in another tab.
  async function abandonedCheckout(customerId: string, fallback: Plan) {
    const sessions = stripeList.parse(
      await stripe(
        "GET",
        `/v1/checkout/sessions?customer=${encodeURIComponent(customerId)}&limit=1`,
      ),
    );
    const last = sessions.data[0];
    // Checkout can expire a few seconds after the reminder comes due.
    if (last?.status === "open") return "open" as const;
    if (last && last.status !== "expired") return;
    if ((await listSubscriptions(customerId)).length > 0) return;
    return last?.metadata?.dinghy_plan === undefined
      ? fallback
      : PLAN_IDS.find((id) => id === last.metadata?.dinghy_plan);
  }

  async function planNotice(
    id: string,
    workspaceId: string,
    plan: Plan,
    kind: "up" | "down",
    end: Date | null,
  ) {
    const current = await fetchSubscription(id);
    if (
      current.metadata?.workspace_id !== workspaceId ||
      current.status !== "active" ||
      current.cancel_at_period_end ||
      current.cancel_at ||
      current.items?.data.length !== 1 ||
      current.items.data[0]?.price.id !== priceForPlan(billing, plan)
    )
      return;
    let next = plan;
    if (kind === "down") {
      if (!current.schedule || !end || end <= now()) return;
      const schedule = z
        .object({
          status: z.string(),
          subscription: z.string().nullable(),
          phases: z.array(
            z.object({
              start_date: z.number(),
              items: z.array(
                z.object({ price: z.string().regex(STRIPE_ID), quantity: z.number().optional() }),
              ),
            }),
          ),
        })
        .parse(
          await stripe("GET", `/v1/subscription_schedules/${encodeURIComponent(current.schedule)}`),
        );
      if (schedule.status !== "active" || schedule.subscription !== id) return;
      const phase = schedule.phases.find((p) => p.start_date * 1000 === end.getTime());
      const item = phase?.items[0];
      if (!item || phase?.items.length !== 1 || (item.quantity ?? 1) !== 1) return;
      const target = PLAN_IDS.find((p) => priceForPlan(billing, p) === item.price);
      if (!target || PLANS[target].operators >= PLANS[plan].operators) return;
      next = target;
    }
    const priceId = priceForPlan(billing, next);
    if (!priceId) return;
    const price = stripePrice.parse(
      await stripe("GET", `/v1/prices/${encodeURIComponent(priceId)}`),
    );
    if (
      price.unit_amount === null ||
      price.recurring?.interval !== "month" ||
      price.recurring.interval_count !== 1
    )
      return;
    return { plan: next, amount: price.unit_amount, currency: price.currency };
  }

  return {
    stripe,
    abandonedCheckout,
    claimTrial,
    holdsTrial,
    closeDeletedTrial,
    hasPayment,
    planNotice,
    fetchSubscription,
    fetchPayment,
    now,
    expireCheckout,
    expireOpen,
    listSubscriptions,
    settleSubscriptions,
    apply,
    changed,
    latestCharge,
  };
}

export type Billing = ReturnType<typeof createBilling>;
