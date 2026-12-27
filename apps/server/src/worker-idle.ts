import { sql } from "drizzle-orm";
import type { Database } from "./db/tenant.ts";

/**
 * An idle loop's wait, which a wake ends early. A wake while the loop works is kept, so the loop
 * looks once more instead of waiting through work that came in during its pass.
 */
export function idleWait(stopping: AbortSignal) {
  let woken = false;
  let end = () => {};
  return {
    wake() {
      woken = true;
      end();
    },
    async wait(ms: number) {
      if (!woken && !stopping.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          end = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      const wasWoken = woken;
      woken = false;
      end = () => {};
      return wasWoken;
    },
  };
}

/** Keep the queue indexes' order. With stale statistics, EXISTS can scan all events. */
export async function pendingFanOut(db: Database) {
  const result = await db.execute<{ alerts: boolean; webhooks: boolean }>(sql`
    select
      (select true from event where needs_alert order by created_at limit 1) is not null as alerts,
      (select true from event where needs_webhook order by created_at limit 1) is not null as webhooks
  `);
  return result.rows[0];
}
