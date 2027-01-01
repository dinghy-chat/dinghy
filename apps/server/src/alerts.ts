import {
  and,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { escapeHtml, markdownHtml } from "../../../packages/widget/src/markdown.ts";
import { DEFAULT_REPLY_EMAIL_DELAY_MINUTES } from "../../../packages/widget/src/shared.ts";
import { type ClaimedDelivery, recordCoverage } from "./alert-queue.ts";
import type { HandledPayload } from "./bots.ts";
import { chatLinkUrl, createChatLink, pruneChatLinks } from "./chat-link.ts";
import {
  type AlertScope,
  alertDelivery,
  conversation,
  type EventKind,
  event,
  type MESSAGE_KINDS,
  type MessagePayload,
  message,
  type NativePushProvider,
  nativePushDevice,
  operator,
  pushSubscription,
  senderAddress,
  session,
  telegramChat,
  visitor,
  widgetSettings,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import {
  type Database,
  enterWorkspace,
  type Transaction,
  welcomeAccess,
  withWorkspace,
  workspaceAccess,
  writable,
} from "./db/tenant.ts";
import { emailAddressHash } from "./identity.ts";
import { createReplyAddress, pruneReplyAddresses } from "./inbound-email.ts";
import { waitingByWorkspace } from "./inbox-queries.ts";
import { prunePageViews } from "./journey.ts";
import { EMAIL_COLORS, letter, letterHtml, mailParagraphs } from "./letter.ts";
import type { NamedAddress } from "./mailer.ts";
import {
  authorNames,
  conversationHasTestVisitor,
  conversationVisitor,
  filename,
  isChat,
  isNotOutbound,
  joinVisitor,
  mayGoByEmail,
  messageAuthors,
  messageColumns,
  type Quote,
  type StatusPayload,
  visitorQuote,
} from "./messages.ts";
import type { NativePush, NativePushPayload } from "./native-push.ts";
import { pruneOutboundBodies } from "./outbound.ts";
import { imageUrls } from "./public-images.ts";
import type { AlertSaid, AlertVisitor, Push, PushPayload } from "./push.ts";
import { pruneSiteHours } from "./site-hours.ts";
import type { TelegramBot } from "./telegram-bot.ts";
import { MINUTE_MS } from "./time.ts";
import { requestedTranscriptRows, transcriptPlan, transcriptRows } from "./transcripts.ts";
import { countTrialEmail, readTrial, visitorWrote } from "./trial.ts";
import {
  emailRoom,
  emailStopped,
  emailStopUrl,
  isEmailOnly,
  newestThatFit,
  quotedHtml,
  quotedText,
  sentToday,
  VISITOR_EMAILS_PER_DAY,
  type VisitorLinks,
  visitorAuthorName,
  visitorLetterHtml,
  visitorLetterText,
} from "./visitor-email.ts";
import { type VisitorWords, visitorWords } from "./visitor-words.ts";
import { waitAlertTime } from "./wait-time.ts";

// A failed send retries after 30 seconds, doubling each time, and stops after this many attempts.
export const MAX_ATTEMPTS = 6;
// An email to an operator per conversation, so a burst of messages sends one.
const OPERATOR_EMAIL_GAP_MS = 15 * MINUTE_MS;
// The gap between reply emails, because anyone can type someone else's address into the widget.
const REPLY_EMAIL_GAP_MS = 15 * MINUTE_MS;
const REPLIES_IN_EMAIL = 5;
// For someone who has only email. The email says how many older ones are in the chat.
const REPLIES_IN_ONLY_EMAIL = 100;
// A reply email due while a transcript waits looks again this long after the transcript is due.
const AFTER_TRANSCRIPT_MS = 30_000;
const PUSH_BODY_CHARACTERS = 200;
const PRUNE_BATCH = 1000;

// Every string a person reads has a key, so a locale can be added later.
const text = {
  anImage: "Sent an image.",
  aFile: (name: string | null) => (name === null ? "Sent a file." : `Sent the file ${name}.`),
  visitor: "A visitor",
  someone: "A teammate",
  testTitle: "Dinghy",
  testBody: "Alerts work on this device.",
  operatorSubject: (name: string) => `New message in ${name}`,
  handoffSubject: (name: string) => `A bot handed a conversation to your team in ${name}`,
  handoffWrote: (place: string) => `A bot handed a conversation in ${place} to a person:`,
  operatorWrote: (who: string, place: string) => `${who} wrote in ${place}:`,
  mentionSubject: (who: string, place: string) => `${who} mentioned you in ${place}`,
  mentionWrote: (who: string, place: string) => `${who} mentioned you in a note in ${place}:`,
  mentionPush: (who: string, note: string) => `${who} mentioned you: ${note}`,
  waitingSubject: (waited: string, place: string) =>
    `A visitor has waited ${waited} for a reply in ${place}`,
  waitingWrote: (who: string, waited: string, place: string) =>
    `${who} has waited ${waited} for a reply in ${place}:`,
  waitingPush: (waited: string, words: string) => `Waiting ${waited} for a reply: ${words}`,
  operatorOpen: "Open the conversation",
  operatorWhy:
    "You get these because email alerts are on for you. You can turn them off in Settings, " +
    "under Alerts.",
};

export const testPayload = (id: string): PushPayload => ({
  title: text.testTitle,
  body: text.testBody,
  tag: `test:${id}`,
  url: "/",
});

const threadPath = (workspaceId: string, conversationId: string) =>
  `/?workspace=${workspaceId}&conversation=${conversationId}`;

/** A reply as an email to the visitor shows it. */
interface Written {
  author: string;
  body: string | null;
  kind: (typeof message.$inferSelect)["kind"];
  /** A file's name. Null for any other message, and once the file was removed. */
  filename: string | null;
  quote: Quote | null;
}

/** A message's words in an alert: its text, or what stands in for its image or its file. */
const messageText = (
  said: Pick<Written, "body" | "kind" | "filename">,
  words: Pick<VisitorWords, "aFile" | "anImage">,
) => (said.kind === "file" ? words.aFile(said.filename) : (said.body ?? words.anImage));

/** The ways an alert reaches an operator's devices and chat. Each one is off when unset. */
export interface Senders {
  push?: Push | undefined;
  nativePush?: NativePush | undefined;
  telegram?: TelegramBot | undefined;
}

/** Sends to each of the operator's devices and their Telegram chat. One that is gone is deleted. */
export async function sendToOperator(
  db: Database,
  { push, nativePush, telegram }: Senders,
  operatorId: string,
  payload: PushPayload,
  signal?: AbortSignal,
): Promise<{ sent: number; failed: number }> {
  const webTargets =
    push === undefined
      ? []
      : await db.select().from(pushSubscription).where(eq(pushSubscription.operatorId, operatorId));
  const nativeTargets =
    nativePush === undefined
      ? []
      : await db
          .select()
          .from(nativePushDevice)
          .innerJoin(
            session,
            and(
              eq(session.id, nativePushDevice.sessionId),
              eq(session.userId, nativePushDevice.operatorId),
              gt(session.expiresAt, new Date()),
            ),
          )
          .innerJoin(
            operator,
            and(
              eq(operator.id, session.userId),
              or(eq(operator.twoFactorOn, false), isNotNull(session.twoFactorAt)),
            ),
          )
          .where(
            and(
              eq(nativePushDevice.operatorId, operatorId),
              inArray(nativePushDevice.provider, [...nativePush.providers]),
            ),
          );
  const chats =
    telegram === undefined
      ? []
      : await db
          .select({ chatId: telegramChat.chatId })
          .from(telegramChat)
          .where(eq(telegramChat.operatorId, operatorId));
  const { details, ...devicePayload } = payload;
  const nativePayload: NativePushPayload = {
    ...devicePayload,
    operatorId,
    canReply: details?.kind === "message" || details?.kind === "waiting",
  };
  if (nativeTargets.length > 0 && payload.conversationId !== undefined) {
    const workspaces = await waitingByWorkspace(db, operatorId);
    nativePayload.badge = workspaces.reduce((sum, { waiting }) => sum + waiting, 0);
  }
  const {
    workspaceId: _workspaceId,
    conversationId: _conversationId,
    ...webPayload
  } = devicePayload;
  const results = await Promise.all([
    ...webTargets.map(async (target) => {
      const result = await push?.send(target, webPayload, signal);
      if (result === "gone") {
        await db.delete(pushSubscription).where(eq(pushSubscription.id, target.id));
      }
      return result ?? "failed";
    }),
    ...nativeTargets.map(async ({ native_push_device: target }) => {
      const result = await nativePush?.send(target, nativePayload, signal);
      if (result === "gone") {
        await db
          .delete(nativePushDevice)
          .where(
            and(
              eq(nativePushDevice.id, target.id),
              eq(nativePushDevice.operatorId, target.operatorId),
              eq(nativePushDevice.sessionId, target.sessionId),
              eq(nativePushDevice.provider, target.provider),
              eq(nativePushDevice.token, target.token),
            ),
          );
      }
      return result ?? "failed";
    }),
    ...chats.map(async ({ chatId }) => {
      const result = await telegram?.send(chatId, payload, signal);
      if (result === "gone") {
        await db
          .delete(telegramChat)
          .where(and(eq(telegramChat.operatorId, operatorId), eq(telegramChat.chatId, chatId)));
      }
      return result ?? "failed";
    }),
  ]);
  return {
    sent: results.filter((result) => result === "sent").length,
    failed: results.filter((result) => result === "failed").length,
  };
}

export interface Channels {
  /** Web push is configured. */
  push: boolean;
  nativePushProviders?: readonly NativePushProvider[];
  telegram: boolean;
  email: boolean;
}

export type DeliveryRow = typeof alertDelivery.$inferInsert;
export type DeliveryBase = Pick<
  DeliveryRow,
  "workspaceId" | "eventSeq" | "conversationId" | "messageId"
>;

/**
 * The current members that `picked` names, or all of them, with whether each can get a push, on a
 * device of theirs or in their Telegram chat, and wants an email.
 */
export async function alertReach(
  tx: Transaction,
  channels: Channels,
  workspaceId: string,
  picked: SQL | undefined,
) {
  // One row per member, however many devices they use. Check only enabled channels.
  const id = workspaceMember.operatorId;
  const providers = channels.nativePushProviders ?? [];
  const reachable = or(
    channels.push
      ? exists(
          tx
            .select({ id: pushSubscription.operatorId })
            .from(pushSubscription)
            .where(eq(pushSubscription.operatorId, id)),
        )
      : undefined,
    providers.length > 0
      ? exists(
          tx
            .select({ id: nativePushDevice.operatorId })
            .from(nativePushDevice)
            .innerJoin(
              session,
              and(
                eq(session.id, nativePushDevice.sessionId),
                eq(session.userId, nativePushDevice.operatorId),
                gt(session.expiresAt, new Date()),
              ),
            )
            .innerJoin(
              operator,
              and(
                eq(operator.id, session.userId),
                or(eq(operator.twoFactorOn, false), isNotNull(session.twoFactorAt)),
              ),
            )
            .where(
              and(
                eq(nativePushDevice.operatorId, id),
                inArray(nativePushDevice.provider, [...providers]),
              ),
            ),
        )
      : undefined,
    channels.telegram
      ? exists(
          tx
            .select({ id: telegramChat.operatorId })
            .from(telegramChat)
            .where(eq(telegramChat.operatorId, id)),
        )
      : undefined,
  );
  return tx
    .select({
      operatorId: id,
      email: channels.email ? workspaceMember.alertEmail : sql<boolean>`false`,
      push: sql<boolean>`${reachable ?? sql`false`}`,
      scope: workspaceMember.alertScope,
      isPaused: alertsPaused(),
    })
    .from(workspaceMember)
    .innerJoin(operator, eq(operator.id, id))
    .where(
      and(eq(workspaceMember.workspaceId, workspaceId), isNull(workspaceMember.removedAt), picked),
    );
}

interface AlertChoice {
  operatorId: string;
  scope: AlertScope;
  isPaused: boolean;
}

const alertsPaused = () => sql<boolean>`${workspaceMember.alertPauseAway} and ${operator.away}`;

/** Whether a member chose alerts for a conversation with this assignee. Mentions do not ask. */
export const wantsAlert = ({ operatorId, scope, isPaused }: AlertChoice, assignee: string | null) =>
  !isPaused &&
  scope !== "mentions" &&
  (scope === "all" || assignee === null || assignee === operatorId);

/** A delivery about a conversation, with the member it is assigned to. */
export type AssignedBase = DeliveryBase & { assignee: string | null };

/**
 * A visitor wrote, or a bot handed a conversation off: a push and an email for each member who can
 * get them and chose alerts for such a conversation. `only` names one member to alert.
 */
async function operatorAlertRows(
  tx: Transaction,
  channels: Channels,
  bases: AssignedBase[],
  only: string | null = null,
): Promise<DeliveryRow[]> {
  const first = bases[0];
  if (!first) return [];
  const { workspaceId } = first;
  const rows: DeliveryRow[] = [];
  const members = await alertReach(
    tx,
    channels,
    workspaceId,
    only === null ? undefined : eq(workspaceMember.operatorId, only),
  );
  const recentEmails = members.some((member) => member.email)
    ? await tx
        .select({
          operatorId: alertDelivery.operatorId,
          conversationId: alertDelivery.conversationId,
        })
        .from(alertDelivery)
        .where(
          and(
            eq(alertDelivery.workspaceId, workspaceId),
            inArray(
              alertDelivery.conversationId,
              bases.map((base) => base.conversationId),
            ),
            eq(alertDelivery.channel, "email"),
            isNotNull(alertDelivery.operatorId),
            gt(alertDelivery.createdAt, new Date(Date.now() - OPERATOR_EMAIL_GAP_MS)),
          ),
        )
    : [];
  // The gap is per operator and conversation, including emails made earlier in this batch.
  const emailed = new Set(recentEmails.map((row) => `${row.conversationId}:${row.operatorId}`));
  for (const { assignee, ...base } of bases) {
    for (const member of members) {
      if (!wantsAlert(member, assignee)) continue;
      const { operatorId, push, email } = member;
      if (push) rows.push({ ...base, operatorId, channel: "push" });
      if (!email) continue;
      const key = `${base.conversationId}:${operatorId}`;
      if (emailed.has(key)) continue;
      emailed.add(key);
      rows.push({ ...base, operatorId, channel: "email" });
    }
  }
  return rows;
}

/**
 * A note mentions members: a push and an email for each of them who can get them, assigned or not.
 * Each mention is meant, so no gap between emails holds one back.
 */
async function mentionRows(
  tx: Transaction,
  channels: Channels,
  base: DeliveryBase,
  mentioned: string[],
): Promise<DeliveryRow[]> {
  if (mentioned.length === 0) return [];
  const members = await alertReach(
    tx,
    channels,
    base.workspaceId,
    inArray(workspaceMember.operatorId, mentioned),
  );
  return members.flatMap(({ operatorId, push, email }): DeliveryRow[] => [
    ...(push ? [{ ...base, operatorId, channel: "mention_push" as const }] : []),
    ...(email ? [{ ...base, operatorId, channel: "mention_email" as const }] : []),
  ]);
}

/** How long a reply waits before it goes by email. Never (0) is for people who have the chat. */
export const replyDelay = sql<number>`case
  when ${workspace.replyEmailDelayMinutes} = 0 and ${isEmailOnly()}
  then ${DEFAULT_REPLY_EMAIL_DELAY_MINUTES}::int else ${workspace.replyEmailDelayMinutes} end`;

/**
 * An operator wrote: one delayed email to the visitor, within the limits on reply emails. With
 * `isRetry`, the operator asked to send a failed one again, so it does not wait for more replies.
 */
async function replyEmailRows(
  tx: Transaction,
  base: DeliveryBase,
  isRetry = false,
): Promise<DeliveryRow[]> {
  const { workspaceId, conversationId } = base;
  const [target] = await tx
    .select({
      id: visitor.id,
      email: visitor.email,
      delay: replyDelay,
      isEmailOnly: isEmailOnly(),
    })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .innerJoin(workspace, eq(workspace.id, conversation.workspaceId))
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  if (!target || target.email === null || target.delay === 0) return [];
  const delayMs = isRetry ? 0 : target.delay * MINUTE_MS;
  if (await emailStopped(tx, workspaceId, target.email)) return [];
  const now = Date.now();
  const unfinished = and(
    eq(alertDelivery.workspaceId, workspaceId),
    eq(alertDelivery.visitorId, target.id),
    eq(alertDelivery.channel, "email"),
    isNull(alertDelivery.finishedAt),
  );
  const open = await tx
    .select({ claimedUntil: alertDelivery.claimedUntil })
    .from(alertDelivery)
    .where(unfinished);
  // A worker may already have read this row's text, so it cannot carry this reply.
  const sending = open.filter((row) => (row.claimedUntil?.getTime() ?? 0) > now).length;
  // An open row reads every unread reply when it is planned, so it carries the failed one too.
  if (isRetry && open.length > 0) return [];
  // A row still waiting will carry this reply too, because it reads what is unread at send. The
  // reply that joins it gets the same wait as the first one.
  if (sending < open.length) {
    await tx
      .update(alertDelivery)
      .set({
        nextAttemptAt: sql`greatest(${alertDelivery.nextAttemptAt}, ${new Date(now + delayMs).toISOString()}::timestamptz)`,
      })
      .where(unfinished);
    return [];
  }
  // Transcripts count toward the daily limit, as the planner counts them, and only reply emails
  // set the gap.
  const sent = await sentToday(tx, workspaceId, target.id);
  // Someone who has only email gets the reply once their address has room again.
  if (!target.isEmailOnly && sent.length + sending >= VISITOR_EMAILS_PER_DAY) return [];
  const lastReplyEmail = sent.find((row) => row.channel === "email");
  const last = sending > 0 ? now : (lastReplyEmail?.finishedAt.getTime() ?? 0);
  const row: DeliveryRow = {
    ...base,
    visitorId: target.id,
    channel: "email",
    nextAttemptAt: new Date(Math.max(now + delayMs, last + REPLY_EMAIL_GAP_MS)),
  };
  return [row];
}

// A small burst shares one recipient lookup. Never wait for more messages to fill it.
const ALERT_BATCH_SIZE = 8;
// Bound the number of Postgres parameters even for a team with thousands of recipients.
const DELIVERY_INSERT_SIZE = 1000;

/** Adds the deliveries that are not there yet, so a repeated step alerts nobody twice. */
export async function insertDeliveries(tx: Transaction, rows: DeliveryRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += DELIVERY_INSERT_SIZE) {
    await tx
      .insert(alertDelivery)
      .values(rows.slice(i, i + DELIVERY_INSERT_SIZE))
      .onConflictDoNothing();
  }
}

/** Clear the flags and create the deliveries together, so a crash repeats the whole step. */
export function fanOutAlerts(
  db: Database,
  channels: Channels,
  remaining = ALERT_BATCH_SIZE,
): Promise<number> {
  return db.transaction(async (tx) => {
    const limit = Math.min(remaining, ALERT_BATCH_SIZE);
    // Lock the oldest available event, then only its workspace's neighbours. While this worker
    // waits for an email limit, another worker can still claim the next workspace's event.
    const candidates = () =>
      tx
        .select({ workspaceId: event.workspaceId, seq: event.seq })
        .from(event)
        .where(eq(event.needsAlert, true))
        .orderBy(event.createdAt);
    const head = tx.$with("head").as(candidates().limit(1).for("update", { skipLocked: true }));
    // Bound the lookahead before filtering by workspace. The queue is indexed by time.
    const nearby = candidates().limit(limit).as("nearby");
    const keys = tx
      .select()
      .from(head)
      .union(
        tx
          .select({ workspaceId: nearby.workspaceId, seq: nearby.seq })
          .from(nearby)
          .innerJoin(head, eq(nearby.workspaceId, head.workspaceId)),
      )
      .as("keys");
    const pending = await tx
      .with(head)
      .select({
        workspaceId: event.workspaceId,
        seq: event.seq,
        kind: event.kind,
        payload: event.payload,
      })
      .from(keys)
      .innerJoin(event, and(eq(event.workspaceId, keys.workspaceId), eq(event.seq, keys.seq)))
      .where(eq(event.needsAlert, true))
      .orderBy(event.createdAt)
      .limit(limit)
      .for("update", { of: event, skipLocked: true });
    const first = pending[0];
    if (!first) return 0;
    const { workspaceId } = first;
    await enterWorkspace(tx, workspaceId);
    // The email limits read past rows and then write new ones, so two workers must take turns.
    if (channels.email)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);

    // Only consecutive visitor messages in this workspace have the same audience. A handoff,
    // a note, a transcript or an operator reply still takes its own turn.
    const bases: DeliveryBase[] = [];
    for (const next of pending) {
      const payload = next.payload as
        | MessagePayload
        | StatusPayload
        | Extract<HandledPayload, { change: "handoff" }>;
      if (next.kind !== first.kind) break;
      bases.push({
        workspaceId,
        eventSeq: next.seq,
        conversationId: payload.conversationId,
        messageId: payload.messageId,
      });
      if (first.kind !== "message.created") break;
    }

    const written = await tx
      .select({
        id: message.id,
        kind: message.kind,
        authorVisitorId: message.authorVisitorId,
        deletedAt: message.deletedAt,
        fromTest: conversationHasTestVisitor(sql`${conversation}`),
        assignee: conversation.assigneeOperatorId,
      })
      .from(message)
      .innerJoin(conversation, joinConversation())
      .where(
        and(
          eq(message.workspaceId, workspaceId),
          inArray(
            message.id,
            bases.map((base) => base.messageId),
          ),
        ),
      );
    const byId = new Map(written.map((row) => [row.id, row]));
    const visitorMessages: AssignedBase[] = [];
    const completed: bigint[] = [];
    let rows: DeliveryRow[] = [];
    for (const base of bases) {
      const row = byId.get(base.messageId);
      // The message is authoritative, even if an old event describes a different author.
      if (
        row &&
        (first.kind !== "message.created" || row.kind === "note" || row.authorVisitorId === null)
      ) {
        if (completed.length > 0) break;
        rows = await eventRows(
          tx,
          first.kind,
          row,
          (first.payload as MessagePayload).mentions ?? [],
          channels,
          base,
        );
        completed.push(base.eventSeq);
        break;
      }
      if (row && !row.fromTest && row.deletedAt === null)
        visitorMessages.push({ ...base, assignee: row.assignee });
      completed.push(base.eventSeq);
    }
    if (visitorMessages.length) rows = await operatorAlertRows(tx, channels, visitorMessages);
    await insertDeliveries(tx, rows);
    await tx
      .update(event)
      .set({ needsAlert: false })
      .where(and(eq(event.workspaceId, workspaceId), inArray(event.seq, completed)));
    return completed.length;
  });
}

/**
 * The rows one event makes: a message alerts the other side, a close or a request a transcript, a
 * retry a reply email, and a handoff the people who take over.
 */
async function eventRows(
  tx: Transaction,
  kind: EventKind,
  written: {
    kind: (typeof MESSAGE_KINDS)[number];
    deletedAt: Date | null;
    fromTest: boolean;
    assignee: string | null;
  },
  /** The members a note's event alerts. */
  mentioned: string[],
  channels: Channels,
  base: DeliveryBase,
): Promise<DeliveryRow[]> {
  if (written.fromTest) return [];
  switch (kind) {
    case "conversation.handled": {
      // A bot handed the conversation to its assignee, or to every member when it has none.
      const { assignee } = written;
      return operatorAlertRows(tx, channels, [{ ...base, assignee }], assignee);
    }
    case "conversation.closed":
      return channels.email ? transcriptRows(tx, base) : [];
    case "transcript.requested":
      return channels.email ? requestedTranscriptRows(tx, base) : [];
    case "reply_email.requested":
      return channels.email && written.deletedAt === null ? replyEmailRows(tx, base, true) : [];
    case "message.updated":
      // Only an edit that newly mentions members asks for alerts.
      return written.deletedAt === null ? mentionRows(tx, channels, base, mentioned) : [];
    case "message.created":
      // A message deleted before this step has nothing to alert about.
      if (written.deletedAt !== null) return [];
      if (written.kind === "note") return mentionRows(tx, channels, base, mentioned);
      return channels.email ? replyEmailRows(tx, base) : [];
    default:
      return [];
  }
}

export type AlertPlan =
  | { channel: "push"; operatorId: string; payload: PushPayload }
  | {
      channel: "email";
      /** The workspace's own address, once it works. Without it, the server's address sends. */
      from?: string | undefined;
      to: string;
      subject: string;
      text: string;
      /** A second version for mail apps that show HTML, with the replies' formatting. */
      html?: string;
      stopUrl?: string;
      /** The visitor's reply address, with the workspace's name, when replies by email are on. */
      replyTo?: NamedAddress | undefined;
      /** The first and last message a visitor's email carries, which the plan records. */
      carries?: { fromSeq: bigint; toSeq: bigint };
    }
  | {
      channel: "later";
      until: Date;
      /** A Cloud free trial sent its emails of the day. */
      isTrialFull?: boolean;
    };

/** The workspace that a visitor's email comes from, as its header shows it. */
export interface Place {
  name: string;
  logoUrl: string | null;
}

export interface PlanOptions {
  publicUrl: string;
  secret: string;
  /** Where the workspace's logo is served: the image origin, or the app's. */
  uploadsOrigin: string;
  /** The domain of reply addresses. Without it, a visitor's email takes no replies. */
  inboundDomain?: string | undefined;
  /** Whether the server can send from a workspace's own address. */
  hasOwnSenders?: boolean;
}

/** Reads what this row should send now, or null if it should send nothing. */
export function planDelivery(
  db: Database,
  row: ClaimedDelivery,
  options: PlanOptions,
): Promise<AlertPlan | null> {
  const { workspaceId, conversationId } = row;
  const { publicUrl } = options;
  return withWorkspace(db, workspaceId, async (tx) => {
    const [written] = await tx
      .select({
        name: workspace.name,
        publicKey: workspace.publicKey,
        logoUpdatedAt: widgetSettings.logoUpdatedAt,
        emailsRestrictedAt: workspace.emailsRestrictedAt,
        senderAddress: senderAddress.address,
        body: message.body,
        kind: message.kind,
        filename: filename(),
        deletedAt: message.deletedAt,
        authorOperatorId: message.authorOperatorId,
        authorApiKeyId: message.authorApiKeyId,
        createdAt: message.createdAt,
      })
      .from(workspace)
      .innerJoin(message, and(eq(message.workspaceId, workspace.id), eq(message.id, row.messageId)))
      .leftJoin(widgetSettings, eq(widgetSettings.workspaceId, workspace.id))
      .leftJoin(
        senderAddress,
        and(eq(senderAddress.workspaceId, workspace.id), eq(senderAddress.status, "ready")),
      )
      .where(eq(message.workspaceId, workspaceId));
    if (written === undefined) return null;
    const from: Place = {
      name: written.name,
      logoUrl: imageUrls(options.uploadsOrigin).logo(written.publicKey, written.logoUpdatedAt),
    };
    // The workspace was suspended or closed while this waited. A read-only one still alerts its
    // members about their chat with Dinghy's founder.
    const access = await welcomeAccess(tx, workspaceId, await workspaceAccess(tx, workspaceId));
    if (access === "suspended" || access === "deleted") return null;
    if (row.visitorId !== null) {
      if (!writable(access)) return null;
      const isFromTrial = (await readTrial(tx, workspaceId)) !== null;
      const isRestricted = written.emailsRestrictedAt !== null;
      // Then only emails that a visitor can expect go out.
      const onlyReplies = isFromTrial || isRestricted;
      if (onlyReplies && !(await visitorWrote(tx, workspaceId, row.visitorId))) return null;
      const [target] = await tx
        .select({ email: visitor.email, delay: replyDelay, isEmailOnly: isEmailOnly() })
        .from(visitor)
        .innerJoin(workspace, eq(workspace.id, visitor.workspaceId))
        .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, row.visitorId)));
      // A workspace can turn off reminders while a send or retry waits.
      if (row.channel === "email" && target?.delay === 0) return null;
      if (target === undefined || target.email === null) return null;
      const recipientHash = emailAddressHash(target.email);
      const room = await emailRoom(tx, workspaceId, recipientHash);
      // The chat has a reply that is skipped, unless the visitor has only email.
      const canSkip = row.channel === "transcript" || !target.isEmailOnly;
      if (room?.isAddressFull && canSkip) return null;
      if (room !== null) return { channel: "later", until: room.until };
      // A reply email is not skipped when its own reply was deleted: it carries every unread one.
      const plan =
        row.channel === "transcript"
          ? await transcriptPlan(tx, row, row.visitorId, from, options, onlyReplies)
          : await replyEmailPlan(tx, row, row.visitorId, from, options, onlyReplies);
      if (plan?.channel !== "email") return plan;
      const trialFullUntil = isFromTrial ? await countTrialEmail(tx, workspaceId) : null;
      if (trialFullUntil !== null) {
        return { channel: "later", until: trialFullUntil, isTrialFull: true };
      }
      if (plan.carries !== undefined) {
        await recordCoverage(tx, row, plan.carries, recipientHash);
      }
      const ownAddress = options.hasOwnSenders && !isRestricted ? written.senderAddress : null;
      return { ...plan, from: ownAddress ?? undefined };
    }
    const threadUrl = new URL(threadPath(workspaceId, conversationId), publicUrl).href;
    const handoff = await handoffNote(tx, workspaceId, row.eventSeq);
    if (handoff !== null) {
      return operatorPlan(tx, row, from, { kind: "handoff", note: handoff }, threadUrl);
    }
    // A message deleted while its alert waited has nothing to alert about.
    if (written.deletedAt !== null) return null;
    if (row.channel === "mention_push" || row.channel === "mention_email") {
      const names = await authorNames(tx, workspaceId, [written]);
      const author = written.authorOperatorId ?? written.authorApiKeyId;
      const by = (author === null ? undefined : names.get(author)) ?? text.someone;
      const note = written.body ?? "";
      return operatorPlan(tx, row, from, { kind: "mention", note, by }, threadUrl);
    }
    const said = messageSaid(written);
    if (row.channel === "wait_push" || row.channel === "wait_email") {
      const now = Date.now();
      const time = await waitAlertTime(tx, row, now);
      if (time === null) return null;
      if (time > now) return { channel: "later", until: new Date(time) };
      const waited = waitedFor(Date.now() - written.createdAt.getTime());
      return operatorPlan(tx, row, from, { ...said, kind: "waiting", waited }, threadUrl);
    }
    return operatorPlan(tx, row, from, said, threadUrl);
  });
}

/** When the visitor's transcript that has not finished is due, or null with none. */
async function waitingTranscript(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
): Promise<Date | null> {
  const [found] = await tx
    .select({
      due: sql<string>`greatest(${alertDelivery.nextAttemptAt}, ${alertDelivery.claimedUntil}, now())`,
    })
    .from(alertDelivery)
    .where(
      and(
        eq(alertDelivery.workspaceId, workspaceId),
        eq(alertDelivery.visitorId, visitorId),
        eq(alertDelivery.channel, "transcript"),
        isNull(alertDelivery.finishedAt),
      ),
    )
    .orderBy(desc(alertDelivery.nextAttemptAt))
    .limit(1);
  return found === undefined ? null : new Date(found.due);
}

/** A sent transcript of the message's conversation carried this message. */
const carriedByTranscript = (workspaceId: string, visitorId: string) =>
  sql`(select 1 from ${alertDelivery} as carried
       where carried.workspace_id = ${workspaceId} and carried.visitor_id = ${visitorId}
         and carried.channel = 'transcript' and carried.outcome = 'sent'
         and carried.conversation_id = ${message.conversationId}
         and ${message.seq} between carried.covered_from_seq and carried.covered_to_seq)`;

/**
 * When the claim of another reply email to this visitor ends, if one is being sent now. A failed try
 * can come due with the email of a later reply, and both would carry the same replies. The lock
 * makes two workers that plan at once take turns, until this plan's range is recorded.
 */
async function otherReplyEmail(tx: Transaction, row: ClaimedDelivery, visitorId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${visitorId}))`);
  const [other] = await tx
    .select({ until: alertDelivery.claimedUntil })
    .from(alertDelivery)
    .where(
      and(
        eq(alertDelivery.workspaceId, row.workspaceId),
        eq(alertDelivery.visitorId, visitorId),
        eq(alertDelivery.channel, "email"),
        ne(alertDelivery.id, row.id),
        isNull(alertDelivery.finishedAt),
        isNotNull(alertDelivery.coveredToSeq),
        gt(alertDelivery.claimedUntil, sql`now()`),
      ),
    )
    .limit(1);
  return other?.until ?? null;
}

const joinConversation = () =>
  and(
    eq(conversation.workspaceId, message.workspaceId),
    eq(conversation.id, message.conversationId),
  );

async function countReplies(tx: Transaction, unread: SQL | undefined, before: bigint) {
  const [found] = await tx
    .select({ total: count() })
    .from(message)
    .innerJoin(conversation, joinConversation())
    .where(and(unread, lt(message.seq, before)));
  return found?.total ?? 0;
}

/**
 * The email to a visitor with every reply they have not read, unless a limit says later. A transcript
 * still waiting goes first, and the replies a sent transcript carried are left out, so the visitor
 * never gets the same reply twice. When the transcript fails or is cancelled, this carries them.
 */
async function replyEmailPlan(
  tx: Transaction,
  row: ClaimedDelivery,
  visitorId: string,
  place: Place,
  { publicUrl, secret, inboundDomain }: PlanOptions,
  onlyReplies: boolean,
): Promise<AlertPlan | null> {
  const { workspaceId } = row;
  const sending = await otherReplyEmail(tx, row, visitorId);
  if (sending !== null) return { channel: "later", until: sending };
  const [target] = await tx
    .select({
      email: visitor.email,
      lastReadSeq: visitor.lastReadSeq,
      emailedSeq: visitor.emailedSeq,
      locale: visitor.locale,
      isEmailOnly: isEmailOnly(),
    })
    .from(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId)));
  if (target === undefined || target.email === null) return null;
  if (await emailStopped(tx, workspaceId, target.email)) return null;
  const transcriptDue = await waitingTranscript(tx, workspaceId, visitorId);
  if (transcriptDue !== null) {
    return { channel: "later", until: new Date(transcriptDue.getTime() + AFTER_TRANSCRIPT_MS) };
  }
  const unread = and(
    eq(message.workspaceId, workspaceId),
    eq(conversation.visitorId, visitorId),
    isNull(message.authorVisitorId),
    isChat(),
    isNull(message.deletedAt),
    isNull(message.readAt),
    gt(message.seq, sql`greatest(${target.lastReadSeq}::bigint, ${conversation.visitorReadSeq})`),
    // Nothing marks a reply read for someone who has only email, so the positions that their
    // emails reached say what they have. The rows behind carriedByTranscript are pruned.
    target.isEmailOnly
      ? gt(
          message.seq,
          sql`greatest(${target.emailedSeq}::bigint, coalesce(${conversation.transcriptSentSeq}, 0))`,
        )
      : notExists(carriedByTranscript(workspaceId, visitorId)),
    onlyReplies ? isNotOutbound() : mayGoByEmail(),
  );
  // Every unread reply to this visitor, because other replies waited for this row to send. The key
  // share lock makes an edit or a delete wait until this email's range is recorded. It is no
  // stronger, so a read or a resent quote, which update other columns, never waits in a cycle.
  const replies = await tx
    .select({
      seq: message.seq,
      conversationId: message.conversationId,
      body: message.body,
      kind: message.kind,
      filename: filename(),
      replyTo: messageColumns.replyTo,
      authorVisitorId: message.authorVisitorId,
      authorOperatorId: message.authorOperatorId,
      authorApiKeyId: message.authorApiKeyId,
    })
    .from(message)
    .innerJoin(conversation, joinConversation())
    .where(unread)
    // The chat shows what does not fit.
    .orderBy(desc(message.seq))
    .limit(target.isEmailOnly ? REPLIES_IN_ONLY_EMAIL : REPLIES_IN_EMAIL)
    .for("key share", { of: message });
  // The visitor came back and read everything, or a transcript carried it.
  const newest = replies[0]?.conversationId;
  if (newest === undefined) return null;
  // Fan-out set the due time, but a slow retry of an earlier row can have sent since then.
  const sent = await sentToday(tx, workspaceId, visitorId);
  if (!target.isEmailOnly && sent.length >= VISITOR_EMAILS_PER_DAY) return null;
  const lastReplyEmail = sent.find((one) => one.channel === "email");
  const earliest = (lastReplyEmail?.finishedAt.getTime() ?? 0) + REPLY_EMAIL_GAP_MS;
  if (earliest > Date.now()) return { channel: "later", until: new Date(earliest) };
  const stopUrl = emailStopUrl(publicUrl, secret, workspaceId, target.email);
  // The email can carry replies from several of the visitor's conversations, and its one link and
  // one reply address both go to the conversation of the newest.
  // A new link for each email. Older ones keep working until they expire.
  const chatUrl = chatLinkUrl(publicUrl, await createChatLink(tx, workspaceId, visitorId, newest));
  const replyTo =
    inboundDomain === undefined
      ? undefined
      : {
          name: place.name,
          address: await createReplyAddress(tx, workspaceId, visitorId, newest, inboundDomain),
        };
  const authors = await messageAuthors(tx, workspaceId, replies);
  const words = visitorWords(target.locale);
  const asWritten = (reply: (typeof replies)[number]) => ({
    author: visitorAuthorName(reply, authors, place.name, words),
    body: reply.body,
    kind: reply.kind,
    filename: reply.filename,
    quote: visitorQuote(reply.replyTo),
  });
  // Someone who has only email is told what the email leaves out. The chat shows it to the others.
  const kept = target.isEmailOnly
    ? newestThatFit(replies, (reply) => {
        const written = asWritten(reply);
        const body = messageText(written, words);
        return replyHtml({ ...written, body }, undefined, chatUrl, words);
      })
    : replies.reverse();
  const oldest = kept[0]?.seq ?? 0n;
  const leftOut = target.isEmailOnly ? await countReplies(tx, unread, oldest) : 0;
  return {
    channel: "email",
    to: target.email,
    ...replyLetter(
      place,
      kept.map(asWritten),
      { chatUrl, stopUrl, canReply: replyTo !== undefined },
      words,
      leftOut,
    ),
    stopUrl,
    replyTo,
    carries: { fromSeq: oldest, toSeq: kept.at(-1)?.seq ?? 0n },
  };
}

// The quiet line above a chat bubble that says who wrote it.
const authorLineHtml = (words: string, top: number) =>
  `<p style="margin:${top}px 0 6px;color:${EMAIL_COLORS.muted};font-size:13px">${escapeHtml(words)}</p>`;

/** A message in an email's HTML: a chat bubble around its HTML. */
const bubbleHtml = (html: string) =>
  '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:8px"><tr>' +
  `<td style="background:${EMAIL_COLORS.bubble};border-radius:4px 18px 18px 18px;padding:12px 16px 4px;font-size:16px;line-height:1.45">` +
  `${html}</td></tr></table>`;

/**
 * A reply in the HTML: its bubble, under who replied when the reply before it had another author,
 * as a chat groups one person's messages. Its Markdown shows as formatting, and a file as its name,
 * which links to the chat, because an email never carries the file itself.
 */
const replyHtml = (
  reply: Omit<Written, "body"> & { body: string },
  previous: { author: string } | undefined,
  chatUrl: string,
  words: VisitorWords,
) =>
  (previous?.author === reply.author
    ? ""
    : authorLineHtml(words.replied(reply.author), previous === undefined ? 0 : 12)) +
  bubbleHtml(
    quotedHtml(
      reply.quote,
      mailParagraphs(
        reply.kind === "file"
          ? `<p><a href="${escapeHtml(chatUrl)}">${escapeHtml(reply.body)}</a></p>`
          : markdownHtml(reply.body),
      ),
      words,
    ),
  );

/**
 * The reply email's words: each reply under its quote. The visitor typed this address, and nobody
 * proved it, so it greets no name. The HTML leaves out the greeting and the sign-off, because its
 * header and its subject say who wrote.
 */
export function replyLetter(
  place: Place,
  replies: Written[],
  links: VisitorLinks,
  words: VisitorWords,
  /** The older replies that did not fit, for someone who sees no chat. */
  leftOut = 0,
): { subject: string; text: string; html: string } {
  const written = replies.map((reply) => ({
    ...reply,
    body: messageText(reply, words),
  }));
  const older = leftOut > 0 ? [words.leftOut(leftOut)] : [];
  const plain = written.map((reply) => quotedText(reply.quote, reply.body, words)).join("\n\n");
  const subject = words.replySubject(place.name);
  const paragraphs = [words.lead(subject), ...older, plain, words.answerHere(links.chatUrl)];
  const html = [
    ...older.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`),
    ...written.map((reply, index) => replyHtml(reply, written[index - 1], links.chatUrl, words)),
  ].join("");
  return {
    subject,
    text: visitorLetterText(place.name, paragraphs, links, words),
    // The replies' Markdown shows as formatting here, and stays as typed in the text version.
    html: visitorLetterHtml(
      place.name,
      html,
      { ...links, logoUrl: place.logoUrl, chatLabel: words.replyInChat },
      words,
    ),
  };
}

/**
 * The handoff note that a row's event names, or null when its event is not a handoff. The event is
 * pruned long after its alerts are sent, and without it the alert reads as a message's.
 */
async function handoffNote(tx: Transaction, workspaceId: string, eventSeq: string) {
  const [row] = await tx
    .select({ body: message.body })
    .from(event)
    .innerJoin(
      message,
      and(
        eq(message.workspaceId, event.workspaceId),
        sql`${message.id} = (${event.payload}->>'noteId')::uuid`,
      ),
    )
    .where(
      and(
        eq(event.workspaceId, workspaceId),
        eq(event.seq, BigInt(eventSeq)),
        eq(event.kind, "conversation.handled"),
      ),
    );
  return row?.body ?? null;
}

/** A message's words in an operator's alert. An image or a file has a line in its place. */
const messageSaid = (said: Pick<Written, "body" | "kind" | "filename">) => ({
  kind: "message" as const,
  text: messageText(said, text),
  isAttachment: said.kind === "file" || said.body === null,
});

/** A wait in words, such as "15 minutes" or "2 hours". */
function waitedFor(ms: number): string {
  const minutes = Math.round(ms / MINUTE_MS);
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : [Math.floor(minutes / 60), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** A push's text: what was said, and who mentioned the operator in a note. */
function pushBody(said: AlertSaid): string {
  if (said.kind === "handoff") return said.note;
  if (said.kind === "mention") return text.mentionPush(said.by, said.note);
  if (said.kind === "waiting") return text.waitingPush(said.waited, said.text);
  return said.text;
}

/** The conversation's visitor, as a chat app's alert shows them. */
async function alertVisitor(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<AlertVisitor | undefined> {
  const [found] = await tx
    .select({
      name: visitor.name,
      email: visitor.email,
      country: visitor.country,
      page: sql<string | null>`coalesce(${visitor.lastPage}, ${conversation.startedPage})`,
      isTest: visitor.isTest,
    })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  return found;
}

/** An email's subject, the line above what was said, and what was said. */
async function emailWords(
  tx: Transaction,
  { workspaceId, conversationId }: ClaimedDelivery,
  placeName: string,
  said: AlertSaid,
) {
  if (said.kind === "handoff") {
    return {
      subject: text.handoffSubject(placeName),
      wrote: text.handoffWrote(placeName),
      body: said.note,
    };
  }
  if (said.kind === "mention") {
    return {
      subject: text.mentionSubject(said.by, placeName),
      wrote: text.mentionWrote(said.by, placeName),
      body: said.note,
    };
  }
  const visitorEmail = (await conversationVisitor(tx, workspaceId, conversationId))?.email;
  if (said.kind === "waiting") {
    return {
      subject: text.waitingSubject(said.waited, placeName),
      wrote: text.waitingWrote(visitorEmail ?? text.visitor, said.waited, placeName),
      body: said.text,
    };
  }
  return {
    subject: text.operatorSubject(placeName),
    wrote: text.operatorWrote(visitorEmail ?? text.visitor, placeName),
    body: said.text,
  };
}

/** A push or an email to the operator this row is for, if they are still a member who wants it. */
async function operatorPlan(
  tx: Transaction,
  row: ClaimedDelivery,
  place: Place,
  said: AlertSaid,
  threadUrl: string,
): Promise<AlertPlan | null> {
  const placeName = place.name;
  const { workspaceId, conversationId } = row;
  const operatorId = row.operatorId;
  if (operatorId === null) return null;
  // A removed operator receives nothing, even from a row made before the removal.
  const [member] = await tx
    .select({
      email: operator.email,
      name: operator.name,
      wantsEmail: workspaceMember.alertEmail,
      scope: workspaceMember.alertScope,
      isPaused: alertsPaused(),
      assignee: conversation.assigneeOperatorId,
    })
    .from(workspaceMember)
    .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
    .innerJoin(
      conversation,
      and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)),
    )
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(workspaceMember.operatorId, operatorId),
        isNull(workspaceMember.removedAt),
      ),
    );
  if (member === undefined) return null;
  // The choice may have changed while this row waited for a retry.
  if (said.kind !== "mention" && !wantsAlert({ operatorId, ...member }, member.assignee)) {
    return null;
  }
  if (row.channel === "push" || row.channel === "mention_push" || row.channel === "wait_push") {
    const alerted = await alertVisitor(tx, workspaceId, conversationId);
    return {
      channel: "push",
      operatorId,
      payload: {
        title: placeName,
        body: Array.from(pushBody(said)).slice(0, PUSH_BODY_CHARACTERS).join(""),
        tag: `${workspaceId}:${row.eventSeq}`,
        url: threadPath(workspaceId, conversationId),
        workspaceId,
        conversationId,
        ...(alerted === undefined ? {} : { details: { ...said, visitor: alerted } }),
      },
    };
  }
  // The operator may have turned email off while this row waited for a retry.
  if (!member.wantsEmail) return null;
  const { subject, wrote, body } = await emailWords(tx, row, placeName, said);
  return {
    channel: "email",
    to: member.email,
    subject,
    text: letter(
      [wrote, body, `${text.operatorOpen}: ${threadUrl}`, text.operatorWhy],
      member.name,
    ),
    // The message sits in a bubble, so it stands out from the lines around it.
    html: letterHtml({
      team: placeName,
      logoUrl: place.logoUrl,
      html: authorLineHtml(wrote, 0) + bubbleHtml(mailParagraphs(markdownHtml(body))),
      action: { label: text.operatorOpen, url: threadUrl },
      footer: [escapeHtml(text.operatorWhy)],
    }),
  };
}

/**
 * Deletes old events and finished rows in batches. It removes events only from the start of a
 * workspace's feed, because a client detects a gap by comparing its cursor with the oldest event.
 */
export async function pruneOnce(db: Database, before: Date): Promise<number> {
  let removed = 0;
  const cutoff = sql`${before.toISOString()}::timestamptz`;
  for (;;) {
    // Each workspace's first event that must stay is found once, and everything before it goes.
    // Checking every old event against all earlier ones instead cost time in the square of their
    // number: 30 seconds for 58,000 events, against under a second this way.
    const events = await db.execute(sql`
      DELETE FROM event
      WHERE (workspace_id, seq) IN (
        SELECT old.workspace_id, old.seq
        FROM (
          SELECT DISTINCT workspace_id FROM event
          WHERE created_at < ${cutoff} AND NOT needs_alert AND NOT needs_webhook
        ) AS candidate
        LEFT JOIN LATERAL (
          SELECT kept.seq FROM event AS kept
          WHERE kept.workspace_id = candidate.workspace_id
            AND (kept.needs_alert OR kept.needs_webhook OR kept.created_at >= ${cutoff})
          ORDER BY kept.seq
          LIMIT 1
        ) AS first_kept ON true
        JOIN event AS old ON old.workspace_id = candidate.workspace_id
          AND (first_kept.seq IS NULL OR old.seq < first_kept.seq)
        ORDER BY old.workspace_id, old.seq
        LIMIT ${PRUNE_BATCH})`);
    const deliveries = await db.execute(sql`
      DELETE FROM alert_delivery
      WHERE (workspace_id, id) IN (
        SELECT workspace_id, id FROM alert_delivery
        WHERE finished_at < ${cutoff}
        LIMIT ${PRUNE_BATCH})`);
    const hooks = await db.execute(sql`
      DELETE FROM webhook_delivery
      WHERE (workspace_id, id) IN (
        SELECT workspace_id, id FROM webhook_delivery
        WHERE finished_at < ${cutoff}
        LIMIT ${PRUNE_BATCH})`);
    const blocks = await db.execute(sql`
      DELETE FROM ip_block
      WHERE (workspace_id, ip_hash, visitor_id) IN (
        SELECT workspace_id, ip_hash, visitor_id FROM ip_block
        WHERE expires_at < now()
        LIMIT ${PRUNE_BATCH})`);
    const links = await pruneChatLinks(db, PRUNE_BATCH);
    const addresses = await pruneReplyAddresses(db, PRUNE_BATCH);
    const pages = await prunePageViews(db, PRUNE_BATCH);
    const hours = await pruneSiteHours(db, PRUNE_BATCH);
    const outbound = await pruneOutboundBodies(db, PRUNE_BATCH);
    const counts = [
      events.rowCount ?? 0,
      deliveries.rowCount ?? 0,
      hooks.rowCount ?? 0,
      blocks.rowCount ?? 0,
      links,
      addresses,
      pages,
      hours,
      outbound,
    ];
    removed += counts.reduce((sum, count) => sum + count, 0);
    // A full batch of any of them may have more behind it.
    if (counts.every((count) => count < PRUNE_BATCH)) return removed;
  }
}
