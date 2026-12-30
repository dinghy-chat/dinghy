// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { invite, lifecycleEmail, subscription } from "../../apps/server/src/db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { countedConversation } from "../../apps/server/src/messages.ts";
import { PLANS } from "../plans.ts";
import type { QueuedEmail } from "./lifecycle.ts";
import { BYTES_PER_GB, seatsTaken, storedBytes, workspacePlan } from "./limits.ts";

const CHECK_INTERVAL_MS = 12 * 60 * 60_000;
const STORAGE_WARNING = 0.9;

export async function usage(tx: Transaction, id: string, now: Date) {
  const limits = await workspacePlan(tx, id);
  const seats = await seatsTaken(tx, id, now);
  const used = (await storedBytes(tx, id)) / BYTES_PER_GB;
  return {
    used,
    storageGB: limits.storageGB,
    seatWarning: seats === limits.operators - 1,
    storageWarning: used >= limits.storageGB * STORAGE_WARNING,
  };
}

// Require a week of regular traffic before treating two missing days as an installation problem.
// Other sites must still be reporting traffic. Never infer an outage from the welcome visitor.
export async function inactivity(tx: Transaction, id: string, now: Date) {
  const at = sql`${now.toISOString()}::timestamptz`;
  const {
    rows: [result],
  } = await tx.execute<{ lost: boolean; quiet: boolean }>(sql`
 with traffic as (
  select max(hour) as last_hour, count(distinct date_trunc('day',hour)) as days, sum(visits) as visits
  from site_hour where workspace_id=${id} and hour >= ${at} - interval '10 days' and visits>0
 ), chats as (
  select max(c.created_at) as latest, count(distinct date_trunc('day',c.created_at)) as days
  from conversation c where c.workspace_id=${id} and c.created_at >= ${at} - interval '28 days'
   and ${countedConversation(sql`c`)} and exists (select 1 from message m
    where m.workspace_id=${id} and m.conversation_id=c.id and m.author_visitor_id is not null)
 )
 select days>=6 and visits>=100 and last_hour between ${at}-interval '3 days' and ${at}-interval '2 days'
   and exists (select 1 from widget_site_seen s join workspace w on w.id=s.workspace_id
    where s.workspace_id=${id} and s.last_seen_at >= ${at}-interval '3 days' and
    (not (s.origin=any(w.allowed_origins)) or exists(select 1 from widget_settings ws
     where ws.workspace_id=${id} and ws.customized_at>=s.last_seen_at-interval '1 hour')))
   and not exists (select 1 from widget_site_seen s where s.workspace_id=${id} and s.last_seen_at > ${at}-interval '2 days')
   and site_traffic_reported_since(${at}-interval '3 hours')
   as lost,
   last_hour>${at}-interval '1 day' and visits>=100 and (select days>=7 and latest between
    ${at}-interval '15 days' and ${at}-interval '14 days' from chats)
   and not exists (select 1 from message m where m.workspace_id=${id} and m.created_at>${at}-interval '14 days' and m.kind in ('text','image','file')) as quiet
 from traffic`);
  return result;
}

export async function expiringInvites(tx: Transaction, id: string, now: Date, target?: string) {
  const tomorrow = new Date(now);
  tomorrow.setUTCHours(24, 0, 0, 0);
  const dayAfter = new Date(tomorrow);
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
  return tx
    .select({
      id: invite.id,
      email: invite.email,
      createdBy: invite.createdBy,
      expiresAt: invite.expiresAt,
    })
    .from(invite)
    .where(
      and(
        eq(invite.workspaceId, id),
        target ? eq(invite.id, target) : undefined,
        eq(invite.mailed, true),
        isNull(invite.usedAt),
        isNull(invite.revokedAt),
        gte(invite.expiresAt, tomorrow),
        lt(invite.expiresAt, dayAfter),
      ),
    )
    .orderBy(invite.expiresAt, invite.id)
    .limit(PLANS.business.operators);
}

/** Claim a bounded batch. Record each crossing and its email in the same workspace transaction. */
export async function checkUsage(db: Database, now: Date, batch: number, logger: Logger) {
  const rows = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: subscription.workspaceId })
      .from(subscription)
      .where(
        sql`status in ('active','trialing') and read_only_at is null and not cancel_at_period_end and next_usage_check<=${now.toISOString()}::timestamptz`,
      )
      .orderBy(subscription.nextUsageCheck)
      .limit(batch)
      .for("update", { skipLocked: true });
    if (due.length)
      await tx
        .update(subscription)
        .set({ nextUsageCheck: new Date(now.getTime() + CHECK_INTERVAL_MS) })
        .where(
          inArray(
            subscription.workspaceId,
            due.map((row) => row.id),
          ),
        );
    return due;
  });
  for (const { id } of rows) {
    await withWorkspace(db, id, async (tx) => {
      const [sub] = await tx
        .select()
        .from(subscription)
        .where(
          and(
            eq(subscription.workspaceId, id),
            sql`status in ('active','trialing') and read_only_at is null and not cancel_at_period_end and exists (select 1 from workspace w where w.id=${id} and w.active and w.suspended_at is null and w.deleted_at is null)`,
          ),
        )
        .for("update");
      if (!sub) return;
      const { plan } = sub;
      const { storageWarning, seatWarning } = await usage(tx, id, now);
      const emails: QueuedEmail[] = [];
      if (storageWarning && !sub.storageWarning)
        emails.push({ kind: "storage", occurrenceAt: now, dueAt: now, plan });
      if (seatWarning && !sub.seatWarning)
        emails.push({ kind: "seats", occurrenceAt: now, dueAt: now, plan });
      if (storageWarning !== sub.storageWarning || seatWarning !== sub.seatWarning)
        await tx
          .update(subscription)
          .set({ storageWarning, seatWarning })
          .where(eq(subscription.workspaceId, id));
      for (const invite of await expiringInvites(tx, id, now))
        emails.push({
          kind: "inviteexpiry",
          occurrenceAt: invite.expiresAt,
          dueAt: now,
          targetId: invite.id,
        });
      const activity = await inactivity(tx, id, now);
      if (activity?.lost || activity?.quiet)
        emails.push({
          kind: activity.lost ? "lost" : "quiet",
          occurrenceAt: sub.activatedAt ?? now,
          dueAt: now,
        });
      if (emails.length)
        await tx
          .insert(lifecycleEmail)
          .values(emails.map((email) => ({ ...email, workspaceId: id })))
          .onConflictDoNothing();
    }).catch((err: unknown) =>
      logger.warn({ err, workspaceId: id }, "could not check workspace usage"),
    );
  }
}
