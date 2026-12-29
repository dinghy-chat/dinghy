// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { PLAN_IDS, PLANS, type Plan } from "../plans.ts";

const DAY_MS = 86_400_000;

/** What the history needs of a customer. */
export interface Payer {
  id: string;
  name: string;
  plan: Plan | null;
  paying: boolean;
  paidAt: string | null;
  readOnlyAt: string | null;
  currentPeriodEnd: string | null;
}

/** A customer who started or stopped paying. The amount is a month's, below zero for a stop. */
export interface RevenueChange {
  /** In UTC, as "2026-11-08". */
  day: string;
  id: string;
  name: string;
  plan: Plan;
  usd: number;
}

export interface RevenueDay {
  day: string;
  plans: Record<Plan, number>;
  changes: RevenueChange[];
}

const dayOf = (moment: string) => moment.slice(0, 10);

/**
 * Every start and stop, oldest first, from the dates the customers have now. The saved daily totals
 * begin with the release that added them and have no plans, so the charts read these instead.
 */
export function revenueChanges(teams: Payer[], at: string): RevenueChange[] {
  return teams
    .flatMap(({ id, name, plan: chosen, paying, paidAt, readOnlyAt, currentPeriodEnd }) => {
      if (paidAt === null) return [];
      const plan = chosen ?? "cloud";
      const usd = PLANS[plan].monthlyUsd;
      const started = { day: dayOf(paidAt), id, name, plan, usd };
      if (paying) return [started];
      const ended = readOnlyAt ?? currentPeriodEnd ?? at;
      // A subscription cancelled at once ends before its period does.
      return [started, { ...started, day: dayOf(ended < at ? ended : at), usd: -usd }];
    })
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** The monthly revenue of each plan at the end of each day, up to `today`. */
export function revenueDays(changes: RevenueChange[], today: string, count: number): RevenueDay[] {
  const plans = Object.fromEntries(PLAN_IDS.map((id) => [id, 0])) as Record<Plan, number>;
  let next = 0;
  return Array.from({ length: count }, (_, index) => {
    const day = dayOf(new Date(Date.parse(today) - (count - 1 - index) * DAY_MS).toISOString());
    const onDay: RevenueChange[] = [];
    for (let change = changes[next]; change && change.day <= day; change = changes[++next]) {
      plans[change.plan] += change.usd;
      if (change.day === day) onDay.push(change);
    }
    return { day, plans: { ...plans }, changes: onDay };
  });
}

/** The top of a scale whose middle is a whole number too. */
export function scaleTop(most: number): number {
  const step = Math.max(10, 10 ** Math.floor(Math.log10(Math.max(1, most))) / 5);
  return Math.max(1, Math.ceil(most / step)) * step;
}
