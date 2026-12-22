import { eq, sql } from "drizzle-orm";
import { isOpenAt } from "../../../packages/widget/src/hours.ts";
import {
  type AssignedBase,
  alertReach,
  type Channels,
  type DeliveryRow,
  insertDeliveries,
  wantsAlert,
} from "./alerts.ts";
import { readAutomations } from "./automations.ts";
import { readBusinessHours } from "./business-hours.ts";
import { automation } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { longWaits } from "./inbox-queries.ts";
import { MINUTE_MS } from "./time.ts";

/** One pass alerts about this many chats of a workspace, and the next one about the rest. */
export const WAITS_PER_PASS = 100;

/**
 * Whether the team had the whole wait to answer in. Hours that just opened start the wait again, so
 * the night's messages do not all alert at 9:00.
 */
async function wasOpenFor(tx: Transaction, workspaceId: string, minutes: number, now: number) {
  const hours = await readBusinessHours(tx, workspaceId);
  if (hours === undefined || !hours.enabled) return true;
  return isOpenAt(hours, now) && isOpenAt(hours, now - minutes * MINUTE_MS);
}

/** Adds one alert per member and chat, for each chat of the workspace that waited too long. */
async function alertWorkspace(
  tx: Transaction,
  channels: Channels,
  workspaceId: string,
  now: number,
): Promise<number> {
  const { waitAlertMinutes: minutes } = await readAutomations(tx, workspaceId);
  if (minutes === null || !(await wasOpenFor(tx, workspaceId, minutes, now))) return 0;
  const members = (await alertReach(tx, channels, workspaceId, undefined)).filter(
    ({ push, email, scope, isPaused }) => (push || email) && !isPaused && scope !== "mentions",
  );
  if (members.length === 0) return 0;
  // Waits that alert nobody stay out of the pass, or they would fill each one and hide the rest.
  const assignees = members.some(({ scope }) => scope === "all")
    ? undefined
    : members.map(({ operatorId }) => operatorId);
  const since = sql`(select ${automation.waitAlertSince} from ${automation} where ${eq(automation.workspaceId, workspaceId)})`;
  const waits: AssignedBase[] = (
    await longWaits(tx, workspaceId, { minutes, since, assignees, limit: WAITS_PER_PASS })
  ).map((wait) => ({ workspaceId, ...wait }));
  const rows = waits.flatMap(({ assignee, ...base }) =>
    members
      .filter((member) => wantsAlert(member, assignee))
      .flatMap(({ operatorId, push, email }): DeliveryRow[] => [
        ...(push ? [{ ...base, operatorId, channel: "wait_push" as const }] : []),
        ...(email ? [{ ...base, operatorId, channel: "wait_email" as const }] : []),
      ]),
  );
  await insertDeliveries(tx, rows);
  return rows.length;
}

/**
 * Alerts each team that asked for it about the visitors who wait too long for a reply, once per
 * wait. The worker calls it each minute. Returns how many alerts it made.
 */
export async function alertLongWaits(
  db: Database,
  channels: Channels,
  now = Date.now(),
): Promise<number> {
  const asked = await db.execute<{ workspace_id: string }>(
    sql`SELECT workspace_id FROM workspaces_with_wait_alerts()`,
  );
  let made = 0;
  for (const { workspace_id: workspaceId } of asked.rows) {
    made += await withWorkspace(db, workspaceId, (tx) =>
      alertWorkspace(tx, channels, workspaceId, now),
    );
  }
  return made;
}
