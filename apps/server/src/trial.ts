// What a Dinghy Cloud free trial may not do before its first payment. A trial needs no card, so
// without these limits anyone could use it to email strangers from Dinghy's address. A self-hosted
// workspace has no subscription, so none of this applies to it.

import { and, desc, eq, gt, gte, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { alertDelivery, conversation, invite, message, subscription } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { recordBillingChange } from "./messages.ts";
import { DAY_MS, MINUTE_MS } from "./time.ts";

/** The emails to visitors that a trial sends in a day: replies and transcripts together. */
export const TRIAL_VISITOR_EMAILS_PER_DAY = 100;
/** The invite emails that a trial sends in a day. */
export const TRIAL_INVITE_EMAILS_PER_DAY = 10;

/** Had a free trial and no payment yet. A failed first payment, or a trial that ended, counts too. */
const isUnpaidTrial = () =>
  and(isNotNull(subscription.trialEndsAt), isNull(subscription.firstPaidAt));

/** The trial's state, or null for a workspace that paid or never had a trial. */
export async function readTrial(tx: Transaction, workspaceId: string) {
  const [found] = await tx
    .select({
      endsAt: subscription.trialEndsAt,
      emailsWaitUntil: subscription.trialEmailsWaitUntil,
    })
    .from(subscription)
    .where(and(eq(subscription.workspaceId, workspaceId), isUnpaidTrial()));
  return found ?? null;
}

/**
 * The seconds until a trial may email another invite, or null when it may now or is no trial. The
 * lock makes invites at the same moment take turns, until this one's row is in.
 */
export async function trialInviteWait(
  tx: Transaction,
  workspaceId: string,
): Promise<number | null> {
  if ((await readTrial(tx, workspaceId)) === null) return null;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`trial-invite:${workspaceId}`}, 0))`,
  );
  const dayAgo = Date.now() - DAY_MS;
  const [oldest] = await tx
    .select({ createdAt: invite.createdAt })
    .from(invite)
    .where(
      and(
        eq(invite.workspaceId, workspaceId),
        eq(invite.mailed, true),
        gt(invite.createdAt, new Date(dayAgo)),
      ),
    )
    .orderBy(desc(invite.createdAt))
    .offset(TRIAL_INVITE_EMAILS_PER_DAY - 1)
    .limit(1);
  return oldest === undefined
    ? null
    : Math.max(1, Math.ceil((oldest.createdAt.getTime() - dayAgo) / 1000));
}

/**
 * Whether the visitor ever wrote to the workspace. A contact that the team or a key made did not, so
 * an email to them is the first they hear of it.
 */
export async function visitorWrote(tx: Transaction, workspaceId: string, visitorId: string) {
  const [wrote] = await tx
    .select({ id: message.id })
    .from(message)
    .innerJoin(
      conversation,
      and(
        eq(conversation.workspaceId, message.workspaceId),
        eq(conversation.id, message.conversationId),
      ),
    )
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, visitorId),
        eq(message.authorVisitorId, visitorId),
      ),
    )
    .limit(1);
  return wrote !== undefined;
}

/**
 * Counts an email that a trial is about to send to a visitor. Null when it may go, or when the next
 * day begins if the day's number is reached. A retry counts again.
 */
export async function countTrialEmail(tx: Transaction, workspaceId: string): Promise<Date | null> {
  const one = eq(subscription.workspaceId, workspaceId);
  const [row] = await tx
    .select({ sent: subscription.trialEmailsSent, resetAt: subscription.trialEmailsResetAt })
    .from(subscription)
    .where(one)
    .for("update");
  const now = Date.now();
  const isNewDay = row?.resetAt == null || row.resetAt.getTime() <= now;
  if (!isNewDay && row.sent >= TRIAL_VISITOR_EMAILS_PER_DAY) return row.resetAt;
  await tx
    .update(subscription)
    .set(
      isNewDay
        ? { trialEmailsSent: 1, trialEmailsResetAt: new Date(now + DAY_MS) }
        : { trialEmailsSent: row.sent + 1 },
    )
    .where(one);
  return null;
}

/**
 * The first payment ends the daily limit, so the emails that wait for the next day may go now. A
 * later reply to the same visitor would otherwise wait with them.
 */
export async function releaseTrialEmails(tx: Transaction, workspaceId: string): Promise<void> {
  const [row] = await tx
    .select({ resetAt: subscription.trialEmailsResetAt })
    .from(subscription)
    .where(eq(subscription.workspaceId, workspaceId));
  if (!row?.resetAt) return;
  await tx
    .update(alertDelivery)
    .set({ nextAttemptAt: new Date() })
    .where(
      and(
        eq(alertDelivery.workspaceId, workspaceId),
        isNotNull(alertDelivery.visitorId),
        isNull(alertDelivery.finishedAt),
        // A reply behind a transcript that waits is due up to a minute after it.
        gte(alertDelivery.nextAttemptAt, row.resetAt),
        lte(alertDelivery.nextAttemptAt, new Date(row.resetAt.getTime() + MINUTE_MS)),
      ),
    );
}

/**
 * The trial sent its emails of the day, so the rest wait and the inbox says until when. True for the
 * first email that waits, which the caller tells the cloud's admins about.
 */
export async function trialEmailsWait(
  db: Database,
  workspaceId: string,
  until: Date,
): Promise<boolean> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const marked = await tx
      .update(subscription)
      .set({ trialEmailsWaitUntil: until })
      .where(
        and(
          eq(subscription.workspaceId, workspaceId),
          or(
            isNull(subscription.trialEmailsWaitUntil),
            lt(subscription.trialEmailsWaitUntil, new Date()),
          ),
        ),
      )
      .returning({ id: subscription.workspaceId });
    if (marked.length === 0) return false;
    await recordBillingChange(tx, workspaceId);
    return true;
  });
}
