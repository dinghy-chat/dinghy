// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { PLAN_IDS, type Plan } from "../plans.ts";
import type { Payment, RevenueChange } from "../server/admin-report.ts";

const DAY_MS = 86_400_000;

export interface RevenueDay {
  /** In UTC, as "2026-11-08". */
  day: string;
  plans: Record<Plan, number>;
  changes: RevenueChange[];
}

/** Dollars to the cent, without the rounding errors that a sum leaves. */
const toCents = (usd: number) => Math.round(usd * 100) / 100;

/** The dollars of some plans together, or of all of them. */
export function totalUsd(
  amounts: Partial<Record<Plan, number>>,
  plans: readonly Plan[] = PLAN_IDS,
): number {
  return toCents(plans.reduce((total, id) => total + (amounts[id] ?? 0), 0));
}

/** The monthly revenue of each plan at the end of each day, up to `today`. */
export function revenueDays(changes: RevenueChange[], today: string, count: number): RevenueDay[] {
  const plans = Object.fromEntries(PLAN_IDS.map((id) => [id, 0])) as Record<Plan, number>;
  let next = 0;
  return Array.from({ length: count }, (_, index) => {
    const at = Date.parse(today) - (count - 1 - index) * DAY_MS;
    const day = new Date(at).toISOString().slice(0, 10);
    const onDay: RevenueChange[] = [];
    for (let change = changes[next]; change && change.day <= day; change = changes[++next]) {
      for (const id of PLAN_IDS) plans[id] = toCents(plans[id] + (change.plans[id] ?? 0));
      if (change.day === day) onDay.push(change);
    }
    return { day, plans: { ...plans }, changes: onDay };
  });
}

/** The money customers paid since a day after refunds, and the refunds alone. */
export function receivedSince(payments: Payment[], from: string) {
  const amounts = payments.filter(({ day }) => day >= from).map(({ usd }) => usd);
  const sum = (some: number[]) => toCents(some.reduce((total, usd) => total + usd, 0));
  return { net: sum(amounts), refunded: -sum(amounts.filter((usd) => usd < 0)) };
}

/** The top of a scale whose middle is a whole number too. */
export function scaleTop(most: number): number {
  const step = Math.max(10, 10 ** Math.floor(Math.log10(Math.max(1, most))) / 5);
  return Math.max(1, Math.ceil(most / step)) * step;
}
