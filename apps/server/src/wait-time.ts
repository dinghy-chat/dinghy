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
  while (left > 0) {
    const state = hoursState(hours, at);
    const next = state.open ? state.closesAt : state.reopensAt;
    if (state.open) {
      const counted = Math.min(left, next === null ? left : next.getTime() - at);
      left -= counted;
      at += counted;
    } else {
      if (next === null) return null;
      at = next.getTime();
    }
  }
  const due = Math.max(now, at);
  const state = hoursState(hours, due);
  return state.open ? due : (state.reopensAt?.getTime() ?? null);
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
