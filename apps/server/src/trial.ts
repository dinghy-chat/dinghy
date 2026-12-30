// What a Dinghy Cloud free trial may not do before its first payment. A trial needs no card, so
// without these limits anyone could use it to email strangers from Dinghy's address. A self-hosted
// workspace has no subscription, so none of this applies to it.

import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { conversation, message, subscription } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { recordBillingChange } from "./messages.ts";
import { DAY_MS } from "./time.ts";

/** The emails to visitors that a trial sends in a day: replies and transcripts together. */
export const TRIAL_VISITOR_EMAILS_PER_DAY = 100;
/** The invite emails that a trial sends in a day. */
export const TRIAL_INVITE_EMAILS_PER_DAY = 10;
export const TRIAL_DAY_SECONDS = DAY_MS / 1000;

/** Had a free trial and no payment yet. A failed first payment, or a trial that ended, counts too. */
const isUnpaidTrial = () =>
  and(isNotNull(subscription.trialEndsAt), isNull(subscription.firstPaidAt));

/** The trial's state, or null for a workspace that paid or never had a trial. */
export async function readTrial(tx: Transaction, workspaceId: string) {
  const [found] = await tx
    .select({ emailsWaitUntil: subscription.trialEmailsWaitUntil })
    .from(subscription)
    .where(and(eq(subscription.workspaceId, workspaceId), isUnpaidTrial()));
  return found ?? null;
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
