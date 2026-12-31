// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { z } from "@hono/zod-openapi";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import type { Logger } from "pino";
import type { App, AppEnv } from "../../apps/server/src/app.ts";
import { cloudDay, operator } from "../../apps/server/src/db/schema.ts";
import { type Database, operatorWorkspaces } from "../../apps/server/src/db/tenant.ts";
import { workerState } from "../../apps/server/src/metrics.ts";
import type { Setup } from "../../apps/server/src/setup.ts";
import { customers, totals } from "./admin-data.ts";
import type { Alerts, CloudPerson, CloudReport } from "./admin-report.ts";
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
  const isAdmin = (c: Context<AppEnv>) =>
    c.get("operatorId") === adminId &&
    c.get("twoFactor") === "on" &&
    c.req.header("authorization") === undefined;
  // One person by the ID that PostHog has. The report below never lists people.
  app.get("/v1/operator/cloud-admin/people/:id", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!isAdmin(c) || !id.success) return c.notFound();
    const [found] = await db
      .select({ name: operator.name, email: operator.email })
      .from(operator)
      .where(and(eq(operator.id, id.data), isNull(operator.deletedAt)));
    const person: CloudPerson | null = found
      ? {
          ...found,
          workspaceIds: (await operatorWorkspaces(db, id.data)).map((one) => one.workspaceId),
        }
      : null;
    return c.json({ person });
  });
  app.get("/v1/operator/cloud-admin", async (c) => {
    if (!isAdmin(c)) return c.notFound();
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
