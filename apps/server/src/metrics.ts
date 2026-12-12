import { sql } from "drizzle-orm";
import type { Logger } from "pino";
import { Counter, collectDefaultMetrics, Gauge, Histogram, Registry } from "prom-client";
import { workerHeartbeat } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { MINUTE_MS } from "./time.ts";

/** Records that a pass finished. Every worker instance writes the same row. */
export async function recordHeartbeat(db: Database): Promise<void> {
  const passedAt = new Date();
  await db
    .insert(workerHeartbeat)
    .values({ passedAt })
    .onConflictDoUpdate({ target: workerHeartbeat.id, set: { passedAt } });
}

/** When any worker last finished a pass, or null if none ever did. */
async function lastWorkerPass(db: Database): Promise<Date | null> {
  const [row] = await db.select({ passedAt: workerHeartbeat.passedAt }).from(workerHeartbeat);
  return row?.passedAt ?? null;
}

/** A worker records a pass every 30 seconds at most, and one pass rarely takes a minute. */
const WORKER_STALE_MS = 5 * MINUTE_MS;

/** Whether the worker's passes still finish: `none` until a worker first runs. */
export async function workerState(db: Database): Promise<"ok" | "stale" | "none" | "unknown"> {
  try {
    const at = await lastWorkerPass(db);
    if (at === null) return "none";
    return Date.now() - at.getTime() <= WORKER_STALE_MS ? "ok" : "stale";
  } catch {
    return "unknown";
  }
}

const ALERT_GAUGES = {
  oldest_event_seconds: "Age of the oldest event waiting for alert recipients, or zero.",
  oldest_due_seconds: "How long the oldest unclaimed alert has been due, or zero.",
  retries_waiting: "Unfinished alerts awaiting another attempt, including expired claims.",
  retried_5m: "Deliveries completed in the last five minutes after more than one attempt.",
  failures_5m: "Deliveries that failed permanently in the last five minutes.",
  messages_claimed: "Sampled visitor messages with a first operator alert claim.",
  messages_sent: "Sampled visitor messages with a successful operator alert.",
  first_claim_p95_seconds: "P95 from visitor message creation to the first operator alert claim.",
  first_sent_p95_seconds:
    "P95 from visitor message creation to the first successful operator delivery.",
};

export function createMetrics(db: Database, logger: Logger) {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const requests = new Counter({
    name: "dinghy_http_requests_total",
    help: "HTTP requests by method, route and status.",
    labelNames: ["method", "route", "status"],
    registers: [registry],
  });
  const duration = new Histogram({
    name: "dinghy_http_request_duration_seconds",
    help: "HTTP request duration by method and route.",
    labelNames: ["method", "route"],
    registers: [registry],
  });

  new Gauge({
    name: "dinghy_worker_last_pass_timestamp_seconds",
    help: "When a worker last finished a pass, over every worker instance.",
    registers: [registry],
    async collect() {
      const at = await lastWorkerPass(db).catch(() => null);
      if (at !== null) this.set(at.getTime() / 1000);
    },
  });

  const alerts = Object.entries(ALERT_GAUGES).map(([field, help]) => ({
    field,
    gauge: new Gauge({ name: `dinghy_alert_${field}`, help, registers: [registry] }),
  }));

  // One snapshot per authenticated scrape, even when web and worker run separately.
  async function collectAlerts() {
    const result = await db
      .execute<Record<string, string | number | null>>(sql`select * from alert_metrics()`)
      .catch((err) => {
        logger.warn({ err }, "could not collect alert metrics");
        return null;
      });
    const row = result?.rows[0];
    for (const { field, gauge } of alerts) {
      // No sample or a database outage must not look like instant delivery.
      gauge.set(Number(row?.[field] ?? Number.NaN));
    }
  }

  return { requests, duration, registry, collectAlerts };
}
