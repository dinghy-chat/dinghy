import type { z } from "@hono/zod-openapi";
import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { chosenButton } from "../../../packages/widget/src/shared.ts";
import type { Actor } from "./api-keys.ts";
import { upsertContactAndRecheck } from "./contact-checks.ts";
import {
  apiKey,
  operator,
  outboundDedupe,
  outboundMessage,
  visitor,
  workspace,
} from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import type { VisitorSelector } from "./inputs.ts";
import { lockVisitors } from "./journey.ts";
import { OPERATORS, type Signals, wakeConversation } from "./live.ts";
import { lockWorkspace } from "./messages.ts";
import {
  advance,
  type ButtonRef,
  buttonOf,
  deliver,
  materializeOutbound,
  readOutbound,
  shownRows,
  underLock,
  type WidgetOutbound,
  widgetOutbound,
} from "./outbound-delivery.ts";
import { keyRefusal, placeOutbound, type SendRefusal, sendsAs } from "./outbound-place.ts";
import {
  authorRef,
  change,
  decide,
  end,
  endable,
  hasExpired,
  isEndable,
  keyState,
  ofRow,
  situation,
  WAITING_STATUSES,
} from "./outbound-rules.ts";
import type {
  ListQuery,
  OutboundMessageSchema,
  SendSchema,
  VisitorRef,
} from "./outbound-schemas.ts";
import { beforeCursor, cursorTime } from "./pages.ts";
import type { RateLimit } from "./rate-limit.ts";
import { DAY_MS, iso, MINUTE_SECONDS } from "./time.ts";
import { readTrial } from "./trial.ts";

// An outbound message is a message from the team to one visitor, which may exist before any
// conversation. The REST API, MCP, a member by hand and the worker all go through this service.

/** How long an ended message keeps its text. Its row stays, for `dedupeKey`. */
const BODY_KEPT_MS = 30 * DAY_MS;

/** How far back `unanswered` looks, and how many messages it gives at most. */
export const UNANSWERED_DAYS = 30;
export const UNANSWERED_MAX = 5;

type Row = typeof outboundMessage.$inferSelect;
type OutboundView = z.infer<typeof OutboundMessageSchema>;
type SendInput = z.infer<typeof SendSchema>;

/** What the widget may do with a message now, or null when its time ran out. */
const showsNow = async (tx: Transaction, workspaceId: string, row: Row, botsPaused: boolean) =>
  hasExpired(row)
    ? null
    : decide(row, await situation(tx, workspaceId, row, { botsPaused, atSendTime: false }));

/** Wakes the operators, and the visitor's widget so it fetches its waiting messages. */
export function tellOutbound(live: Signals, workspaceId: string, visitorId: string) {
  wakeConversation(live, workspaceId, visitorId);
  live.tellVisitor(workspaceId, visitorId, { kind: "outbound" });
}

/** A dismissed message in a conversation keeps no buttons, so a reload does not show them again. */
const dropButtons = (tx: Transaction, workspaceId: string, messageId: string) =>
  tx.execute(sql`
    UPDATE message SET metadata = jsonb_set(metadata, '{outbound,buttons}', '[]'::jsonb)
    WHERE workspace_id = ${workspaceId} AND id = ${messageId} AND metadata ? 'outbound'`);

// Views ------------------------------------------------------------------------------------------

const authorOperator = alias(operator, "author_operator");
const senderOperator = alias(operator, "sender_operator");

/** Rows with the names of their authors and senders, in one query. */
async function withNames(
  tx: Transaction,
  workspaceId: string,
  where: ReturnType<typeof and>,
  limit: number,
) {
  return tx
    .select({
      row: outboundMessage,
      authorOperatorName: authorOperator.name,
      authorKeyName: apiKey.name,
      senderName: senderOperator.name,
      cursorAt: cursorTime(outboundMessage.createdAt),
    })
    .from(outboundMessage)
    .leftJoin(authorOperator, eq(authorOperator.id, outboundMessage.authorOperatorId))
    .leftJoin(
      apiKey,
      and(
        eq(apiKey.workspaceId, outboundMessage.workspaceId),
        eq(apiKey.id, outboundMessage.authorApiKeyId),
      ),
    )
    .leftJoin(senderOperator, eq(senderOperator.id, outboundMessage.senderOperatorId))
    .where(and(eq(outboundMessage.workspaceId, workspaceId), where))
    .orderBy(desc(outboundMessage.createdAt), desc(outboundMessage.id))
    .limit(limit);
}

type Named = Awaited<ReturnType<typeof withNames>>[number];

function authorView({ row, authorOperatorName, authorKeyName }: Named): OutboundView["author"] {
  const author = authorRef(row);
  return author.kind === "key"
    ? { kind: "key", id: author.apiKeyId, name: authorKeyName ?? "", via: row.via }
    : { kind: "operator", id: author.operatorId, name: authorOperatorName ?? "", via: null };
}

function viewOf(named: Named): OutboundView {
  const { row, senderName } = named;
  return {
    id: row.id,
    status: row.status,
    statusReason: row.statusReason,
    visitorId: row.visitorId,
    body: row.body,
    buttons: row.buttons,
    button: row.chosenButton,
    metadata: row.metadata,
    sender:
      row.senderKind === "team"
        ? "team"
        : row.senderOperatorId === null
          ? null
          : { operatorId: row.senderOperatorId, name: senderName ?? "" },
    author: authorView(named),
    show: row.show,
    ifConversationOpen: row.ifConversationOpen,
    startConversation: row.startConversation,
    assignOnReply: row.assignOnReply,
    sendEmail: row.sendEmail,
    conversationId: row.conversationId,
    messageId: row.messageId,
    campaignId: row.campaignId,
    campaignRunId: row.campaignRunId,
    variant: row.variant,
    dedupeKey: row.dedupeKey,
    sendAt: row.sendAt.toISOString(),
    expiresAt: iso(row.expiresAt),
    deliveredAt: iso(row.deliveredAt),
    readAt: iso(row.readAt),
    repliedAt: iso(row.repliedAt),
    dismissedAt: iso(row.dismissedAt),
    cancelledAt: iso(row.cancelledAt),
    createdAt: row.createdAt.toISOString(),
  };
}

/** One message as the API shows it. */
export async function outboundView(tx: Transaction, workspaceId: string, id: string) {
  const [found] = await withNames(tx, workspaceId, eq(outboundMessage.id, id), 1);
  return found === undefined ? null : viewOf(found);
}

/** Views of messages by ID, for the webhooks, in one query. */
export async function outboundViews(tx: Transaction, workspaceId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, OutboundView>();
  const rows = await withNames(tx, workspaceId, inArray(outboundMessage.id, ids), ids.length);
  return new Map(rows.map((one) => [one.row.id, viewOf(one)]));
}

// Sends --------------------------------------------------------------------------------------------

/** Sends a minute for one API key, a campaign's included, apart from its limit on every request. */
const SENDS_PER_KEY_PER_MINUTE = 60;

/** Counts a send against its key's limit: the seconds to wait, or null when it may go. */
export const sendWait = async (rateLimit: RateLimit, actor: Actor): Promise<number | null> =>
  actor.kind === "key"
    ? rateLimit.hit("outbound-send", actor.apiKeyId, SENDS_PER_KEY_PER_MINUTE, MINUTE_SECONDS)
    : null;

type SendOutcome =
  | { kind: "sent"; created: boolean; outboundMessage: OutboundView }
  | { kind: "limited"; wait: number }
  | { kind: "refused"; refusal: SendRefusal };

async function findByVisitorRef(
  tx: Transaction,
  workspaceId: string,
  ref: z.infer<typeof VisitorRef>,
) {
  const [found] = await tx
    .select({ id: visitor.id })
    .from(visitor)
    .where(
      and(
        eq(visitor.workspaceId, workspaceId),
        "id" in ref ? eq(visitor.id, ref.id) : eq(visitor.userId, ref.userId),
      ),
    );
  return found?.id ?? null;
}

/** The visitor a send names: created or updated by user ID, or found by ID. */
export async function sendTarget(tx: Transaction, workspaceId: string, selector: VisitorSelector) {
  if ("id" in selector) return findByVisitorRef(tx, workspaceId, selector);
  const { userId, ...fields } = selector;
  return (await upsertContactAndRecheck(tx, workspaceId, userId, fields, Date.now())).visitorId;
}

/** The existing message of this author and client ID, for a retry. */
async function retried(tx: Transaction, workspaceId: string, actor: Actor, clientId: string) {
  const [found] = await withNames(
    tx,
    workspaceId,
    and(
      eq(outboundMessage.clientId, clientId),
      actor.kind === "key"
        ? eq(outboundMessage.authorApiKeyId, actor.apiKeyId)
        : eq(outboundMessage.authorOperatorId, actor.operatorId),
    ),
    1,
  );
  return found === undefined ? null : viewOf(found);
}

/** The message that holds this visitor's `dedupeKey`. */
async function dedupeMessageId(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  dedupeKey: string,
) {
  const [found] = await tx
    .select({ id: outboundDedupe.outboundMessageId })
    .from(outboundDedupe)
    .where(
      and(
        eq(outboundDedupe.workspaceId, workspaceId),
        eq(outboundDedupe.visitorId, visitorId),
        eq(outboundDedupe.dedupeKey, dedupeKey),
      ),
    );
  return found?.id;
}

/**
 * The message a send answers instead of a new one: a retry's, or the one that holds its `dedupeKey`.
 * The caller holds the locks, so a retry that raced the first send past the first check sees it.
 */
async function existingSend(
  tx: Transaction,
  workspaceId: string,
  actor: Actor,
  input: SendInput,
  visitorId: string,
) {
  const first = await retried(tx, workspaceId, actor, input.clientId);
  if (first !== null || input.dedupeKey === undefined) return first;
  const id = await dedupeMessageId(tx, workspaceId, visitorId, input.dedupeKey);
  return id === undefined ? null : outboundView(tx, workspaceId, id);
}

/** When a send goes out and when it stops waiting, or null when it would expire first. */
function timesOf(input: SendInput): { sendAt: Date; expiresAt: Date | null } | null {
  const now = Date.now();
  const sendAt = new Date(
    input.delay !== undefined
      ? now + input.delay
      : Math.max(now, input.sendAt === undefined ? now : Date.parse(input.sendAt)),
  );
  const expiresAt =
    input.expiresIn !== undefined
      ? new Date(sendAt.getTime() + input.expiresIn)
      : input.expiresAt === undefined
        ? null
        : new Date(input.expiresAt);
  return expiresAt !== null && expiresAt <= sendAt ? null : { sendAt, expiresAt };
}

async function dedupeTarget(
  tx: Transaction,
  workspaceId: string,
  { visitor: ref, dedupeKey }: { visitor: z.infer<typeof VisitorRef>; dedupeKey: string },
) {
  const visitorId = await findByVisitorRef(tx, workspaceId, ref);
  if (visitorId === null) return null;
  return (await dedupeMessageId(tx, workspaceId, visitorId, dedupeKey)) ?? null;
}

/** Applies a filter only when the list was given its value. */
const given = <T>(value: T | undefined, condition: (value: T) => SQL) =>
  value === undefined ? undefined : condition(value);

/** A list's filters and its cursor, as one condition. */
function listFilter(tx: Transaction, workspaceId: string, filter: z.infer<typeof ListQuery>) {
  const ofUser = (userId: string) =>
    tx
      .select({ id: visitor.id })
      .from(visitor)
      .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.userId, userId)));
  return and(
    given(filter.visitorId, (id) => eq(outboundMessage.visitorId, id)),
    given(filter.userId, (userId) => inArray(outboundMessage.visitorId, ofUser(userId))),
    given(filter.dedupeKey, (key) => eq(outboundMessage.dedupeKey, key)),
    given(filter.status, (status) => eq(outboundMessage.status, status)),
    given(filter.apiKeyId, (id) => eq(outboundMessage.authorApiKeyId, id)),
    given(filter.campaignId, (id) => eq(outboundMessage.campaignId, id)),
    beforeCursor(filter.cursor, outboundMessage.createdAt, outboundMessage.id),
  );
}

// The service --------------------------------------------------------------------------------------

interface OutboundOptions {
  db: Database;
  live: Signals;
  rateLimit: RateLimit;
}

export function createOutbound({ db, live, rateLimit }: OutboundOptions) {
  const view = (workspaceId: string, id: string) =>
    withWorkspace(db, workspaceId, (tx) => outboundView(tx, workspaceId, id));

  return {
    /** A send from a key or a member: one outbound message to one visitor. */
    async send(
      workspaceId: string,
      actor: Actor,
      input: SendInput,
      via: "mcp" | null = null,
    ): Promise<SendOutcome> {
      const wait = await sendWait(rateLimit, actor);
      if (wait !== null) return { kind: "limited", wait };
      const outcome = await withWorkspace(db, workspaceId, async (tx) => {
        const first = await retried(tx, workspaceId, actor, input.clientId);
        if (first !== null) return { created: false, outboundMessage: first };
        const times = timesOf(input);
        if (times === null) return "invalid_time" as const;
        const key = actor.kind === "key" ? await keyState(tx, workspaceId, actor.apiKeyId) : null;
        const refusedKey = keyRefusal(key, input.sendEmail);
        if (refusedKey !== null) return refusedKey;
        if (input.sendEmail && (await readTrial(tx, workspaceId)) !== null) {
          return "first_payment_required" as const;
        }
        const as = await sendsAs(tx, workspaceId, actor, key, input.sender);
        if (typeof as === "string") return as;
        const visitorId = await sendTarget(tx, workspaceId, input.visitor);
        if (visitorId === null) return "not_found" as const;
        // The visitor's lock before the workspace's, as every write takes them, so two sends with one
        // `dedupeKey` take turns.
        await lockVisitors(tx, workspaceId, [visitorId]);
        const { botsPaused } = await lockWorkspace(tx, workspaceId);
        const existing = await existingSend(tx, workspaceId, actor, input, visitorId);
        if (existing !== null) return { created: false, outboundMessage: existing };
        const send = { workspaceId, visitorId, actor, via, as, input, times, campaign: null };
        const row = await placeOutbound(tx, send, botsPaused);
        if (typeof row === "string") return row;
        const outboundMessage = await outboundView(tx, workspaceId, row.id);
        if (outboundMessage === null) throw new Error("The outbound message is missing");
        return { created: true, outboundMessage };
      });
      if (typeof outcome === "string") return { kind: "refused", refusal: outcome };
      if (outcome.created) tellOutbound(live, workspaceId, outcome.outboundMessage.visitorId);
      return { kind: "sent", ...outcome };
    },

    /** Cancels a message that the visitor has not read. Answers it as it is, or null. */
    async cancel(
      workspaceId: string,
      target: { id: string } | { visitor: z.infer<typeof VisitorRef>; dedupeKey: string },
    ) {
      const ended = await withWorkspace(db, workspaceId, async (tx) => {
        const id = "id" in target ? target.id : await dedupeTarget(tx, workspaceId, target);
        if (id === null) return null;
        await lockWorkspace(tx, workspaceId);
        const [row] = await tx
          .select()
          .from(outboundMessage)
          .where(ofRow(workspaceId, id))
          .for("update");
        if (row === undefined) return null;
        if (!isEndable(row)) return { id, visitorId: null };
        await end(tx, workspaceId, row, { status: "cancelled", reason: "cancelled_by_request" });
        return { id, visitorId: row.visitorId };
      });
      if (ended === null) return null;
      if (ended.visitorId !== null) tellOutbound(live, workspaceId, ended.visitorId);
      return view(workspaceId, ended.id);
    },

    get: view,

    /** A page of messages, newest first. */
    async list(workspaceId: string, filter: z.infer<typeof ListQuery>) {
      const rows = await withWorkspace(db, workspaceId, (tx) =>
        withNames(tx, workspaceId, listFilter(tx, workspaceId, filter), filter.limit + 1),
      );
      const page = rows.slice(0, filter.limit);
      const last = page.at(-1);
      return {
        outboundMessages: page.map(viewOf),
        next:
          rows.length > filter.limit && last !== undefined
            ? `${last.cursorAt},${last.row.id}`
            : null,
      };
    },

    /**
     * The newest messages that reached this visitor lately and are in no conversation, as they did
     * not answer them. One that ended before the widget fetched it has no `deliveredAt`.
     */
    async unanswered(workspaceId: string, visitorId: string) {
      const rows = await withWorkspace(db, workspaceId, (tx) =>
        tx
          .select({
            id: outboundMessage.id,
            body: outboundMessage.body,
            sendAt: outboundMessage.sendAt,
            sentAt: outboundMessage.sentAt,
            deliveredAt: outboundMessage.deliveredAt,
            readAt: outboundMessage.readAt,
            dismissedAt: outboundMessage.dismissedAt,
          })
          .from(outboundMessage)
          .where(
            and(
              eq(outboundMessage.workspaceId, workspaceId),
              eq(outboundMessage.visitorId, visitorId),
              isNull(outboundMessage.conversationId),
              isNotNull(outboundMessage.body),
              gt(outboundMessage.deliveredAt, new Date(Date.now() - UNANSWERED_DAYS * DAY_MS)),
            ),
          )
          .orderBy(desc(outboundMessage.deliveredAt), desc(outboundMessage.id))
          .limit(UNANSWERED_MAX),
      );
      // The query keeps only rows with both, which their types do not say.
      return rows.flatMap(({ body, deliveredAt, ...row }) =>
        body === null || deliveredAt === null
          ? []
          : {
              id: row.id,
              body,
              // It can go out long after `sendAt`, as when it waits for business hours. Older rows have
              // no `sentAt`.
              sentAt: (row.sentAt ?? row.sendAt).toISOString(),
              deliveredAt: deliveredAt.toISOString(),
              readAt: iso(row.readAt),
              dismissedAt: iso(row.dismissedAt),
            },
      );
    },

    /**
     * The messages the widget shows this visitor now, oldest first. Each is decided again: one that
     * may join the open conversation goes in it, one that waits stays hidden with its reason, and
     * one shown for the first time is delivered.
     */
    async waiting(workspaceId: string, visitorId: string): Promise<WidgetOutbound[]> {
      const result = await withWorkspace(db, workspaceId, async (tx) => {
        const { rows, botsPaused } = await underLock(tx, workspaceId, () =>
          shownRows(tx, workspaceId, visitorId),
        );
        const shown: WidgetOutbound[] = [];
        let joined = false;
        for (const row of rows) {
          const verdict = await showsNow(tx, workspaceId, row, botsPaused);
          if (verdict === null) {
            await end(tx, workspaceId, row, { status: "expired" });
          } else if (verdict.kind === "cancel") {
            await end(tx, workspaceId, row, { status: "cancelled", reason: verdict.reason });
          } else if (verdict.kind === "wait") {
            if (row.statusReason !== verdict.reason)
              await change(tx, workspaceId, row, { statusReason: verdict.reason });
          } else if (verdict.kind === "join") {
            joined =
              (await materializeOutbound(tx, workspaceId, row.id, visitorId, { answer: false })) !==
                null || joined;
          } else {
            shown.push(widgetOutbound(await deliver(tx, workspaceId, row)));
          }
        }
        return { shown, joined };
      });
      if (result.joined) wakeConversation(live, workspaceId, visitorId);
      return result.shown;
    },

    /**
     * How many messages `waiting` would show or change, for the loader's beat, which fetches them
     * when there are any. One that `waiting` held back counts again once nothing holds it, or
     * something else does. It reads only.
     */
    async shownCount(workspaceId: string, visitorId: string): Promise<number> {
      return withWorkspace(db, workspaceId, async (tx) => {
        const rows = await shownRows(tx, workspaceId, visitorId);
        if (rows.every((row) => row.statusReason === null)) return rows.length;
        const [found] = await tx
          .select({ botsPausedAt: workspace.botsPausedAt })
          .from(workspace)
          .where(eq(workspace.id, workspaceId));
        const botsPaused = found?.botsPausedAt != null;
        let count = 0;
        for (const row of rows) {
          const verdict =
            row.statusReason === null ? null : await showsNow(tx, workspaceId, row, botsPaused);
          if (verdict?.kind !== "wait" || verdict.reason !== row.statusReason) count += 1;
        }
        return count;
      });
    },

    /** The visitor read a message in the widget. False when it is not theirs or ended. */
    async read(workspaceId: string, visitorId: string, id: string): Promise<boolean> {
      const row = await withWorkspace(db, workspaceId, (tx) =>
        readOutbound(tx, workspaceId, visitorId, id),
      );
      if (row !== null) live.wake(workspaceId, OPERATORS);
      return row !== null;
    },

    /**
     * The visitor chose a button that opens a page or dismisses. A card shows its buttons, so this
     * records the read first. A dismiss ends the message. False when the button is not there.
     */
    async press(
      workspaceId: string,
      visitorId: string,
      button: ButtonRef,
      kind: "dismiss" | "url",
    ): Promise<boolean> {
      const done = await withWorkspace(db, workspaceId, async (tx) => {
        const pressed = await buttonOf(tx, workspaceId, visitorId, button);
        if (pressed === null || !(kind in pressed.button)) return false;
        const row = await readOutbound(tx, workspaceId, visitorId, pressed.row.id);
        if (row === null) return false;
        const chosen = chosenButton(pressed.button);
        if ("dismiss" in pressed.button) {
          await change(
            tx,
            workspaceId,
            row,
            { status: "dismissed", dismissedAt: new Date(), chosenButton: chosen, dueAt: null },
            "outbound_message.dismissed",
          );
          if (row.messageId !== null) await dropButtons(tx, workspaceId, row.messageId);
        } else {
          await change(tx, workspaceId, row, { chosenButton: chosen }, "outbound_message.clicked");
        }
        return true;
      });
      if (done) live.wake(workspaceId, OPERATORS);
      return done;
    },
  };
}

export type Outbound = ReturnType<typeof createOutbound>;

// The worker ---------------------------------------------------------------------------------------

/**
 * Claims each message whose time came, one transaction each, and answers what `act` did with it,
 * or null for one another worker holds. The worker's role finds them across workspaces, and the
 * app's role writes them, as they write messages. Each row is read again under the workspace lock
 * and claimed with SKIP LOCKED, so several workers share the work.
 */
async function* claimDue<T>(
  { finder, writer }: { finder: Database; writer: Database },
  { isDue, time, limit }: { isDue: SQL | undefined; time: AnyColumn; limit: number },
  act: (tx: Transaction, workspaceId: string, row: Row, botsPaused: boolean) => Promise<T>,
) {
  const due = await finder
    .select({ workspaceId: outboundMessage.workspaceId, id: outboundMessage.id })
    .from(outboundMessage)
    .where(isDue)
    .orderBy(asc(time))
    .limit(limit);
  for (const { workspaceId, id } of due) {
    const done = await withWorkspace(writer, workspaceId, async (tx) => {
      const { botsPaused } = await lockWorkspace(tx, workspaceId);
      const [row] = await tx
        .select()
        .from(outboundMessage)
        .where(and(ofRow(workspaceId, id), isDue))
        .for("update", { skipLocked: true });
      return row === undefined ? null : act(tx, workspaceId, row, botsPaused);
    });
    yield { workspaceId, done };
  }
}

/**
 * Moves on the messages whose time came: a send time, or a check again of one that waits. True when
 * it found some.
 */
export async function runDueOutbound(
  finder: Database,
  writer: Database,
  live: Signals,
  limit: number,
): Promise<boolean> {
  const isDue = lte(outboundMessage.dueAt, sql`now()`);
  let found = false;
  for await (const { workspaceId, done } of claimDue(
    { finder, writer },
    { isDue, time: outboundMessage.dueAt, limit },
    advance,
  )) {
    found = true;
    if (done !== null) tellOutbound(live, workspaceId, done.visitorId);
  }
  return found;
}

/** Ends the messages whose time ran out before the visitor read them. True when it found some. */
export async function expireOutbound(
  finder: Database,
  writer: Database,
  live: Signals,
  limit: number,
): Promise<boolean> {
  const isDue = and(lte(outboundMessage.expiresAt, sql`now()`), endable);
  let found = false;
  for await (const { workspaceId, done } of claimDue(
    { finder, writer },
    { isDue, time: outboundMessage.expiresAt, limit },
    (tx, workspaceId, row) => end(tx, workspaceId, row, { status: "expired" }),
  )) {
    found = true;
    if (done !== null) live.wake(workspaceId, OPERATORS);
  }
  return found;
}

/**
 * Removes the text of messages that ended, or went in a conversation that keeps it, 30 days ago.
 * Their rows stay, for `dedupeKey`. Answers how many it changed.
 */
export async function pruneOutboundBodies(db: Database, limit: number): Promise<number> {
  const waiting = sql.join(
    WAITING_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );
  const result = await db.execute(sql`
    UPDATE outbound_message SET body = NULL
    WHERE (workspace_id, id) IN (
      SELECT workspace_id, id FROM outbound_message
      WHERE body IS NOT NULL
        AND (conversation_id IS NOT NULL OR status NOT IN (${waiting}))
        AND coalesce(replied_at, dismissed_at, cancelled_at, expires_at, created_at)
          < now() - ${BODY_KEPT_MS}::float8 * interval '1 millisecond'
      LIMIT ${limit})`);
  return result.rowCount ?? 0;
}
