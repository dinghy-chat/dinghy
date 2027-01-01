import { and, eq, isNull, sql } from "drizzle-orm";
import { type alertChannel, alertDelivery, type EmailFailure } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { retryDelayMs } from "./retry.ts";
import { HOUR_MS } from "./time.ts";
import { transcriptSent } from "./transcripts.ts";
import { repliesEmailed } from "./visitor-email.ts";

type AlertChannel = (typeof alertChannel.enumValues)[number];

/** What sends an alert. Each kind has its own slots, so a slow mail server never holds a push. */
export type AlertSender = "devices" | "mail";

const SENDERS: Record<AlertChannel, AlertSender> = {
  push: "devices",
  mention_push: "devices",
  wait_push: "devices",
  email: "mail",
  mention_email: "mail",
  wait_email: "mail",
  transcript: "mail",
};

const channelsOf = (sender: AlertSender) =>
  Object.entries(SENDERS).flatMap(([channel, by]) => (by === sender ? [channel] : []));

export interface ClaimedDelivery {
  workspaceId: string;
  id: string;
  eventSeq: string;
  conversationId: string;
  messageId: string;
  operatorId: string | null;
  visitorId: string | null;
  channel: AlertChannel;
  attempts: number;
  /** The first try was over LATE_AFTER_MS ago, so it should not wait for a limit any more. */
  isLate: boolean;
}

const LATE_AFTER_MS = HOUR_MS;

/**
 * Claims due rows and commits, so no transaction stays open during a send. A worker that dies keeps
 * its claim until it expires, and then another worker sends again. The claim counts as an attempt,
 * so a row that kills its worker each time still stops. A claim clears the range of an earlier try,
 * so a claimed row that has one is an email being sent. `sender` claims only what it sends.
 */
export async function claimDeliveries(
  db: Database,
  limit: number,
  claimMs: number,
  { sender, skipWorkspace }: { sender?: AlertSender; skipWorkspace?: string | undefined } = {},
): Promise<ClaimedDelivery[]> {
  const result = await db.execute<{
    workspace_id: string;
    id: string;
    event_seq: string;
    conversation_id: string;
    message_id: string;
    operator_id: string | null;
    visitor_id: string | null;
    channel: AlertChannel;
    attempts: number;
    is_late: boolean;
  }>(sql`
    WITH due AS MATERIALIZED (
      SELECT workspace_id, id FROM alert_delivery
      WHERE finished_at IS NULL
        AND next_attempt_at <= now()
        ${sender === undefined ? sql`` : sql`AND channel = ANY(${sql.param(channelsOf(sender))}::alert_channel[])`}
        ${skipWorkspace === undefined ? sql`` : sql`AND workspace_id <> ${skipWorkspace}`}
        AND (claimed_until IS NULL OR claimed_until < now())
      ORDER BY next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE alert_delivery AS row
    SET attempts = row.attempts + 1,
        covered_from_seq = NULL,
        covered_to_seq = NULL,
        first_claimed_at = CASE WHEN row.attempts = 0 THEN coalesce(row.first_claimed_at, now())
                                ELSE row.first_claimed_at END,
        claimed_until = now() + ${claimMs}::float8 * interval '1 millisecond'
    FROM due
    WHERE row.workspace_id = due.workspace_id AND row.id = due.id
    RETURNING row.workspace_id, row.id, row.event_seq, row.conversation_id, row.message_id,
      row.operator_id, row.visitor_id, row.channel, row.attempts,
      coalesce(row.first_claimed_at < now() - ${LATE_AFTER_MS}::float8 * interval '1 millisecond', false)
        AS is_late`);
  return result.rows.map((row) => ({
    workspaceId: row.workspace_id,
    id: row.id,
    eventSeq: row.event_seq,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    operatorId: row.operator_id,
    visitorId: row.visitor_id,
    channel: row.channel,
    attempts: row.attempts,
    isLate: row.is_late,
  }));
}

// The attempts check means a worker that outlived its claim cannot change the next worker's row.
const held = (row: ClaimedDelivery) =>
  and(
    eq(alertDelivery.workspaceId, row.workspaceId),
    eq(alertDelivery.id, row.id),
    eq(alertDelivery.attempts, row.attempts),
    isNull(alertDelivery.finishedAt),
  );

/**
 * Records the first and last message an email to a visitor carries, in the transaction that read
 * them, which receipts and edits read, and its address for the daily limits.
 */
export async function recordCoverage(
  tx: Transaction,
  row: ClaimedDelivery,
  carries: { fromSeq: bigint; toSeq: bigint },
  recipientHash: string,
): Promise<void> {
  await tx
    .update(alertDelivery)
    .set({ coveredFromSeq: carries.fromSeq, coveredToSeq: carries.toSeq, recipientHash })
    .where(held(row));
}

/**
 * Ends a delivery. A sent transcript also moves its conversation's anchor, in the same transaction,
 * so the next close's transcript starts after what this one carried. A sent reply email moves the
 * position of a visitor who has only email in the same way. `fromOwnAddress` says that it went from
 * the workspace's sender address.
 */
export async function finishDelivery(
  db: Database,
  row: ClaimedDelivery,
  outcome: "sent" | "skipped" | "failed",
  {
    fromOwnAddress = false,
    emailFailure,
  }: { fromOwnAddress?: boolean; emailFailure?: EmailFailure } = {},
): Promise<void> {
  const finish = (tx: Database | Transaction) =>
    tx
      .update(alertDelivery)
      .set({ outcome, fromOwnAddress, emailFailure, finishedAt: sql`now()`, claimedUntil: null })
      .where(held(row))
      .returning({ toSeq: alertDelivery.coveredToSeq });
  const { workspaceId, visitorId, channel } = row;
  if (outcome !== "sent" || visitorId === null) {
    await finish(db);
    return;
  }
  await withWorkspace(db, workspaceId, async (tx) => {
    const [done] = await finish(tx);
    if (done?.toSeq == null) return;
    if (channel === "transcript") await transcriptSent(tx, row, done.toSeq);
    else await repliesEmailed(tx, workspaceId, visitorId, done.toSeq);
  });
}

export async function retryDelivery(
  db: Database,
  row: ClaimedDelivery,
  retryMs: number,
): Promise<void> {
  const wait = retryDelayMs(retryMs, row.attempts);
  await db
    .update(alertDelivery)
    .set({ claimedUntil: null, nextAttemptAt: new Date(Date.now() + wait) })
    .where(held(row));
}

/** Moves a row to a later time. Waiting for a limit is not a failed attempt. */
export async function postponeDelivery(
  db: Database,
  row: ClaimedDelivery,
  until: Date,
): Promise<void> {
  await db
    .update(alertDelivery)
    .set({ claimedUntil: null, attempts: row.attempts - 1, nextAttemptAt: until })
    .where(held(row));
}

/** Gives a claim back when a worker stops, so the next worker sends at once. */
export async function releaseDelivery(db: Database, row: ClaimedDelivery): Promise<void> {
  await db
    .update(alertDelivery)
    .set({ claimedUntil: null, attempts: row.attempts - 1 })
    .where(held(row));
}
