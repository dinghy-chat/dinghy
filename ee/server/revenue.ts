// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { z } from "@hono/zod-openapi";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { PLAN_IDS, PLANS, type Plan } from "../plans.ts";
import type { Payment, RevenueChange, StripeRevenue } from "./admin-report.ts";
import { type BillingKeys, priceForPlan } from "./billing.ts";
import { stripeApi, stripeSubscription } from "./stripe.ts";

/** The charts' 90 days, and time before them for the last invoice of each customer by then. */
const INVOICES_SINCE_MS = 150 * DAY_MS;

const invoiceLine = z.object({
  /** In cents, before discounts. */
  amount: z.number().int(),
  period: z.object({ end: z.number() }),
  discount_amounts: z.array(z.object({ amount: z.number().int() })).nullish(),
  taxes: z.array(z.object({ amount: z.number().int(), tax_behavior: z.string() })).nullish(),
  pricing: z.object({ price_details: z.object({ price: z.string() }).nullish() }).nullish(),
  parent: z
    .object({ subscription_item_details: z.object({ proration: z.boolean() }).nullish() })
    .nullish(),
});
const paidInvoice = z.object({
  id: z.string(),
  customer: z.string(),
  status_transitions: z.object({ paid_at: z.number().nullable() }),
  lines: z.object({ data: z.array(invoiceLine) }),
  amount_paid: z.number().int(),
  total: z.number().int(),
  total_excluding_tax: z.number().int().nullable(),
  payments: z.object({
    data: z.array(z.object({ payment: z.object({ payment_intent: z.string().nullish() }) })),
  }),
  parent: z
    .object({ subscription_details: z.object({ subscription: z.string() }).nullish() })
    .nullish(),
});
type PaidInvoice = z.infer<typeof paidInvoice>;
const refund = z.object({
  id: z.string(),
  created: z.number(),
  amount: z.number().int(),
  status: z.string().nullable(),
  payment_intent: z.string().nullable(),
});
/** A refund in these states gave no money back. */
const NOT_REFUNDED = new Set(["failed", "canceled"]);

const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** What a subscription pays from its last paid invoice on. */
interface Paid {
  customer: string;
  plan: Plan;
  /** A month. */
  cents: number;
  /** When the paid time ends, in seconds. */
  until: number;
}

/** The plan and the month's price that an invoice paid for, or null when it holds only credits. */
function paidFor(
  { customer, lines: { data: lines } }: PaidInvoice,
  billing: BillingKeys,
): Paid | null {
  const isPart = (line: z.infer<typeof invoiceLine>) =>
    line.parent?.subscription_item_details?.proration === true;
  // A plan change in the middle of a month has a credit for the old plan and a part of the new one.
  const line = lines.find((one) => !isPart(one)) ?? lines.findLast((one) => one.amount > 0);
  if (line === undefined) return null;
  const price = line.pricing?.price_details?.price;
  const plan = PLAN_IDS.find((id) => priceForPlan(billing, id) === price) ?? "cloud";
  const taken = [
    ...(line.discount_amounts ?? []),
    ...(line.taxes ?? []).filter((tax) => tax.tax_behavior === "inclusive"),
  ].reduce((total, { amount }) => total + amount, 0);
  const net = line.amount - taken;
  const cents = isPart(line) ? Math.round((PLANS[plan].monthlyUsd * 100 * net) / line.amount) : net;
  return { customer, plan, cents, until: line.period.end };
}

/** The difference between what a subscription paid before and pays after, or none. */
function difference(seconds: number, before: Paid | undefined, after?: Paid): RevenueChange[] {
  const last = after ?? before;
  if (last === undefined) return [];
  const cents = new Map<Plan, number>();
  if (before !== undefined) cents.set(before.plan, -before.cents);
  if (after !== undefined) cents.set(after.plan, (cents.get(after.plan) ?? 0) + after.cents);
  const moved = [...cents].filter(([, amount]) => amount !== 0);
  if (moved.length === 0) return [];
  return [
    {
      day: dayOf(seconds),
      customer: last.customer,
      plan: last.plan,
      plans: Object.fromEntries(moved.map(([plan, amount]) => [plan, amount / 100])),
    },
  ];
}

/** The money that came in and went back, before tax. */
function paymentsOf(
  invoices: PaidInvoice[],
  refunds: { amount: number; created: number; invoice: PaidInvoice | undefined }[],
): Payment[] {
  // An invoice whose total is 0 took no tax, and one older than the ones read has an unknown tax.
  const beforeTax = (cents: number, invoice: PaidInvoice | undefined) => {
    const { total = 0, total_excluding_tax: net = null } = invoice ?? {};
    return (total === 0 || net === null ? cents : Math.round((cents * net) / total)) / 100;
  };
  return [
    ...invoices.flatMap((invoice) => {
      const { paid_at: paidAt } = invoice.status_transitions;
      if (paidAt === null || invoice.amount_paid === 0) return [];
      return [{ day: dayOf(paidAt), usd: beforeTax(invoice.amount_paid, invoice) }];
    }),
    ...refunds.map(({ amount, created, invoice }) => ({
      day: dayOf(created),
      usd: -beforeTax(amount, invoice),
    })),
  ];
}

/**
 * The revenue in Stripe, after discounts and before tax: each payment and refund, and every change
 * in monthly revenue, oldest first. A subscription counts from its first paid invoice until Stripe
 * ends it, so a renewal that is an hour or a retry late changes nothing. A month that was refunded
 * in full never counts in monthly revenue.
 */
export async function readRevenue(billing: BillingKeys, now: Date): Promise<StripeRevenue> {
  const stripe = stripeApi(billing);
  async function readAll<Row extends { id: string }>(path: string, row: z.ZodType<Row>) {
    const page = z.object({ data: z.array(row), has_more: z.boolean() });
    const rows: Row[] = [];
    let after = "";
    while (true) {
      const { data, has_more: hasMore } = page.parse(
        await stripe("GET", `${path}&limit=100${after}`),
      );
      rows.push(...data);
      const last = data.at(-1);
      if (!hasMore || last === undefined) return rows;
      after = `&starting_after=${last.id}`;
    }
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const since = nowSeconds - INVOICES_SINCE_MS / 1000;
  const [invoices, subscriptions, listedRefunds] = await Promise.all([
    readAll(`/v1/invoices?status=paid&created[gte]=${since}&expand[]=data.payments`, paidInvoice),
    readAll("/v1/subscriptions?status=all", stripeSubscription),
    readAll(`/v1/refunds?created[gte]=${since}`, refund),
  ]);

  const invoiceOf = new Map(
    invoices.flatMap((invoice) =>
      invoice.payments.data.map(({ payment }) => [payment.payment_intent ?? "", invoice] as const),
    ),
  );
  const refunds = listedRefunds
    .filter(({ status }) => !NOT_REFUNDED.has(status ?? ""))
    .map((one) => ({
      ...one,
      invoice: one.payment_intent === null ? undefined : invoiceOf.get(one.payment_intent),
    }));
  const isRefunded = ({ id, amount_paid: paid }: PaidInvoice) =>
    paid > 0 &&
    refunds
      .filter(({ invoice }) => invoice?.id === id)
      .reduce((total, { amount }) => total + amount, 0) >= paid;

  const paying = new Map<string, Paid>();
  const changes: RevenueChange[] = [];
  // Stripe lists the newest first.
  for (const invoice of invoices.reverse()) {
    if (isRefunded(invoice)) continue;
    const id = invoice.parent?.subscription_details?.subscription;
    const paidAt = invoice.status_transitions.paid_at;
    const paid = paidFor(invoice, billing);
    if (id === undefined || paidAt === null || paid === null) continue;
    changes.push(...difference(paidAt, paying.get(id), paid));
    paying.set(id, paid);
  }
  for (const { id, status, ended_at: endedAt } of subscriptions) {
    const paid = paying.get(id);
    if (paid === undefined) continue;
    // Nobody collects an unpaid or paused subscription, which has no end of its own.
    const end = endedAt ?? (status === "unpaid" ? Math.min(paid.until, nowSeconds) : null);
    if (end !== null) changes.push(...difference(end, paid));
  }
  return {
    changes: changes.sort((a, b) => a.day.localeCompare(b.day)),
    payments: paymentsOf(invoices, refunds),
  };
}

/** What each Stripe customer pays a month now, in dollars. */
export function monthlyByCustomer(changes: RevenueChange[]): Map<string, number> {
  const cents = new Map<string, number>();
  for (const { customer, plans } of changes) {
    for (const usd of Object.values(plans)) {
      cents.set(customer, (cents.get(customer) ?? 0) + Math.round(usd * 100));
    }
  }
  return new Map([...cents].map(([customer, amount]) => [customer, amount / 100]));
}
