// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "vitest";
import type { RevenueChange } from "../server/admin-report.ts";
import { usd } from "./cloud-parts.tsx";
import { receivedSince, revenueDays, scaleTop, totalUsd } from "./cloud-revenue.ts";

test("each day has what every plan earns a month, and the changes of that day", () => {
  const changes: RevenueChange[] = [
    { day: "2026-10-01", customer: "early", plan: "cloud", plans: { cloud: 9 } },
    { day: "2026-12-01", customer: "gone", plan: "cloud", plans: { cloud: 7.6 } },
    { day: "2026-12-08", customer: "gone", plan: "cloud", plans: { cloud: -7.6 } },
    { day: "2026-12-09", customer: "early", plan: "plus", plans: { cloud: -9, plus: 19 } },
  ];
  const days = revenueDays(changes, "2026-12-10", 4);
  expect(days.map(({ day, plans }) => [day, plans.cloud, plans.plus, totalUsd(plans)])).toEqual([
    ["2026-12-07", 16.6, 0, 16.6],
    ["2026-12-08", 9, 0, 9],
    ["2026-12-09", 0, 19, 19],
    ["2026-12-10", 0, 19, 19],
  ]);
  expect(days.map((day) => day.changes.map(({ customer, plans }) => [customer, totalUsd(plans)]))) //
    .toEqual([[], [["gone", -7.6]], [["early", 10]], []]);
});

test("the money received in a period is what was paid in it less what was refunded in it", () => {
  const payments = [
    { day: "2026-11-23", usd: 9 },
    { day: "2026-11-30", usd: 7.6 },
    { day: "2026-12-01", usd: -9 },
  ];
  expect(receivedSince(payments, "2026-11-01")).toEqual({ net: 7.6, refunded: 9 });
  expect(receivedSince(payments, "2026-11-30")).toEqual({ net: -1.4, refunded: 9 });
});

test("an amount shows its cents only when it has some", () => {
  expect([0, 9, -9, 7.5, 1234.05].map(usd)).toEqual(["$0", "$9", "−$9", "$7.50", "$1,234.05"]);
});

test("a scale ends just above the highest value, on an even number", () => {
  expect([0, 9, 18, 76, 100, 345, 1234].map(scaleTop)).toEqual([10, 10, 20, 80, 100, 360, 1400]);
});
