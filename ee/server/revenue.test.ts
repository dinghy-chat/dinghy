// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, onTestFinished, test } from "vitest";
import { monthlyByCustomer, readRevenue } from "./revenue.ts";
import { invoiceLine, listedSubscription, paidInvoice, refundOf } from "./test/fake-account.ts";
import { LARGER_PRICES, STRIPE_PRICE_ID, startFakeStripe } from "./test/fake-stripe.ts";

const NOW = new Date("2026-12-10T12:00:00Z");
const on = (day: string) => new Date(`2026-${day}T08:00:00Z`);

async function start() {
  const stripe = await startFakeStripe();
  onTestFinished(() => stripe.stop());
  const billing = { ...stripe.billing, planChanges: { prices: LARGER_PRICES, portalId: "bpc" } };
  return {
    ...stripe.account,
    read: async () =>
      (await readRevenue(billing, NOW)).changes.map(({ day, customer, plan, plans }) => [
        day,
        customer,
        plan,
        plans,
      ]),
    monthly: async () => monthlyByCustomer((await readRevenue(billing, NOW)).changes),
    payments: async () =>
      (await readRevenue(billing, NOW)).payments.map(({ day, usd }) => [day, usd]),
  };
}

test("a refund takes its money back before tax, and a full one takes the month out of the revenue", async () => {
  const { invoices, subscriptions, refunds, read, payments } = await start();
  const taxed = { taxes: [{ amount: 207, tax_behavior: "exclusive" }] };
  const whole = paidInvoice("sub_whole", on("11-23"), invoiceLine(STRIPE_PRICE_ID, 900, taxed));
  const part = paidInvoice("sub_part", on("11-24"), invoiceLine(LARGER_PRICES.plus, 1900));
  const free = paidInvoice("sub_free", on("11-25"), invoiceLine(STRIPE_PRICE_ID, 0));
  invoices.push(whole, part, free);
  subscriptions.push(
    listedSubscription("sub_whole", { status: "canceled", endedAt: on("11-24") }),
    listedSubscription("sub_part"),
    listedSubscription("sub_free"),
  );
  refunds.push(
    refundOf(whole, on("11-26")),
    refundOf(part, on("11-27"), { amount: 500 }),
    refundOf(part, on("11-28"), { status: "failed" }),
  );
  expect(await read()).toEqual([["2026-11-24", "cus_part", "plus", { plus: 19 }]]);
  expect((await payments()).sort()).toEqual([
    ["2026-11-23", 9],
    ["2026-11-24", 19],
    ["2026-11-26", -9],
    ["2026-11-27", -5],
  ]);
});

test("a month counts after discounts and before tax, from its payment until the subscription ends", async () => {
  const { invoices, subscriptions, read, monthly } = await start();
  invoices.push(
    paidInvoice("sub_gone", on("11-01"), invoiceLine(STRIPE_PRICE_ID, 900)),
    // An added tax is not in the line's amount. An included one is.
    paidInvoice(
      "sub_taxed",
      on("11-02"),
      invoiceLine(STRIPE_PRICE_ID, 900, {
        taxes: [
          { amount: 207, tax_behavior: "exclusive" },
          { amount: 150, tax_behavior: "inclusive" },
        ],
      }),
    ),
    paidInvoice("sub_free", on("11-03"), invoiceLine(STRIPE_PRICE_ID, 900, { discount: 900 })),
    // A renewal is no change, though it comes hours after the last month ended.
    paidInvoice("sub_taxed", on("12-02"), invoiceLine(STRIPE_PRICE_ID, 750)),
    paidInvoice("sub_free", on("12-03"), invoiceLine(STRIPE_PRICE_ID, 900)),
  );
  subscriptions.push(
    listedSubscription("sub_gone", { status: "canceled", endedAt: on("11-20") }),
    listedSubscription("sub_taxed"),
    listedSubscription("sub_free"),
  );
  expect(await read()).toEqual([
    ["2026-11-01", "cus_gone", "cloud", { cloud: 9 }],
    ["2026-11-02", "cus_taxed", "cloud", { cloud: 7.5 }],
    ["2026-11-20", "cus_gone", "cloud", { cloud: -9 }],
    // The discount ended.
    ["2026-12-03", "cus_free", "cloud", { cloud: 9 }],
  ]);
  expect(Object.fromEntries(await monthly())).toEqual({
    cus_gone: 0,
    cus_taxed: 7.5,
    cus_free: 9,
  });
});

test("a plan change in the middle of a month counts at the new plan's full month", async () => {
  const { invoices, subscriptions, read } = await start();
  invoices.push(
    paidInvoice("sub_up", on("11-20"), invoiceLine(STRIPE_PRICE_ID, 900)),
    paidInvoice(
      "sub_up",
      on("12-01"),
      invoiceLine(STRIPE_PRICE_ID, -570, { isPart: true }),
      invoiceLine(LARGER_PRICES.plus, 1203, { isPart: true }),
    ),
  );
  subscriptions.push(listedSubscription("sub_up"));
  expect(await read()).toEqual([
    ["2026-11-20", "cus_up", "cloud", { cloud: 9 }],
    ["2026-12-01", "cus_up", "plus", { cloud: -9, plus: 19 }],
  ]);
});

test("a late payment still counts, and a subscription that nobody collects stops with its paid time", async () => {
  const { invoices, subscriptions, read } = await start();
  invoices.push(
    paidInvoice("sub_late", on("11-05"), invoiceLine(STRIPE_PRICE_ID, 900)),
    paidInvoice("sub_unpaid", on("11-05"), invoiceLine(LARGER_PRICES.business, 3900)),
  );
  subscriptions.push(
    listedSubscription("sub_late", { status: "past_due" }),
    listedSubscription("sub_unpaid", { status: "unpaid" }),
  );
  expect(await read()).toEqual([
    ["2026-11-05", "cus_late", "cloud", { cloud: 9 }],
    ["2026-11-05", "cus_unpaid", "business", { business: 39 }],
    ["2026-12-05", "cus_unpaid", "business", { business: -39 }],
  ]);
});

test("reads every page of the lists", async () => {
  const { invoices, subscriptions, monthly } = await start();
  for (let index = 0; index < 201; index++) {
    invoices.push(paidInvoice(`sub_${index}`, on("11-05"), invoiceLine(STRIPE_PRICE_ID, 900)));
    subscriptions.push(listedSubscription(`sub_${index}`));
  }
  expect((await monthly()).size).toBe(201);
});
