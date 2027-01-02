// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Logger } from "pino";
import {
  conversation,
  message,
  operator,
  visitor,
  welcomeLink,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import {
  type Database,
  enterWorkspace,
  type Transaction,
  welcomeAccess,
  withWorkspace,
  workspaceAccess,
  writable,
  writableFor,
} from "../../apps/server/src/db/tenant.ts";
import { safeErrorFields } from "../../apps/server/src/errors.ts";
import { lockVisitors } from "../../apps/server/src/journey.ts";
import type { Limits } from "../../apps/server/src/limits.ts";
import { type Live, wakeConversation } from "../../apps/server/src/live.ts";
import { changeCopy } from "../../apps/server/src/message-changes.ts";
import {
  type Author,
  appendMessage,
  joinVisitor,
  type NewAttachment,
  type StoredMessage,
  setConversationStatus,
} from "../../apps/server/src/messages.ts";
import type { RateLimit } from "../../apps/server/src/rate-limit.ts";
import type { CopyChange, CopyReply, CopyVisitorReply } from "../../apps/server/src/reply-copy.ts";
import { type ObjectStore, smallKey } from "../../apps/server/src/storage.ts";
import { DAY_MS, MINUTE_SECONDS } from "../../apps/server/src/time.ts";
import { putWithSmall } from "../../apps/server/src/uploads.ts";

/** Dinghy's own workspace, and the operator there who welcomes each new workspace. */
export interface WelcomeSettings {
  workspaceId: string;
  /** Lowercase, as every operator email is stored. */
  operatorEmail: string;
}

// Plain text. Every string has a key here, so a locale can be added later.
const text = {
  founderVisitor: "Julien from Dinghy",
  customerVisitor: (owner: string, workspace: string) => `${owner}, ${workspace}`,
  welcome:
    "Hi, I'm Julien, the founder of Dinghy. Messages from your website visitors will arrive in " +
    "your inbox, like this one. Reply and it comes to my own Dinghy inbox. I read every reply, " +
    "so tell me what you need or what feels confusing.",
};

/** The founder's visitor in a new workspace. A workspace has one welcome chat, so one is enough. */
const FOUNDER_USER_ID = "dinghy-welcome";
/** A new workspace's visitor in Dinghy's own workspace. */
const CUSTOMER_USER_PREFIX = "dinghy-welcome-";
const customerUserId = (workspaceId: string) => `${CUSTOMER_USER_PREFIX}${workspaceId}`;
/** What one side of a welcome chat copies to the other, which cannot limit it as it does a visitor. */
const COPIES_PER_MINUTE = 60;
const COPIED_BYTES_PER_DAY = 100 * 1024 * 1024;
/** A copy's own client ID, so a copy of one message can never go in twice. */
const COPY_PREFIX = "copy-";
const copyClientId = (messageId: string) => `${COPY_PREFIX}${messageId}`;

/** The welcome operator's ID, while they are an active member of Dinghy's workspace. */
async function welcomeOperatorId(tx: Transaction, settings: WelcomeSettings) {
  const [row] = await tx
    .select({ id: operator.id })
    .from(workspaceMember)
    .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
    .where(
      and(
        eq(workspaceMember.workspaceId, settings.workspaceId),
        eq(operator.email, settings.operatorEmail),
        isNull(workspaceMember.removedAt),
        isNull(operator.deletedAt),
      ),
    );
  return row?.id ?? null;
}

/**
 * The customer who writes in a welcome chat from the widget: the owner who has been in the
 * workspace longest, who is the one that signed up unless they left. In that workspace's context.
 */
async function welcomedOwnerId(tx: Transaction, workspaceId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: workspaceMember.operatorId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(workspaceMember.role, "owner"),
        isNull(workspaceMember.removedAt),
      ),
    )
    .orderBy(asc(workspaceMember.createdAt), asc(workspaceMember.operatorId))
    .limit(1);
  return row?.id ?? null;
}

/**
 * The user ID that opens the workspace's welcome chat in Dinghy's own widget, when this operator is
 * the owner it welcomed. Null for a teammate, and in a workspace whose chat is gone or never was.
 */
export async function welcomeUserId(
  tx: Transaction,
  workspaceId: string,
  operatorId: string,
): Promise<string | null> {
  if ((await welcomedOwnerId(tx, workspaceId)) !== operatorId) return null;
  const [link] = await tx
    .select({ id: welcomeLink.founderConversationId })
    .from(welcomeLink)
    .where(eq(welcomeLink.customerWorkspaceId, workspaceId));
  return link === undefined ? null : customerUserId(workspaceId);
}

/**
 * The founder's picture, for the new workspace's side of a welcome chat, as the operator picture
 * route serves it. The operator table holds no tenant data, so this reads no other workspace.
 */
export const welcomeFace =
  (settings: WelcomeSettings) =>
  async (
    tx: Transaction,
  ): Promise<{ operatorId: string; pictureUpdatedAt: Date | null } | null> => {
    const [row] = await tx
      .select({ operatorId: operator.id, pictureUpdatedAt: operator.pictureUpdatedAt })
      .from(operator)
      .where(and(eq(operator.email, settings.operatorEmail), isNull(operator.deletedAt)));
    return row ?? null;
  };

/** Why the server cannot start with these settings, or null when it can. */
export async function welcomeProblem(
  db: Database,
  settings: WelcomeSettings,
): Promise<string | null> {
  const id = await withWorkspace(db, settings.workspaceId, (tx) => welcomeOperatorId(tx, settings));
  return id === null
    ? "CLOUD_WELCOME_OPERATOR_EMAIL is not an active member of CLOUD_WELCOME_WORKSPACE_ID"
    : null;
}

/**
 * A visitor with no email and no browser, and its welcome conversation, in the current context.
 * No widget ever reports for it, so it is seen now, again with each reply, and its company is set
 * here.
 */
async function welcomeConversation(
  tx: Transaction,
  workspaceId: string,
  guest: { userId: string; name: string; company: string; country?: string; timeZone?: string },
  assigneeOperatorId: string | null,
) {
  const { company, ...fields } = guest;
  const [made] = await tx
    .insert(visitor)
    .values({ workspaceId, ...fields, attributes: { company }, lastSeenAt: new Date() })
    .returning({ id: visitor.id });
  if (made === undefined) throw new Error("The welcome visitor insert returned no row");
  const [chat] = await tx
    .insert(conversation)
    .values({ workspaceId, visitorId: made.id, assigneeOperatorId, welcome: true })
    .returning({ id: conversation.id });
  if (chat === undefined) throw new Error("The welcome conversation insert returned no row");
  return { visitorId: made.id, conversationId: chat.id };
}

/**
 * Starts the welcome chat of a new workspace, in the transaction that creates it, which is in the
 * new workspace's context and stays there. The new owner is in the app already, so the welcome
 * alerts nobody. False when the welcome operator or Dinghy's workspace cannot take it.
 */
export async function startWelcomeChat(
  tx: Transaction,
  settings: WelcomeSettings,
  customer: { workspaceId: string; workspaceName: string; ownerName: string },
): Promise<boolean> {
  const founder = settings.workspaceId;
  await enterWorkspace(tx, founder);
  const operatorId = await welcomeOperatorId(tx, settings);
  if (operatorId === null || !writable(await workspaceAccess(tx, founder))) {
    await enterWorkspace(tx, customer.workspaceId);
    return false;
  }
  const founderSide = await welcomeConversation(
    tx,
    founder,
    {
      userId: customerUserId(customer.workspaceId),
      name: text.customerVisitor(customer.ownerName, customer.workspaceName),
      company: customer.workspaceName,
    },
    operatorId,
  );
  await appendMessage(
    tx,
    founder,
    { kind: "operator", operatorId, conversationId: founderSide.conversationId },
    { clientId: randomUUID(), body: text.welcome, alert: false },
  );

  await enterWorkspace(tx, customer.workspaceId);
  const customerSide = await welcomeConversation(
    tx,
    customer.workspaceId,
    {
      userId: FOUNDER_USER_ID,
      name: text.founderVisitor,
      company: "Dinghy",
      country: "FR",
      timeZone: "Europe/Paris",
    },
    null,
  );
  await appendMessage(
    tx,
    customer.workspaceId,
    { kind: "visitor", visitorId: customerSide.visitorId },
    { clientId: randomUUID(), body: text.welcome, alert: false },
  );
  await tx.insert(welcomeLink).values({
    customerWorkspaceId: customer.workspaceId,
    customerConversationId: customerSide.conversationId,
    founderWorkspaceId: founder,
    founderConversationId: founderSide.conversationId,
  });
  return true;
}

interface Side {
  workspaceId: string;
  conversationId: string;
}

/** The other side of a welcome chat, or null for any other conversation. */
async function otherSide(tx: Transaction, own: Side): Promise<Side | null> {
  const [row] = await tx
    .select()
    .from(welcomeLink)
    .where(
      or(
        and(
          eq(welcomeLink.customerWorkspaceId, own.workspaceId),
          eq(welcomeLink.customerConversationId, own.conversationId),
        ),
        and(
          eq(welcomeLink.founderWorkspaceId, own.workspaceId),
          eq(welcomeLink.founderConversationId, own.conversationId),
        ),
      ),
    );
  if (row === undefined) return null;
  return row.customerWorkspaceId === own.workspaceId
    ? { workspaceId: row.founderWorkspaceId, conversationId: row.founderConversationId }
    : { workspaceId: row.customerWorkspaceId, conversationId: row.customerConversationId };
}

/** A conversation's visitor in the current context, and whether it is blocked. */
async function chatVisitor(tx: Transaction, side: Side) {
  const [row] = await tx
    .select({ id: visitor.id, blockedAt: visitor.blockedAt })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .where(
      and(eq(conversation.workspaceId, side.workspaceId), eq(conversation.id, side.conversationId)),
    );
  return row ?? null;
}

/**
 * Takes the locks of both sides in one order, before the reply takes its own. Two replies that
 * cross, one on each side, would otherwise each hold one lock and wait for the other. The visitors
 * come before the workspaces, as in every send, block and delete. The purge of a deleted workspace
 * holds the workspace first, so this waits for it before it takes a visitor.
 */
async function lockBoth(tx: Transaction, own: Side, other: Side): Promise<void> {
  const sides = [own, other].sort((one, next) => (one.workspaceId < next.workspaceId ? -1 : 1));
  for (const { workspaceId } of sides) {
    await enterWorkspace(tx, workspaceId);
    await tx.execute(sql`select 1 from workspace where id = ${workspaceId} for key share`);
  }
  for (const side of sides) {
    await enterWorkspace(tx, side.workspaceId);
    const found = await chatVisitor(tx, side);
    if (found !== null) await lockVisitors(tx, side.workspaceId, [found.id]);
  }
  for (const { workspaceId } of sides) {
    await enterWorkspace(tx, workspaceId);
    await tx.execute(sql`select 1 from workspace where id = ${workspaceId} for no key update`);
  }
  await enterWorkspace(tx, own.workspaceId);
}

/**
 * Copies a reply to the other side, under both locks. An operator's reply becomes a visitor message
 * there, and what the customer wrote in the widget becomes their own reply in their inbox. Nothing
 * goes when the other side blocked its visitor or the other workspace is suspended or deleted. An
 * image, a file or a link card's thumbnail goes only when the other workspace has room for it, and a
 * message with nothing left to copy goes nowhere. The copy reopens a closed chat. `alert` is false
 * for a message that the other side saw already.
 */
async function copyInto(
  tx: Transaction,
  other: Side,
  reply: StoredMessage,
  attachment: NewAttachment | undefined,
  limits: Limits,
  { alert = true }: { alert?: boolean } = {},
): Promise<{ visitorId: string; usedAttachment: boolean } | null> {
  const access = await welcomeAccess(
    tx,
    other.workspaceId,
    await workspaceAccess(tx, other.workspaceId),
  );
  if (!writableFor(access, { welcome: true })) return null;
  const theirs = await chatVisitor(tx, other);
  if (theirs === null || theirs.blockedAt !== null) return null;
  const fitting =
    attachment !== undefined && (await limits.mayStore(tx, other.workspaceId, attachment.byteSize))
      ? attachment
      : undefined;
  if (reply.body === null && fitting === undefined) return null;
  // A link's card goes with its text, and `attachment` is then the card's thumbnail.
  const link = reply.link && {
    url: reply.link.url,
    title: reply.link.title,
    image: fitting?.type === "image" ? fitting : null,
  };
  let author: Author = { kind: "visitor", visitorId: theirs.id };
  if (reply.fromVisitor) {
    const operatorId = await welcomedOwnerId(tx, other.workspaceId);
    if (operatorId === null) return null;
    author = { kind: "operator", operatorId, conversationId: other.conversationId };
    await setConversationStatus(tx, other.workspaceId, other.conversationId, "open", author);
  }
  await appendMessage(
    tx,
    other.workspaceId,
    author,
    {
      clientId: copyClientId(reply.id),
      alert,
      ...(reply.body !== null && { body: reply.body }),
      ...(link !== null ? { link } : fitting !== undefined && { attachment: fitting }),
    },
    limits,
  );
  // No widget may report for this visitor, so its reply is what makes it seen.
  if (author.kind === "visitor") {
    await tx
      .update(visitor)
      .set({ lastSeenAt: new Date() })
      .where(and(eq(visitor.workspaceId, other.workspaceId), eq(visitor.id, theirs.id)));
  }
  return { visitorId: theirs.id, usedAttachment: fitting !== undefined };
}

/** A copy of an image or a file under the other workspace's own key, made before the transaction. */
async function copyAttachment(store: ObjectStore, workspaceId: string, upload: NewAttachment) {
  const read = async (key: string) => {
    const contents = await store.get(key);
    return contents && new Uint8Array(await new Response(contents).arrayBuffer());
  };
  const bytes = await read(upload.storageKey);
  if (bytes === null) return undefined;
  const small =
    upload.type === "image" && upload.hasSmall === true
      ? await read(smallKey(upload.storageKey)).catch(() => null)
      : null;
  const attachmentId = randomUUID();
  const storageKey = `${workspaceId}/${attachmentId}`;
  const hasSmall = await putWithSmall(store, storageKey, bytes, upload.contentType, small);
  return { ...upload, attachmentId, storageKey, hasSmall };
}

interface CopyDeps {
  db: Database;
  limits: Limits;
  live: Live;
  logger: Logger;
  rateLimit: RateLimit;
  store: ObjectStore | undefined;
}

/**
 * Copies each operator or API key reply in a welcome chat to the other side, and each message that
 * the customer writes there in Dinghy's widget, in the message's own transaction. A copy goes in
 * without the routes that call this, so a copy never makes another.
 */
export function createReplyCopies(
  settings: WelcomeSettings,
  { db, limits, live, logger, rateLimit, store }: CopyDeps,
): { copyReply: CopyReply; copyVisitorReply: CopyVisitorReply } {
  const copyReply: CopyReply = async (workspaceId, conversationId, upload) => {
    const own = { workspaceId, conversationId };
    const other = await withWorkspace(db, workspaceId, (tx) => otherSide(tx, own));
    if (other === null) return null;
    // Past a limit the reply still goes, without its copy or without the copy's file.
    const wait = await rateLimit.hit(
      "welcome-copy",
      conversationId,
      COPIES_PER_MINUTE,
      MINUTE_SECONDS,
    );
    if (wait !== null) {
      logger.warn({ workspaceId, conversationId }, "a welcome chat reply was not copied");
      return null;
    }
    const hasRoom =
      upload === undefined ||
      (await rateLimit.hit(
        "welcome-copy-bytes",
        conversationId,
        COPIED_BYTES_PER_DAY,
        DAY_MS / 1000,
        upload.byteSize,
      )) === null;
    const attachment =
      upload === undefined || store === undefined || !hasRoom
        ? undefined
        : await copyAttachment(store, other.workspaceId, upload).catch((error: unknown) => {
            logger.warn(safeErrorFields(error), "a welcome chat upload was not copied");
            return undefined;
          });
    let copied: { visitorId: string; usedAttachment: boolean } | null = null;
    return {
      lock: (tx) => lockBoth(tx, own, other),
      async apply(tx, reply, answered = []) {
        const mine = await chatVisitor(tx, own);
        if (mine === null || mine.blockedAt !== null) return;
        await enterWorkspace(tx, other.workspaceId);
        // The customer read these in the widget, so the inbox shows what they answer, with no alert.
        for (const one of answered) {
          await copyInto(tx, other, one, undefined, limits, { alert: false });
        }
        copied = await copyInto(tx, other, reply, attachment, limits);
        await enterWorkspace(tx, workspaceId);
      },
      async finish(outcome) {
        const committed = outcome === "committed";
        if (committed && copied !== null)
          wakeConversation(live, other.workspaceId, copied.visitorId);
        // A lost commit may have landed, and a retry then skips the copy, so its file stays, as
        // `images.receive` keeps the reply's own.
        const unused = outcome === "rolled_back" || (committed && copied?.usedAttachment !== true);
        if (attachment !== undefined && unused) {
          await store?.delete(attachment.storageKey).catch(() => undefined);
        }
      },
    };
  };

  /** Every message in Dinghy's own widget asks, and only a welcome chat's user ID reads the chat. */
  const copyVisitorReply: CopyVisitorReply = async (workspaceId, userId, upload) => {
    if (workspaceId !== settings.workspaceId || !userId.startsWith(CUSTOMER_USER_PREFIX)) {
      return null;
    }
    const [chat] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({ id: conversation.id })
        .from(conversation)
        .innerJoin(visitor, joinVisitor())
        .where(
          and(
            eq(conversation.workspaceId, workspaceId),
            eq(visitor.userId, userId),
            eq(conversation.welcome, true),
          ),
        ),
    );
    return chat === undefined ? null : copyReply(workspaceId, chat.id, upload);
  };

  return { copyReply, copyVisitorReply };
}

/**
 * Gives a reply's edit or delete to the same message on the other side of a welcome chat, in the
 * change's own transaction: to the reply's copy, or for a reply that the customer wrote in the
 * widget, to the original. A note has no copy, so its change goes nowhere.
 */
export function createCopyChange({ db, live }: Pick<CopyDeps, "db" | "live">): CopyChange {
  return async (workspaceId, conversationId) => {
    const own = { workspaceId, conversationId };
    const other = await withWorkspace(db, workspaceId, (tx) => otherSide(tx, own));
    if (other === null) return null;
    let changedFor: string | null = null;
    return {
      lock: (tx) => lockBoth(tx, own, other),
      async apply(tx, messageId, body) {
        const [changedReply] = await tx
          .select({ clientId: message.clientId })
          .from(message)
          .where(and(eq(message.workspaceId, workspaceId), eq(message.id, messageId)));
        const clientId = changedReply?.clientId ?? "";
        const originalId = clientId.startsWith(COPY_PREFIX)
          ? clientId.slice(COPY_PREFIX.length)
          : null;
        await enterWorkspace(tx, other.workspaceId);
        const theirs = await chatVisitor(tx, other);
        if (theirs !== null) {
          const [copy] = await tx
            .select({ id: message.id })
            .from(message)
            .where(
              and(
                eq(message.workspaceId, other.workspaceId),
                eq(message.authorVisitorId, theirs.id),
                or(
                  eq(message.clientId, copyClientId(messageId)),
                  originalId === null ? undefined : sql`${message.id}::text = ${originalId}`,
                ),
              ),
            );
          const changed =
            copy !== undefined &&
            (await changeCopy(tx, other.workspaceId, other.conversationId, copy.id, body));
          if (changed) changedFor = theirs.id;
        }
        await enterWorkspace(tx, workspaceId);
      },
      finish() {
        if (changedFor !== null) wakeConversation(live, other.workspaceId, changedFor);
      },
    };
  };
}
