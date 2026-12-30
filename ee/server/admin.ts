// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { desc, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { App } from "../../apps/server/src/app.ts";
import { cloudDay } from "../../apps/server/src/db/schema.ts";
import type { Database } from "../../apps/server/src/db/tenant.ts";
import { workerState } from "../../apps/server/src/metrics.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { customers, totals } from "./admin-data.ts";
import type { Alerts, CloudReport } from "./admin-report.ts";
import type { BillingKeys } from "./billing.ts";
import { monthlyByCustomer, readRevenue } from "./revenue.ts";

const HISTORY_DAYS = 90;

export function registerAdmin(
  app: App,
  {
    db,
    logger,
    setup,
    adminId,
    supportId,
    billing,
  }: {
    db: Database;
    logger: Logger;
    setup: Setup;
    adminId: string;
    supportId: string | undefined;
    /** Without it nobody can pay, so there is no revenue. */
    billing: BillingKeys | undefined;
  },
) {
  app.get("/v1/operator/cloud-admin", async (c) => {
    if (
      c.get("operatorId") !== adminId ||
      c.get("twoFactor") !== "on" ||
      c.req.header("authorization") !== undefined
    )
      return c.notFound();
    const now = new Date();
    const [listed, days, worker, alerts, revenue] = await Promise.all([
      customers(db, supportId, now, setup),
      db.select().from(cloudDay).orderBy(desc(cloudDay.day)).limit(HISTORY_DAYS),
      workerState(db),
      db.execute<Alerts & Record<string, unknown>>(sql`select * from alert_metrics()`),
      billing === undefined
        ? { changes: [], payments: [] }
        : // The rest of the report does not need Stripe.
          readRevenue(billing, now).catch((err: unknown) => {
            logger.warn({ err }, "reading revenue from Stripe failed");
            return null;
          }),
    ]);
    const monthly = revenue && monthlyByCustomer(revenue.changes);
    const teams = listed.map((team) => ({
      ...team,
      price: monthly && (monthly.get(team.stripe ?? "") ?? 0),
    }));
    const report: CloudReport = {
      at: now,
      teams,
      days: days.reverse(),
      now: totals(teams, now),
      revenue,
      worker,
      alerts: alerts.rows[0] ?? null,
    };
    return c.json(report);
  });
}
