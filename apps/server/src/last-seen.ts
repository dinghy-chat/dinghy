import { and, eq, inArray, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { visitor } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { lockVisitors } from "./journey.ts";

/**
 * Notes the time when a visitor's stream ends, so "last seen" reads the end of the visit, not its
 * first page. A workspace has one write at a time, and the visitors who leave during it share the
 * next. When a proxy restarts, a thousand streams end at once, and a write for each would take the
 * turns that sends and the reconnects wait for.
 */
export function createLastSeen(db: Database, logger: Logger) {
  /** The visitors for the next write of each workspace that has one running. */
  const next = new Map<string, Set<string>>();
  const running = new Set<Promise<void>>();

  const write = async (workspaceId: string, left: Set<string>) => {
    while (left.size > 0) {
      const ids = [...left];
      left.clear();
      try {
        await withWorkspace(db, workspaceId, async (tx) => {
          // UPDATE locks one visitor itself. Lock a batch in ID order to avoid deadlocks.
          if (ids.length > 1) await lockVisitors(tx, workspaceId, ids);
          await tx
            .update(visitor)
            .set({ lastSeenAt: sql`now()` })
            .where(and(eq(visitor.workspaceId, workspaceId), inArray(visitor.id, ids)));
        });
      } catch (err) {
        logger.warn({ err, visitors: ids.length }, "could not note when visitors left");
      }
    }
    next.delete(workspaceId);
  };

  return {
    left(workspaceId: string, visitorId: string): void {
      const waiting = next.get(workspaceId);
      if (waiting !== undefined) {
        waiting.add(visitorId);
        return;
      }
      const left = new Set([visitorId]);
      next.set(workspaceId, left);
      const job = write(workspaceId, left).finally(() => running.delete(job));
      running.add(job);
    },

    /** Waits for the writes still to come. A stop calls it before it closes the database. */
    async settled(): Promise<void> {
      await Promise.all(running);
    },
  };
}

export type LastSeen = ReturnType<typeof createLastSeen>;
