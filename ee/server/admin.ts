// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { desc, sql } from "drizzle-orm";
import type { App } from "../../apps/server/src/app.ts";
import { cloudDay } from "../../apps/server/src/db/schema.ts";
import type { Database } from "../../apps/server/src/db/tenant.ts";
import { workerState } from "../../apps/server/src/metrics.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { customers, totals } from "./admin-data.ts";
import type { Alerts, CloudReport } from "./admin-report.ts";

const HISTORY_DAYS = 90;

export function registerAdmin(
  app: App,
  db: Database,
  setup: Setup,
  adminId: string,
  supportId: string | undefined,
) {
  app.get("/v1/operator/cloud-admin", async (c) => {
    if (
      c.get("operatorId") !== adminId ||
      c.get("twoFactor") !== "on" ||
      c.req.header("authorization") !== undefined
    )
      return c.notFound();
    const now = new Date();
    const [teams, days, worker, alerts] = await Promise.all([
      customers(db, supportId, now, setup),
      db.select().from(cloudDay).orderBy(desc(cloudDay.day)).limit(HISTORY_DAYS),
      workerState(db),
      db.execute<Alerts & Record<string, unknown>>(sql`select * from alert_metrics()`),
    ]);
    const report: CloudReport = {
      at: now,
      teams,
      days: days.reverse(),
      now: totals(teams, now),
      worker,
      alerts: alerts.rows[0] ?? null,
    };
    return c.json(report);
  });
}
