import { hoursState, isOpenAt } from "../../../packages/widget/src/hours.ts";
import { readBusinessHours } from "./business-hours.ts";
import type { Transaction } from "./db/tenant.ts";
import { alertedWait } from "./inbox-queries.ts";
import { MINUTE_MS } from "./time.ts";

/**
 * When the team has had the whole wait to answer in, which is now when it has. Hours that just
 * opened start the wait again, so the night's messages do not all alert at 9:00. Null for hours that
 * never open.
 */
export async function teamHadTime(
  tx: Transaction,
  workspaceId: string,
  minutes: number,
  now: number,
): Promise<number | null> {
  const hours = await readBusinessHours(tx, workspaceId);
  if (hours === undefined || !hours.enabled) return now;
  const wait = minutes * MINUTE_MS;
  const closedAt = [now, now - wait].find((at) => !isOpenAt(hours, at));
  if (closedAt === undefined) return now;
  const state = hoursState(hours, closedAt);
  return state.open || state.reopensAt === null ? null : state.reopensAt.getTime() + wait;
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
  if (wait === null) return null;
  const due = wait.startedAt.getTime() + wait.minutes * MINUTE_MS;
  return due > now ? due : teamHadTime(tx, alert.workspaceId, wait.minutes, now);
}
