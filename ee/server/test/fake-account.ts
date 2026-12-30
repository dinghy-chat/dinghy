// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// The rows of Stripe's lists for the whole account, which the fake Stripe answers. Amounts are in
// cents.

const seconds = (at: Date) => Math.floor(at.getTime() / 1000);
const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

export function invoiceLine(
  price: string,
  amount: number,
  { discount = 0, taxes = [] as { amount: number; tax_behavior: string }[], isPart = false } = {},
) {
  return {
    amount,
    discount_amounts: [{ amount: discount, discount: "di_1" }],
    taxes,
    pricing: { price_details: { price } },
    parent: { subscription_item_details: { proration: isPart } },
  };
}

/** A paid invoice for a month from its payment. */
export function paidInvoice(
  subscription: string,
  paidAt: Date,
  ...lines: ReturnType<typeof invoiceLine>[]
) {
  const start = seconds(paidAt);
  const period = { start, end: start + 30 * 86_400 };
  const tax = (behavior: string) =>
    sum(
      lines
        .flatMap(({ taxes }) => taxes)
        .filter((one) => one.tax_behavior === behavior)
        .map(({ amount }) => amount),
    );
  const charged = sum(
    lines.map((line) => line.amount - sum(line.discount_amounts.map(({ amount }) => amount))),
  );
  const total = charged + tax("exclusive");
  return {
    id: `in_${subscription}_${start}`,
    customer: subscription.replace("sub_", "cus_"),
    created: start,
    status_transitions: { paid_at: start },
    lines: { data: lines.map((line) => ({ ...line, period })) },
    total,
    total_excluding_tax: charged - tax("inclusive"),
    amount_paid: total,
    payments: {
      data: total === 0 ? [] : [{ payment: { payment_intent: `pi_${subscription}_${start}` } }],
    },
    parent: { subscription_details: { subscription } },
  };
}

/** A refund of an invoice, whole unless `amount` says less. */
export function refundOf(
  invoice: ReturnType<typeof paidInvoice>,
  at: Date,
  { amount = invoice.amount_paid, status = "succeeded" } = {},
) {
  return {
    id: `re_${invoice.id}_${status}`,
    created: seconds(at),
    amount,
    status,
    payment_intent: invoice.payments.data[0]?.payment.payment_intent ?? null,
  };
}

export function listedSubscription(
  id: string,
  { status = "active", endedAt }: { status?: string; endedAt?: Date } = {},
) {
  return {
    id,
    customer: id.replace("sub_", "cus_"),
    status,
    ended_at: endedAt === undefined ? null : seconds(endedAt),
  };
}
