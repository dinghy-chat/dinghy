// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { and, type Column, eq, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import type { Logger } from "pino";
import {
  lifecycleEmail,
  type lifecycleEmailKind,
  operator,
  subscription,
  widgetSiteSeen,
  workspace,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { emailIdentity } from "../../apps/server/src/identity.ts";
import { letter } from "../../apps/server/src/letter.ts";
import type { Mailer } from "../../apps/server/src/mailer.ts";
import { recordBillingChange } from "../../apps/server/src/messages.ts";
import { releaseTrialEmails } from "../../apps/server/src/trial.ts";
import { formatMoney } from "../operator/money.ts";
import { PLANS, type Plan } from "../plans.ts";
import type { Billing, StripeCoupon } from "./billing.ts";
import type { BillingStateName } from "./billing-states.ts";
import { ONBOARDING_DAYS, tipFor, tipSignals } from "./email-tips.ts";
import { checkUsage, expiringInvites, inactivity, usage } from "./email-usage.ts";
import { followUp } from "./follow-up.ts";
import {
  LIFECYCLE_SIGN_OFF,
  lifecycleHtml,
  lifecycleMail,
  onboardingStopUrl,
  supportInbox,
} from "./lifecycle-emails.ts";
import type { Notice, Notify } from "./telegram.ts";

/**
 * Stripe's subscription statuses that pay for service. This set and the two below live in this
 * module, which billing.ts imports, so the two modules do not import each other at run time.
 */
export const PAID = new Set(["active", "trialing"]);
/** A payment failed and Stripe retries it. Service goes on for the grace period. */
export const FAILING = new Set(["past_due", "unpaid"]);
/** Stripe's list of subscriptions leaves out canceled ones, and these two never charge again. */
export const ENDED = new Set(["canceled", "incomplete_expired"]);

/** Full service after the first failed payment, while Stripe retries it. */
export const GRACE_DAYS = 7;
/** Read-only time after the subscription ended or the grace ran out, before deletion. */
export const READ_ONLY_DAYS = 90;
/** How long before deletion the owners get the first warning, and the last one. */
export const FIRST_DELETION_WARNING_DAYS = 30;
export const DELETION_WARNING_DAYS = 7;
/** How many days after a failed payment the owners get a reminder. The last day gets one too. */
export const PAYMENT_REMINDER_DAYS = 3;
/** How long before a canceled plan or a free trial ends the owners hear about it. */
export const ENDING_SOON_DAYS = 3;
/** The onboarding emails, by days after the workspace turned on. */
export { ONBOARDING_DAYS };

const DAY_MS = 86_400_000;
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

/** The stored fields that decide a workspace's billing state. */
export interface LifecycleRow {
  status: string | null;
  activatedAt: Date | null;
  trialEndsAt: Date | null;
  firstPaidAt: Date | null;
  paymentFailedAt: Date | null;
  readOnlyAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

/** What the owner sees in Settings, and how they would pay again. */
export function billingState(
  active: boolean,
  row: LifecycleRow | null,
  now: Date,
): { state: BillingStateName; date: string | null; payWith: "checkout" | "portal" } {
  const day = (date: Date | null) => date?.toISOString() ?? null;
  // A new subscription comes from Checkout. A live one that failed is paid in Stripe's portal.
  const payWith =
    row === null || row.status === null || ENDED.has(row.status) ? "checkout" : "portal";
  if (row?.readOnlyAt != null) {
    // The worker ended the subscription when the workspace became read-only.
    return {
      state: "read_only",
      date: day(addDays(row.readOnlyAt, READ_ONLY_DAYS)),
      payWith: "checkout",
    };
  }
  // Only `chat free` makes a workspace active with no subscription.
  if (active && row === null) return { state: "free", date: null, payWith };
  if (!active || row === null) return { state: "pending", date: null, payWith };
  // Ended, and the worker has not made it read-only yet.
  if (row.status !== null && ENDED.has(row.status)) {
    return { state: "ending", date: day(now), payWith };
  }
  if (row.paymentFailedAt !== null) {
    return {
      state: "payment_failed",
      date: day(addDays(row.paymentFailedAt, GRACE_DAYS)),
      payWith,
    };
  }
  if (!row.cancelAtPeriodEnd && row.status === "trialing" && row.trialEndsAt !== null) {
    return { state: "trial", date: day(row.trialEndsAt), payWith };
  }
  return {
    state: row.cancelAtPeriodEnd ? "ending" : "active",
    date: day(row.currentPeriodEnd),
    payWith,
  };
}

type Step = "check_trial" | "read_only" | "delete";

/**
 * The next thing the worker does for a subscription, from stored times and Stripe's status alone.
 * A signup that never turned on has none: it stays a pending workspace.
 */
export function nextStep(row: LifecycleRow, now: Date): Step | null {
  if (row.activatedAt === null) return null;
  if (row.readOnlyAt === null) {
    if (row.status !== null && ENDED.has(row.status)) return "read_only";
    if (row.paymentFailedAt !== null && now >= addDays(row.paymentFailedAt, GRACE_DAYS)) {
      return "read_only";
    }
    // Stripe charges about an hour after the trial ends, and its event for that says nothing new
    // about the subscription. So the worker asks until a payment settles, also after one failed.
    if (
      row.firstPaidAt === null &&
      row.trialEndsAt !== null &&
      now >= row.trialEndsAt &&
      row.status !== null &&
      (PAID.has(row.status) || FAILING.has(row.status))
    ) {
      return "check_trial";
    }
    return null;
  }
  return now >= addDays(row.readOnlyAt, READ_ONLY_DAYS) ? "delete" : null;
}

type LifecycleEmailKind = (typeof lifecycleEmailKind.enumValues)[number];

/** An email to queue: once per kind and occurrence, sent by the worker from `dueAt` on. */
export interface QueuedEmail {
  kind: LifecycleEmailKind;
  targetId?: string;
  plan?: Plan;
  occurrenceAt: Date;
  dueAt: Date;
}

const on = (kind: LifecycleEmailKind, occurrenceAt: Date, days = 0): QueuedEmail => ({
  kind,
  occurrenceAt,
  dueAt: addDays(occurrenceAt, days),
});

/** The fields that a Stripe change compares with, read under the row's lock before it writes. */
export type BillingBefore = Pick<
  LifecycleRow,
  | "activatedAt"
  | "firstPaidAt"
  | "paymentFailedAt"
  | "readOnlyAt"
  | "cancelAtPeriodEnd"
  | "currentPeriodEnd"
>;

/** The emails that a change of Stripe's state starts, from the state before it and after it. */
export function billingEmails(
  before: BillingBefore | undefined,
  after: {
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: Date | null;
    /** Stripe settled the workspace's first payment. */
    paysFirst: boolean;
  },
  at: Date,
): QueuedEmail[] {
  if (FAILING.has(after.status)) {
    // A repeated failure keeps the first time, and so its emails.
    const failed =
      before?.paymentFailedAt != null || before?.readOnlyAt != null
        ? []
        : [
            on("payment_failed", at),
            on("payment_reminder", at, PAYMENT_REMINDER_DAYS),
            on("payment_last_day", at, GRACE_DAYS - 1),
          ];
    // An owner can still cancel while a payment fails, and the workspace still works then.
    const cancel = cancellationEmails(before, after, at);
    return [
      ...failed.filter(
        (e) => e.kind !== "payment_failed" || !cancel.some((c) => c.kind === "cancellation"),
      ),
      ...cancel,
    ];
  }
  // A first payment counts, also when the subscription ended before Dinghy saw it.
  if (!PAID.has(after.status)) return after.paysFirst ? [on("first_payment", at)] : [];
  const emails: QueuedEmail[] = [];
  if (before?.activatedAt == null) {
    emails.push(on("ready", at));
    for (const [kind, days] of Object.entries(ONBOARDING_DAYS) as [LifecycleEmailKind, number][]) {
      emails.push(on(kind, at, days));
    }
  } else if (after.paysFirst) {
    // After a trial. It says more than the emails below, which are for a customer who paid before.
    emails.push(on("first_payment", at));
  } else if (before.readOnlyAt !== null) {
    emails.push({ kind: "welcome_back", occurrenceAt: before.readOnlyAt, dueAt: at });
  } else if (
    // In a trial, Dinghy cannot say it will renew: Stripe may have no card for it.
    before.firstPaidAt !== null &&
    before.cancelAtPeriodEnd &&
    !after.cancelAtPeriodEnd &&
    after.currentPeriodEnd &&
    after.currentPeriodEnd > at
  ) {
    emails.push({ kind: "undo", occurrenceAt: after.currentPeriodEnd, dueAt: at });
  } else if (before.paymentFailedAt !== null) {
    emails.push({ kind: "payment_recovered", occurrenceAt: before.paymentFailedAt, dueAt: at });
  }
  // One for both: a trial that is canceled, or not anymore, ends on the same day.
  if (after.status === "trialing" && before?.firstPaidAt == null && after.currentPeriodEnd) {
    emails.push(on("ending_soon", after.currentPeriodEnd, -ENDING_SOON_DAYS));
  }
  return [...emails, ...cancellationEmails(before, after, at)];
}

/**
 * A cancellation's emails: one now when it is new, and a reminder before the end, unless the end
 * is close. If Stripe moves the end of a cancelled plan, the reminder follows the new end.
 */
function cancellationEmails(
  before: BillingBefore | undefined,
  after: { cancelAtPeriodEnd: boolean; currentPeriodEnd: Date | null },
  at: Date,
): QueuedEmail[] {
  if (!after.cancelAtPeriodEnd) return [];
  const isNew = before?.cancelAtPeriodEnd !== true;
  const end = after.currentPeriodEnd;
  const moved = !isNew && end?.getTime() !== before?.currentPeriodEnd?.getTime();
  const emails = isNew ? [on("cancellation", at)] : [];
  if (end === null) return emails;
  const reminder = on("ending_soon", end, -ENDING_SOON_DAYS);
  // A new cancellation in the last days already says when the plan ends.
  if (isNew && reminder.dueAt > at) emails.push(reminder);
  // A moved end needs a reminder of the new date, at once if its usual day has passed.
  if (moved && end > at) emails.push(reminder.dueAt > at ? reminder : { ...reminder, dueAt: at });
  return emails;
}

/** The emails that going read-only starts: now, then the two warnings before deletion. */
const readOnlyEmails = (readOnlyAt: Date): QueuedEmail[] => [
  on("read_only", readOnlyAt),
  on("deletion_30", readOnlyAt, READ_ONLY_DAYS - FIRST_DELETION_WARNING_DAYS),
  on("deletion_7", readOnlyAt, READ_ONLY_DAYS - DELETION_WARNING_DAYS),
];

/** Queues emails in the caller's transaction, so they commit with the change that caused them. */
export async function queueEmails(
  tx: Transaction,
  workspaceId: string,
  emails: QueuedEmail[],
): Promise<void> {
  if (emails.length === 0) return;
  await tx
    .insert(lifecycleEmail)
    .values(emails.map((email) => ({ workspaceId, ...email })))
    .onConflictDoNothing();
}

/**
 * The rules of `nextStep` as a filter, so the batch limit applies only to rows with work due.
 * Rows with nothing due would otherwise fill every batch and hold back the ones after them.
 */
function dueBy(now: Date) {
  const ago = (days: number) => addDays(now, -days).toISOString();
  const ended = inArray(subscription.status, [...ENDED]);
  const unpaidTrial = and(
    isNull(subscription.firstPaidAt),
    lte(subscription.trialEndsAt, now),
    inArray(subscription.status, [...PAID, ...FAILING]),
  );
  return sql`${subscription.activatedAt} is not null and (
    (${subscription.readOnlyAt} is null and (
      ${ended} or (${unpaidTrial}) or ${subscription.paymentFailedAt} <= ${ago(GRACE_DAYS)}::timestamptz
    ))
    or ${subscription.readOnlyAt} <= ${ago(READ_ONLY_DAYS)}::timestamptz
  )`;
}

interface LifecycleOptions {
  db: Database;
  billing: Billing;
  logger: Logger;
  mailer?: Mailer | undefined;
  publicUrl: string;
  /** Signs the stop link in onboarding emails. */
  secret: string;
  /** Tells the cloud's admins about payments, cancellations and deletions. */
  notify?: Notify | undefined;
  /** Counts a first payment after a trial, which no browser sees. */
  onFirstPayment?: ((workspaceId: string) => void) | undefined;
  batch?: number;
  inboundDomain?: string | undefined;
  supportId?: string | undefined;
}

/** How long a worker holds a row it acts on, so a crashed worker's rows come back. */
const CLAIM_MS = 10 * 60_000;
/** An email that reached no owner stops retrying after this. The purge waits as long for one. */
const GIVE_UP_MS = 3 * DAY_MS;

const columns = {
  workspaceId: subscription.workspaceId,
  customerId: subscription.stripeCustomerId,
  subscriptionId: subscription.stripeSubscriptionId,
  status: subscription.status,
  activatedAt: subscription.activatedAt,
  trialEndsAt: subscription.trialEndsAt,
  firstPaidAt: subscription.firstPaidAt,
  paymentFailedAt: subscription.paymentFailedAt,
  readOnlyAt: subscription.readOnlyAt,
  currentPeriodEnd: subscription.currentPeriodEnd,
  cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
};

type Claimed = LifecycleRow & {
  workspaceId: string;
  customerId: string;
  subscriptionId: string | null;
};

/**
 * The column holds this time. A Date keeps milliseconds, and node-postgres truncates the
 * microseconds that Postgres keeps, so both sides are truncated alike.
 */
const sameTime = (column: Column, value: Date | null) =>
  value === null
    ? isNull(column)
    : sql`date_trunc('milliseconds', ${column}) = ${value.toISOString()}::timestamptz`;

/**
 * One pass over the subscriptions that have lifecycle work. It claims rows with SKIP LOCKED and a
 * claim time, so two workers never act on the same one, and acts with no transaction open. Then it
 * sends the emails that are due. Returns how many subscriptions it acted on.
 */
export async function runLifecycle(options: LifecycleOptions): Promise<number> {
  const { db, billing, logger, batch = 20 } = options;
  const now = billing.now();
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select(columns)
      .from(subscription)
      .where(
        and(or(isNull(subscription.claimedUntil), lt(subscription.claimedUntil, now)), dueBy(now)),
      )
      // An unpaid trial stays due, so the rows that waited longest go first.
      .orderBy(sql`${subscription.claimedUntil} asc nulls first`, subscription.workspaceId)
      .limit(batch)
      .for("update", { skipLocked: true });
    if (rows.length > 0) {
      await tx
        .update(subscription)
        .set({ claimedUntil: new Date(now.getTime() + CLAIM_MS) })
        .where(
          inArray(
            subscription.workspaceId,
            rows.map((row) => row.workspaceId),
          ),
        );
    }
    return rows;
  });

  for (const row of claimed) {
    try {
      const step = nextStep(row, now);
      // The claim stays, so an unsettled payment is asked about once per claim.
      if (step === "check_trial" && row.subscriptionId !== null) {
        await checkTrial(row.workspaceId, row.subscriptionId, row.status);
      }
      if (step === "read_only") await makeReadOnly(row);
      if (step === "delete") await deleteAfterCheck(row);
    } catch (err) {
      // The claim runs out, and a later pass tries again.
      logger.warn({ err, workspaceId: row.workspaceId }, "a lifecycle step failed and will retry");
    }
  }
  await checkUsage(db, now, batch, logger).catch((err: unknown) =>
    logger.warn({ err }, "could not check workspace usage"),
  );
  await sendLifecycleEmails({ ...options, now });
  await clearDeletedBilling(db, billing, logger);
  return claimed.length;

  /** Applies only news, because each change wakes the open inboxes and a coupon can last months. */
  async function checkTrial(workspaceId: string, subscriptionId: string, status: string | null) {
    const current = await billing.fetchSubscription(subscriptionId);
    if (current.status === status && !(await billing.hasPayment(subscriptionId))) return;
    await billing.apply(null, workspaceId, subscriptionId);
  }

  async function makeReadOnly(row: Claimed) {
    // A payment whose webhook never came keeps the workspace, even after a cancellation: the
    // owner may have paid again through a new Checkout. After 7 days of failed payments, Dinghy
    // ends the subscription itself, so a late retry never charges for a read-only workspace and
    // paying again is always a new Checkout.
    const ended = row.status === null || ENDED.has(row.status);
    if (await keptByPayment(row, ended ? "check" : "cancel_unpaid")) return;
    const written = await withWorkspace(db, row.workspaceId, async (tx) => {
      // The guards name the fields that decide the step, not the revision, because the webhook of
      // the worker's own cancel moves it. A payment since the claim clears the failure or makes the
      // status paid, and stops this.
      const rows = await tx
        .update(subscription)
        .set({ readOnlyAt: now, claimedUntil: null })
        .where(
          and(
            eq(subscription.workspaceId, row.workspaceId),
            isNull(subscription.readOnlyAt),
            sameTime(subscription.activatedAt, row.activatedAt),
            sameTime(subscription.paymentFailedAt, row.paymentFailedAt),
            or(isNull(subscription.status), notInArray(subscription.status, [...PAID])),
          ),
        )
        .returning({ id: subscription.workspaceId });
      if (rows.length === 0) return false;
      // In the same commit, so an inbox that misses the signal still finds it from its cursor.
      await recordBillingChange(tx, row.workspaceId);
      await tx
        .delete(lifecycleEmail)
        .where(
          and(
            eq(lifecycleEmail.workspaceId, row.workspaceId),
            isNull(lifecycleEmail.sentAt),
            inArray(lifecycleEmail.kind, Object.keys(ONBOARDING_DAYS) as LifecycleEmailKind[]),
          ),
        );
      await queueEmails(tx, row.workspaceId, readOnlyEmails(now));
      return true;
    });
    if (!written) return;
    billing.changed(row.workspaceId);
    logger.info({ workspaceId: row.workspaceId }, "a workspace became read-only");
  }

  /** Stripe is the record: a payment whose webhook never came, or a new subscription, keeps it. */
  async function keptByPayment(row: Claimed, action: "check" | "cancel_unpaid"): Promise<boolean> {
    const paidId = await billing.settleSubscriptions(row.customerId, action);
    if (paidId === undefined) return false;
    logger.warn({ workspaceId: row.workspaceId }, "a paid subscription stopped a lifecycle step");
    await billing.apply(null, row.workspaceId, paidId);
    await withWorkspace(db, row.workspaceId, (tx) =>
      tx
        .update(subscription)
        .set({ claimedUntil: null })
        .where(eq(subscription.workspaceId, row.workspaceId)),
    );
    return true;
  }

  async function deleteAfterCheck(row: Claimed) {
    if (await keptByPayment(row, "cancel_unpaid")) return;
    const deleted = await withWorkspace(db, row.workspaceId, async (tx) => {
      const [unchanged] = await tx
        .select({ id: subscription.workspaceId })
        .from(subscription)
        .where(
          and(
            eq(subscription.workspaceId, row.workspaceId),
            // A payment clears the read-only time. The cancel above moves only the revision.
            sameTime(subscription.readOnlyAt, row.readOnlyAt),
          ),
        )
        .for("update");
      if (unchanged === undefined || row.readOnlyAt === null) return false;
      const marked = await tx
        .update(workspace)
        .set({ deletedAt: now })
        .where(and(eq(workspace.id, row.workspaceId), isNull(workspace.deletedAt)))
        .returning({ id: workspace.id });
      if (marked.length === 0) return false;
      // The owners stay members until the purge, so the email still reaches them after this.
      await queueEmails(tx, row.workspaceId, [
        { kind: "deleted", occurrenceAt: row.readOnlyAt, dueAt: now },
      ]);
      return true;
    });
    if (deleted) {
      logger.info(
        { workspaceId: row.workspaceId },
        "a workspace was deleted after its read-only time",
      );
    }
  }
}

type ClaimedEmail = typeof lifecycleEmail.$inferSelect;

const isEmail = (email: ClaimedEmail) =>
  and(
    eq(lifecycleEmail.workspaceId, email.workspaceId),
    eq(lifecycleEmail.kind, email.kind),
    sameTime(lifecycleEmail.occurrenceAt, email.occurrenceAt),
  );

/** What decides whether a queued email still holds, read when it is due. */
interface EmailState extends LifecycleRow {
  isDeleted: boolean;
  hasWidgetSite: boolean;
  active: boolean;
  waitingSince: Date | null;
  suspendedAt: Date | null;
}

const same = (a: Date | null, b: Date) => a?.getTime() === b.getTime();

/** Whether the reason for the email still holds. A payment, for one, stops a reminder. */
function stillHolds(email: ClaimedEmail, state: EmailState): boolean {
  const paid = state.status !== null && PAID.has(state.status);
  const live = !state.isDeleted && state.readOnlyAt === null;
  // Onboarding goes only to a workspace that pays and is neither failing nor ending.
  const settled =
    state.active &&
    state.suspendedAt === null &&
    paid &&
    live &&
    state.paymentFailedAt === null &&
    !state.cancelAtPeriodEnd;
  const failing = state.status !== null && FAILING.has(state.status);
  switch (email.kind) {
    case "checkout":
      return (
        live &&
        !state.active &&
        state.suspendedAt === null &&
        state.waitingSince === null &&
        state.activatedAt === null &&
        state.status === null
      );
    case "undo":
    case "down":
      return settled && same(state.currentPeriodEnd, email.occurrenceAt);
    case "ready":
    case "first_payment":
    case "welcome_back":
      return paid && live;
    case "install":
      return settled && !state.hasWidgetSite;
    case "team":
    case "check_in":
    case "review":
    case "analytics":
    case "campaigns":
    case "week_six":
    case "week_eight":
    case "updates":
    case "up":
    case "storage":
    case "seats":
    case "quiet":
    case "lost":
    case "inviteexpiry":
      return settled;
    case "cancellation":
      return (paid || failing) && live && state.cancelAtPeriodEnd;
    case "ending_soon":
      return (
        (paid || failing) &&
        live &&
        (state.cancelAtPeriodEnd || (state.status === "trialing" && state.firstPaidAt === null)) &&
        same(state.currentPeriodEnd, email.occurrenceAt)
      );
    case "payment_failed":
    case "payment_reminder":
    case "payment_last_day":
      return failing && live && same(state.paymentFailedAt, email.occurrenceAt);
    case "payment_recovered":
      return paid && live && state.paymentFailedAt === null && !state.cancelAtPeriodEnd;
    case "read_only":
    case "deletion_30":
    case "deletion_7":
      return !state.isDeleted && same(state.readOnlyAt, email.occurrenceAt);
    case "deleted":
      return state.isDeleted && same(state.readOnlyAt, email.occurrenceAt);
  }
}

const onboarding = (kind: LifecycleEmailKind): kind is keyof typeof ONBOARDING_DAYS =>
  kind in ONBOARDING_DAYS;
const isOptional = (kind: LifecycleEmailKind) =>
  onboarding(kind) || kind === "checkout" || kind === "inviteexpiry" || kind === "quiet";

// The founder's opening line alone is not a request for help.
async function helping(tx: Transaction, id: string, now: Date) {
  const {
    rows: [result],
  } = await tx.execute<{ helping: boolean }>(sql`
  select exists(select 1 from conversation c where c.workspace_id=${id} and c.welcome
   and (c.status='open' or c.updated_at>=${now.toISOString()}::timestamptz-interval '14 days')
   and exists(select 1 from message m where m.workspace_id=${id} and m.conversation_id=c.id
   and m.author_operator_id is not null and m.kind in ('text','image','file'))) as helping`);
  return result?.helping;
}

async function supportContacts(
  tx: Transaction,
  id: string,
  owners: { operatorId: string; email: string }[],
  now: Date,
) {
  const values = sql.join(
    owners.map((o) => sql`(${o.operatorId}::text,${emailIdentity(id, o.email)}::text)`),
    sql`,`,
  );
  const result = await tx.execute<{ id: string }>(sql`
    select o.id from (values ${values}) as o(id,token) where exists (
      select 1 from visitor v join conversation c on c.workspace_id=${id} and c.visitor_id=v.id
      where v.workspace_id=${id} and (v.user_id=o.id or v.token_hash=o.token)
      and (c.status='open' or c.updated_at>=${now.toISOString()}::timestamptz-interval '14 days')
      and exists(select 1 from message m where m.workspace_id=${id} and m.conversation_id=c.id and m.author_visitor_id=v.id)
    )`);
  return new Set(result.rows.map((row) => row.id));
}

// An atomic reservation spaces tips across all of this person's workspaces, even on two workers.
async function reserveTip(tx: Transaction, email: ClaimedEmail, id: string, now: Date) {
  const checkout = email.kind === "checkout";
  const [reserved] = await tx
    .update(operator)
    .set({ lastTipAt: now, ...(checkout && { checkoutRemindedAt: now }) })
    .where(
      and(
        eq(operator.id, id),
        eq(operator.emailProven, true),
        isNull(operator.deletedAt),
        checkout ? isNull(operator.checkoutRemindedAt) : undefined,
        or(isNull(operator.lastTipAt), lte(operator.lastTipAt, addDays(now, -2))),
        sql`exists(select 1 from workspace_member where workspace_id=${email.workspaceId} and operator_id=${id} and ${email.kind === "inviteexpiry" ? sql`role in ('owner','admin')` : sql`role='owner'`} and removed_at is null and onboarding_stopped_at is null)`,
        checkout
          ? sql`exists(select 1 from workspace w left join subscription s on s.workspace_id=w.id where w.id=${email.workspaceId} and not w.active and w.waiting_since is null and w.suspended_at is null and w.deleted_at is null and s.paid_at is null and s.status is null and s.checkout_failed_at is null)`
          : sql`exists(select 1 from workspace w join subscription s on s.workspace_id=w.id where w.id=${email.workspaceId} and w.active and w.suspended_at is null and w.deleted_at is null and s.status in ('active','trialing') and s.read_only_at is null and s.payment_failed_at is null and not s.cancel_at_period_end)`,
      ),
    )
    .returning({ id: operator.id });
  return reserved !== undefined;
}

/** The workspace's name, state and owners, for one due email. */
async function loadEmailState(tx: Transaction, email: ClaimedEmail) {
  const { workspaceId } = email;
  const [found] = await tx
    .select({
      name: workspace.name,
      active: workspace.active,
      suspendedAt: workspace.suspendedAt,
      waitingSince: workspace.waitingSince,
      customerId: subscription.stripeCustomerId,
      plan: subscription.plan,
      checkoutFailedAt: subscription.checkoutFailedAt,
      cancellationCoversFailure: sql<boolean>`exists(select 1 from lifecycle_email where workspace_id=${workspaceId} and kind='cancellation' and (sent_at is null or sent_at>=${subscription.paymentFailedAt}))`,
      hasWidgetSite: sql<boolean>`exists(select 1 from ${widgetSiteSeen} where workspace_id=${workspaceId})`,
      deletedAt: workspace.deletedAt,
      subscriptionId: subscription.stripeSubscriptionId,
      status: subscription.status,
      activatedAt: subscription.activatedAt,
      trialEndsAt: subscription.trialEndsAt,
      firstPaidAt: subscription.firstPaidAt,
      paymentFailedAt: subscription.paymentFailedAt,
      readOnlyAt: subscription.readOnlyAt,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    })
    .from(workspace)
    .leftJoin(subscription, eq(subscription.workspaceId, workspace.id))
    .where(eq(workspace.id, workspaceId));
  if (found === undefined) return undefined;
  const optional = isOptional(email.kind);
  const owners = await tx
    .select({
      operatorId: operator.id,
      email: operator.email,
      name: operator.name,
      trialClosedAt: operator.trialClosedAt,
      onboardingStoppedAt: workspaceMember.onboardingStoppedAt,
      tipTopics: workspaceMember.tipTopics,
      productUpdates: workspaceMember.productUpdates,
      mobile: sql<boolean>`exists(select 1 from native_push_device d join session s on s.id=d.session_id and s.user_id=d.operator_id where d.operator_id=${operator.id} and s.expires_at>now() and (not ${operator.twoFactorOn} or s.two_factor_at is not null))`,
      alerts: sql<boolean>`${workspaceMember.alertEmail} or exists(select 1 from push_subscription where operator_id=${operator.id}) or exists(select 1 from telegram_chat where operator_id=${operator.id})`,
      answered: optional
        ? sql<boolean>`exists(select 1 from message m join conversation c on c.workspace_id=${workspaceId} and c.id=m.conversation_id where m.workspace_id=${workspaceId} and not c.welcome and m.author_operator_id=${operator.id} and m.kind in ('text','image','file'))`
        : sql<boolean>`false`,
    })
    .from(workspaceMember)
    .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        email.kind === "inviteexpiry"
          ? inArray(workspaceMember.role, ["admin", "owner"])
          : eq(workspaceMember.role, "owner"),
        eq(operator.emailProven, true),
        isNull(operator.deletedAt),
        isNull(workspaceMember.removedAt),
      ),
    );
  const state: EmailState = {
    ...found,
    cancelAtPeriodEnd: found.cancelAtPeriodEnd ?? false,
    isDeleted: found.deletedAt !== null,
  };
  return { ...found, state, owners };
}

/**
 * Sends the queued emails that are due. It claims them with SKIP LOCKED and a claim time, as the
 * lifecycle claims its rows, so two workers never send the same one. A failed send keeps it
 * queued, and the claim's end retries it: delivery is at least once.
 */
async function sendLifecycleEmails({
  db,
  billing,
  logger,
  mailer,
  publicUrl,
  secret,
  notify,
  onFirstPayment,
  batch = 20,
  inboundDomain,
  supportId,
  now,
}: LifecycleOptions & { now: Date }): Promise<void> {
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(lifecycleEmail)
      .where(
        and(
          isNull(lifecycleEmail.sentAt),
          lte(lifecycleEmail.dueAt, now),
          or(isNull(lifecycleEmail.claimedUntil), lt(lifecycleEmail.claimedUntil, now)),
        ),
      )
      .orderBy(lifecycleEmail.dueAt)
      .limit(batch)
      .for("update", { skipLocked: true });
    if (rows.length > 0) {
      await tx
        .update(lifecycleEmail)
        .set({ claimedUntil: new Date(now.getTime() + CLAIM_MS) })
        .where(or(...rows.map(isEmail)));
    }
    return rows;
  });
  for (const email of claimed) {
    try {
      await sendOne(email);
    } catch (err) {
      logger.warn(
        { err, workspaceId: email.workspaceId, kind: email.kind },
        "a billing email failed and will retry",
      );
    }
  }

  async function sendOne(email: ClaimedEmail) {
    // Here, because the API's role may not move a delivery.
    if (email.kind === "first_payment") {
      await withWorkspace(db, email.workspaceId, (tx) => releaseTrialEmails(tx, email.workspaceId));
    }
    const found = await withWorkspace(db, email.workspaceId, (tx) => loadEmailState(tx, email));
    if (found === undefined || !stillHolds(email, found.state)) return drop(email);
    const isOnboarding = isOptional(email.kind);
    const { workspaceId, kind } = email;
    if (isOnboarding && now.getTime() - email.dueAt.getTime() >= DAY_MS) return drop(email);
    const read = <T>(fn: (tx: Transaction) => Promise<T>) => withWorkspace(db, workspaceId, fn);
    const url = (page: string) =>
      `${publicUrl.replace(/\/$/, "")}/${page}?workspace=${workspaceId}`;
    const draft = (details: Parameters<typeof followUp>[0]) => followUp(details, found.name, url);
    const { state, plan } = found;
    let message: Parameters<typeof lifecycleMail>[0] | undefined;
    let target: string | undefined;
    if (isOnboarding && (await read((tx) => helping(tx, workspaceId, now)))) return drop(email);
    const signals = onboarding(kind)
      ? await read((tx) => tipSignals(tx, workspaceId, now))
      : undefined;
    if (!onboarding(kind)) {
      switch (kind) {
        case "checkout": {
          if (!email.plan || !email.targetId || found.checkoutFailedAt) return drop(email);
          const choice = found.customerId
            ? await billing.abandonedCheckout(found.customerId, email.plan)
            : email.plan;
          if (choice === "open") return; // Recheck after the claim expires.
          if (!choice) return drop(email);
          target = email.targetId;
          const owner = found.owners.find((one) => one.operatorId === target);
          const canTry = owner !== undefined && owner.trialClosedAt === null;
          message = draft({ topic: "checkout", plan: choice, canTry });
          break;
        }
        case "inviteexpiry": {
          if (!email.targetId) return drop(email);
          const [invite] = await read((tx) =>
            expiringInvites(tx, workspaceId, now, email.targetId ?? undefined),
          );
          if (!invite || invite.id !== email.targetId) return drop(email);
          target = invite.createdBy;
          message = draft({ topic: "inviteexpiry", address: invite.email });
          break;
        }
        case "quiet":
        case "lost":
          if (!(await read((tx) => inactivity(tx, workspaceId, now)))?.[kind]) return drop(email);
          message = draft({ topic: kind });
          break;
        case "seats":
        case "storage": {
          if (!plan || plan !== email.plan) return drop(email);
          const current = await read((tx) => usage(tx, workspaceId, now));
          if (kind === "seats" ? !current.seatWarning : !current.storageWarning) return drop(email);
          message =
            kind === "seats"
              ? draft({ topic: kind, limit: PLANS[plan].operators })
              : draft({
                  topic: kind,
                  limit: current.storageGB,
                  used: String(Math.floor(current.used * 100) / 100),
                });
          break;
        }
        case "up":
        case "down": {
          if (!plan || plan !== email.plan || !found.subscriptionId) return drop(email);
          const notice = await billing.planNotice(
            found.subscriptionId,
            workspaceId,
            plan,
            kind,
            state.currentPeriodEnd,
          );
          if (!notice) return drop(email);
          const price = formatMoney(notice);
          message =
            kind === "up"
              ? draft({ topic: kind, plan, price })
              : draft({
                  topic: kind,
                  plan: notice.plan,
                  current: plan,
                  price,
                  starts: email.occurrenceAt,
                });
          break;
        }
        case "undo":
          if (email.occurrenceAt <= now) return drop(email);
          message = draft({ topic: kind, end: email.occurrenceAt });
          break;
        case "welcome_back":
          message = state.hasWidgetSite ? draft({ topic: "backtip" }) : kind;
          break;
        case "payment_failed":
        case "payment_reminder":
        case "payment_last_day":
        case "cancellation":
        case "ending_soon": {
          const end = state.currentPeriodEnd;
          if (kind === "ending_soon" && !state.cancelAtPeriodEnd) {
            // A trial. With a payment method, Stripe charges it and the chat stays on.
            if (!end || end <= now || !found.subscriptionId) return drop(email);
            if ((await billing.fetchPayment(found.subscriptionId)).method) return drop(email);
            message = "trial_ending";
            break;
          }
          const deadline = state.paymentFailedAt && addDays(state.paymentFailedAt, GRACE_DAYS);
          if ((state.cancelAtPeriodEnd && (!end || end <= now)) || (deadline && deadline <= now))
            return drop(email);
          if (state.cancelAtPeriodEnd && end && deadline) {
            if (
              kind === "payment_reminder" ||
              kind === "payment_last_day" ||
              kind === "ending_soon"
            )
              return drop(email);
            if (kind === "payment_failed" && found.cancellationCoversFailure) return drop(email);
            message =
              end <= deadline
                ? draft({ topic: "overlap", end })
                : draft({ topic: "gracefirst", end, deadline });
          } else message = kind;
          break;
        }
        default:
          message = kind;
      }
    }
    // Replies to Dinghy's own inbox and separate "Chat with us" conversations
    // are not mirrored in the customer's workspace. Read only the matching contacts.
    const paused =
      isOnboarding && supportId && found.owners.length
        ? await withWorkspace(db, supportId, (tx) =>
            supportContacts(tx, supportId, found.owners, now),
          )
        : new Set<string>();
    const recipients = found.owners.filter(
      (owner) =>
        !paused.has(owner.operatorId) &&
        (!target || owner.operatorId === target) &&
        (!isOnboarding || owner.onboardingStoppedAt === null),
    );
    if (recipients.length === 0) return drop(email);
    if (mailer === undefined) {
      logger.info(
        { workspaceId: email.workspaceId, kind: email.kind },
        "this server has no SMTP, so a billing email was not sent",
      );
    }
    let attempted = 0;
    let delivered = 0;
    let lastError: unknown;
    for (const owner of mailer === undefined ? [] : recipients) {
      let selected = message;
      let topic: string = kind;
      if (onboarding(kind) && signals) {
        const tip = tipFor(
          kind,
          state.hasWidgetSite,
          signals,
          { ...owner, alerts: owner.alerts || owner.mobile },
          inboundDomain !== undefined,
        );
        if (!tip || owner.tipTopics.includes(tip)) continue;
        topic = tip;
        selected =
          tip === "team" || tip === "install" || tip === "review" || tip === "check_in"
            ? tip
            : tip === "updates"
              ? draft({ topic: tip, firstName: owner.name.trim().split(/\s+/)[0] || "there" })
              : draft({ topic: tip });
      }
      if (!selected) continue;
      const mail = lifecycleMail(selected, {
        replyTo: supportInbox(supportId, inboundDomain)?.address,
        name: found.name,
        settingsUrl: (page) =>
          `${publicUrl.replace(/\/$/, "")}/settings/${page}?workspace=${email.workspaceId}`,
        signInUrl: publicUrl,
        stopUrl: isOnboarding
          ? onboardingStopUrl(publicUrl, secret, email.workspaceId, owner.operatorId)
          : undefined,
        readOnlyDays: READ_ONLY_DAYS,
        ...emailDates(email, found.state),
      });
      if (isOnboarding && !(await read((tx) => reserveTip(tx, email, owner.operatorId, now))))
        continue;
      attempted++;
      // Each owner signed in with a link to this address, so their own name is safe here.
      try {
        // The unsubscribe line sits under the signature, out of the way of the message.
        const signed = letter(mail.body, owner.name, undefined, LIFECYCLE_SIGN_OFF);
        const body = mail.footer === undefined ? signed : `${signed}\n\n${mail.footer}`;
        const html = lifecycleHtml(mail.body, owner.name, mail.stopUrl);
        await mailer?.send(owner.email, mail.subject, body, { headers: mail.headers, html });
        delivered += 1;
      } catch (err) {
        if (isOnboarding)
          await read((tx) =>
            tx
              .update(operator)
              .set({ lastTipAt: null, ...(kind === "checkout" && { checkoutRemindedAt: null }) })
              .where(and(eq(operator.id, owner.operatorId), eq(operator.lastTipAt, now))),
          );
        lastError = err;
        logger.warn(
          { err, workspaceId: email.workspaceId, kind: email.kind },
          "a billing email did not reach one owner",
        );
        continue;
      }
      if (onboarding(kind)) {
        await read((tx) =>
          tx
            .update(workspaceMember)
            .set({ tipTopics: sql`array_append(tip_topics,${topic})` })
            .where(
              and(
                eq(workspaceMember.workspaceId, workspaceId),
                eq(workspaceMember.operatorId, owner.operatorId),
              ),
            ),
        );
      }
    }
    // One owner who got it is enough, so a bad address never repeats it for the others. When
    // nobody got it, it retries after the claim, but not past a few days of a broken mail server.
    if (mailer !== undefined && attempted === 0) return drop(email);
    if (mailer !== undefined && delivered === 0) {
      if (now.getTime() - email.dueAt.getTime() < GIVE_UP_MS) throw lastError;
      logger.error(
        { workspaceId: email.workspaceId, kind: email.kind },
        "a billing email reached no owner for days, so it stops retrying",
      );
    }
    await withWorkspace(db, email.workspaceId, (tx) =>
      tx.update(lifecycleEmail).set({ sentAt: now, claimedUntil: null }).where(isEmail(email)),
    );
    if (kind === "first_payment") onFirstPayment?.(workspaceId);
    // Not awaited: a slow Telegram or Stripe never holds up the worker's other jobs.
    if (notify !== undefined) {
      void billingNotice(email, found).then((notice) => notice && notify("billing", notice));
    }
  }

  /** The admins' notice for a billing email, or none for the onboarding and reminder kinds. */
  async function billingNotice(
    email: ClaimedEmail,
    found: NonNullable<Awaited<ReturnType<typeof loadEmailState>>>,
  ): Promise<Notice | undefined> {
    const unpaidTrialEnd = unpaidTrialEndFor(email.kind, found.state);
    const title = (unpaidTrialEnd && TRIAL_TITLES[email.kind]) ?? BILLING_TITLES[email.kind];
    if (title === undefined) return undefined;
    const fields: Notice["fields"] = [["Workspace", { name: found.name, id: email.workspaceId }]];
    if (email.kind === "ready" || email.kind === "first_payment") {
      fields.push(["Owner", found.owners.map((owner) => owner.email).join(", ")]);
      if (unpaidTrialEnd === null) fields.push(...(await chargeFields(found.subscriptionId)));
      else fields.push(["Trial ends", unpaidTrialEnd.toISOString().slice(0, 10)]);
    }
    const end = email.kind === "cancellation" ? serviceEnd(found.state) : null;
    if (end !== null) fields.push(["Service ends", end.toISOString().slice(0, 10)]);
    return { title, fields };
  }

  /** What the first invoice charged, or nothing when Stripe cannot say: the notice goes anyway. */
  async function chargeFields(subscriptionId: string | null): Promise<Notice["fields"]> {
    if (subscriptionId === null) return [];
    const charge = await billing.latestCharge(subscriptionId).catch((err: unknown) => {
      logger.warn({ err, subscriptionId }, "the new customer notice has no amount");
      return null;
    });
    if (charge === null) return [];
    // The amount charged, tax included. A code row explains a discount.
    const fields: Notice["fields"] = [
      ["Paid", formatMoney({ amount: charge.paid, currency: charge.currency })],
    ];
    for (const { code, coupon } of charge.discounts) {
      const terms = couponTerms(coupon);
      fields.push(
        code === null
          ? ["Coupon", `${coupon.name ?? coupon.id}: ${terms}`]
          : ["Code", `${code}: ${terms}`],
      );
    }
    return fields;
  }

  /** The reason passed before the email was due, so it never goes. */
  async function drop(email: ClaimedEmail) {
    await withWorkspace(db, email.workspaceId, (tx) =>
      tx.delete(lifecycleEmail).where(isEmail(email)),
    );
    // The payment counts, also when its email goes to nobody.
    if (email.kind === "first_payment") onFirstPayment?.(email.workspaceId);
  }
}

/**
 * The end of a trial that no payment followed, for an email that speaks of it. The first email says
 * that a trial started, so an earlier one, whose events were late, is not its business.
 */
function unpaidTrialEndFor(kind: LifecycleEmailKind, state: EmailState): Date | null {
  if (state.firstPaidAt !== null || (kind === "ready" && state.status !== "trialing")) return null;
  return state.trialEndsAt;
}

/** The titles that differ while a workspace has not paid after its free trial. */
const TRIAL_TITLES: Partial<Record<LifecycleEmailKind, string>> = {
  ready: "⏳ Trial started",
  cancellation: "🛑 Trial canceled",
  read_only: "🔒 Trial ended without a payment",
};

const BILLING_TITLES: Partial<Record<LifecycleEmailKind, string>> = {
  ready: "🎉 New customer",
  first_payment: "🎉 New customer",
  payment_failed: "❌ Payment failed",
  payment_recovered: "✅ Payment recovered",
  cancellation: "🛑 Subscription canceled",
  welcome_back: "🔄 Resubscribed",
  read_only: "🔒 Workspace read-only",
  deleted: "🗑️ Workspace deleted",
};

/** What a coupon takes off and for how long, such as "100% off for 12 months". */
function couponTerms(coupon: StripeCoupon): string {
  const off =
    coupon.percent_off != null
      ? `${coupon.percent_off}% off`
      : coupon.amount_off != null && coupon.currency != null
        ? `${formatMoney({ amount: coupon.amount_off, currency: coupon.currency })} off`
        : "a discount";
  const months = coupon.duration_in_months;
  if (coupon.duration === "forever") return `${off} forever`;
  if (coupon.duration === "repeating" && months != null) {
    return `${off} for ${months} ${months === 1 ? "month" : "months"}`;
  }
  return `${off} on the first payment`;
}

/** When service stops: the period's end, or the end of a failed payment's grace if sooner. */
function serviceEnd(state: EmailState): Date | null {
  const graceEnd = state.paymentFailedAt && addDays(state.paymentFailedAt, GRACE_DAYS);
  if (graceEnd === null) return state.currentPeriodEnd;
  if (state.currentPeriodEnd === null) return graceEnd;
  return new Date(Math.min(graceEnd.getTime(), state.currentPeriodEnd.getTime()));
}

/** The dates an email names, from its occurrence and the workspace's state. */
function emailDates(email: ClaimedEmail, state: EmailState) {
  return {
    payUntil: addDays(email.occurrenceAt, GRACE_DAYS),
    deleteOn: addDays(email.occurrenceAt, READ_ONLY_DAYS),
    endsOn: serviceEnd(state),
    unpaidTrialEndsOn: unpaidTrialEndFor(email.kind, state),
  };
}

/**
 * How long after a deletion its billing is cleared: longer than any Checkout request that was
 * already running then takes with its Stripe calls.
 */
export const BILLING_CLEAR_DELAY_MS = 2 * 60_000;
const CLEAR_BATCH = 100;

/**
 * Expires the Checkouts and cancels the subscriptions of each deleted workspace that still has a
 * Stripe customer, once the deletion is old enough that no Checkout started before it is still being
 * made. The purge keeps the workspace until this has worked, and a failure is tried again on the
 * next pass. Two workers may both clear one workspace: each step is safe to repeat.
 */
async function clearDeletedBilling(db: Database, billing: Billing, logger: Logger): Promise<void> {
  const cutoff = new Date(billing.now().getTime() - BILLING_CLEAR_DELAY_MS);
  const due = await db.execute<{ workspace_id: string; stripe_customer_id: string }>(
    sql`select workspace_id, stripe_customer_id
        from deleted_billing_to_clear(${cutoff.toISOString()}::timestamptz, ${CLEAR_BATCH})`,
  );
  for (const { workspace_id: workspaceId, stripe_customer_id: customerId } of due.rows) {
    try {
      await billing.settleSubscriptions(customerId, "cancel_all");
      await billing.closeDeletedTrial(workspaceId);
      await withWorkspace(db, workspaceId, (tx) =>
        tx
          .update(subscription)
          .set({ billingClearedAt: billing.now() })
          .where(eq(subscription.workspaceId, workspaceId)),
      );
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "a deleted workspace's billing was not cleared, will retry",
      );
    }
  }
}
