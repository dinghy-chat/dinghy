// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "vitest";
import { type Payer, revenueChanges, revenueDays, scaleTop } from "./cloud-revenue.ts";

const AT = "2026-12-10T12:00:00.000Z";
const payer = (id: string, more: Partial<Payer>): Payer => ({
  id,
  name: id,
  plan: "cloud",
  paying: true,
  paidAt: null,
  readOnlyAt: null,
  currentPeriodEnd: "2027-01-01T00:00:00.000Z",
  ...more,
});

test("each day has the plans that were paid for, and who started or stopped", () => {
  const changes = revenueChanges(
    [
      payer("unpaid", { paying: false }),
      payer("early", { paidAt: "2026-10-01T08:00:00.000Z" }),
      payer("new", { plan: "business", paidAt: "2026-12-09T23:59:00.000Z" }),
      payer("gone", {
        plan: "plus",
        paying: false,
        paidAt: "2026-12-01T08:00:00.000Z",
        readOnlyAt: "2026-12-08T08:00:00.000Z",
      }),
    ],
    AT,
  );
  const days = revenueDays(changes, "2026-12-10", 4);
  expect(days.map(({ day, plans }) => [day, plans.cloud, plans.plus, plans.business])).toEqual([
    ["2026-12-07", 9, 19, 0],
    ["2026-12-08", 9, 0, 0],
    ["2026-12-09", 9, 0, 39],
    ["2026-12-10", 9, 0, 39],
  ]);
  expect(days.map((day) => day.changes.map(({ id, usd }) => [id, usd]))).toEqual([
    [],
    [["gone", -19]],
    [["new", 39]],
    [],
  ]);
});

test("a subscription cancelled at once stops today, not at the end of its period", () => {
  const changes = revenueChanges(
    [payer("gone", { paying: false, paidAt: "2026-12-01T08:00:00.000Z" })],
    AT,
  );
  expect(changes.map(({ day, usd }) => [day, usd])).toEqual([
    ["2026-12-01", 9],
    ["2026-12-10", -9],
  ]);
});

test("a scale ends just above the highest value, on an even number", () => {
  expect([0, 9, 18, 76, 100, 345, 1234].map(scaleTop)).toEqual([10, 10, 20, 80, 100, 360, 1400]);
});
