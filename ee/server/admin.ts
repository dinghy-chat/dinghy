// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomBytes } from "node:crypto";
import { desc, sql } from "drizzle-orm";
import type { App } from "../../apps/server/src/app.ts";
import { cloudDay } from "../../apps/server/src/db/schema.ts";
import type { Database } from "../../apps/server/src/db/tenant.ts";
import { workerState } from "../../apps/server/src/metrics.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { customers, totals } from "./admin-data.ts";
import { adminPage } from "./admin-page.ts";

const HISTORY_DAYS = 90;

export function registerAdmin(
  app: App,
  db: Database,
  setup: Setup,
  adminId: string,
  supportId: string | undefined,
) {
  // This is a separate document. Never load the operator app, its extensions or session replay.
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
      db.execute<{
        oldest_due_seconds: number;
        retries_waiting: string;
        failures_5m: string;
        first_sent_p95_seconds: number | null;
      }>(sql`select * from alert_metrics()`),
    ]);
    const nonce = randomBytes(18).toString("base64");
    c.header(
      "content-security-policy",
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    );
    c.header("referrer-policy", "no-referrer");
    c.header("x-robots-tag", "noindex, nofollow");
    return c.html(
      adminPage({
        teams,
        days: days.reverse(),
        tot: totals(teams, now),
        worker,
        alerts: alerts.rows[0],
        now,
        nonce,
      }),
    );
  });
}
