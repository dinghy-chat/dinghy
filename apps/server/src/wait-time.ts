import { hoursState } from "../../../packages/widget/src/hours.ts";
import { readBusinessHours, type SavedHours } from "./business-hours.ts";
import type { Transaction } from "./db/tenant.ts";
import { alertedWait } from "./inbox-queries.ts";
import { MINUTE_MS } from "./time.ts";

/**
 * When to alert about a wait: now, or the later time at which it lasts long enough. While the
 * business hours are on, only the time inside them counts, and the alert goes out during them, so
 * the night's messages do not all alert at 9:00. Null for hours that never open.
 */
export function alertTime(
  hours: SavedHours | undefined,
  wait: { startedAt: Date; minutes: number },
  now: number,
): number | null {
  let left = wait.minutes * MINUTE_MS;
  let at = wait.startedAt.getTime();
  if (!hours?.enabled) return Math.max(now, at + left);
  for (;;) {
    const state = hoursState(hours, at);
    if (state.open) {
      const openFor = (state.closesAt?.getTime() ?? Number.POSITIVE_INFINITY) - at;
      // Past the wait and still open: now, or the end of the wait.
      const due = Math.max(now, at + left);
      if (openFor > due - at) return due;
      left = Math.max(0, left - openFor);
      at += openFor;
    } else {
      if (state.reopensAt === null) return null;
      at = state.reopensAt.getTime();
    }
  }
}

/**
 * When an alert that waited to be sent may go out, or null when it no longer should. A send can come
 * long after the alert was made, and by then the team may have answered, closed for the day or
 * chosen a longer wait.
 */
export async function waitAlertTime(
  tx: Transaction,
  alert: { workspaceId: string; conversationId: string; messageId: string },
  now: number,
): Promise<number | null> {
  const wait = await alertedWait(tx, alert);
  return wait && alertTime(await readBusinessHours(tx, alert.workspaceId), wait, now);
}
