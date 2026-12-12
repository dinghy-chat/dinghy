import { randomUUID } from "node:crypto";
import { z } from "@hono/zod-openapi";
import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { plainText } from "../../../packages/widget/src/markdown.ts";
import { firstName, type Locale } from "../../../packages/widget/src/shared.ts";
import {
  apiKey,
  attachment,
  CHAT_KINDS,
  type ChosenButton,
  conversation,
  conversationLabel,
  conversationRead,
  draftChangeRequest,
  draftReply,
  type EventKind,
  event,
  type MessagePayload,
  message,
  type OutboundButton,
  operator,
  type VISITOR_KINDS,
  visitor,
  WRITTEN_KINDS,
  webhook,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import {
  type Database,
  type Transaction,
  type WorkspaceAccess,
  welcomeAccess,
  withWorkspace,
  workspaceAccess,
  writable,
  writableFor,
} from "./db/tenant.ts";
import { type Limits, NO_LIMITS, StorageFullError } from "./limits.ts";
import { type Live, OPERATORS } from "./live.ts";

type MessageKind = (typeof message.$inferSelect)["kind"];

/**
 * Only what people wrote, without the status lines of a close or a reopen. A statement written by
 * hand passes its own column, such as sql`m.kind`.
 */
export const isChat = (kind: SQLWrapper = message.kind) => inArray(kind, [...CHAT_KINDS]);

/**
 * Whether a reply email may carry the message: every message but an outbound message sent with
 * `sendEmail: false`.
 */
export const mayGoByEmail = () =>
  sql<boolean>`coalesce((${message.metadata} #>> '{outbound,sendEmail}')::boolean, true)`;

/** What people wrote: the chat, and the notes only the team sees. */
export const isWritten = () => inArray(message.kind, [...WRITTEN_KINDS]);

/** Who closed or reopened a conversation, as the author of its status line. */
export type StatusActor =
  | { kind: "operator"; operatorId: string }
  | { kind: "key"; apiKeyId: string }
  | { kind: "visitor"; visitorId: string };

export type Author =
  /** A visitor's message goes to `conversationId` when set, as a reply by email does. */
  | { kind: "visitor"; visitorId: string; conversationId?: string }
  | { kind: "operator"; operatorId: string; conversationId: string }
  | { kind: "key"; apiKeyId: string; conversationId: string };

/** The earlier message a reply quotes, as every list shows it. */
export type Quote = z.infer<typeof QuoteSchema>;

/** A quote as the API shows it. */
export const QuoteSchema = z
  .object({
    // Null when the quoted message was deleted. Show "Original message deleted" then.
    id: z.string().nullable(),
    // The operator's or the API key's name, or the visitor's. Null for a visitor with no name.
    authorName: z.string().nullable(),
    fromVisitor: z.boolean(),
    // Its whole text, with its line breaks and without Markdown marks.
    text: z.string(),
    hasImage: z.boolean(),
  })
  .openapi("Quote");

/** The quote as the database reads it, before its Markdown marks go. */
export interface QuoteRow {
  id: string;
  deleted: boolean;
  fromVisitor: boolean;
  /** An operator who still has an account, whom the widget calls by first name. */
  byOperator: boolean;
  authorName: string | null;
  body: string | null;
  hasImage: boolean;
}

/** A file message's name. Null for any other message, and once the file was removed. */
export const filename = (metadata: SQLWrapper = message.metadata) =>
  sql<string | null>`${metadata} #>> '{file,name}'`;

/** What a list shows for a chat message: its text, or a file's name. Null for an image. */
export const previewBody = (body: SQLWrapper, metadata: SQLWrapper) =>
  sql<string | null>`coalesce(${body}, ${filename(metadata)})`;

/**
 * The quoted message, read in the same statement as each listed row, so a list costs one query.
 * The outer table is named, because a RETURNING clause would otherwise read the inner one.
 */
const quoteColumn = sql<QuoteRow | null>`(
  select json_build_object(
    'id', q.id,
    'deleted', q.deleted_at is not null,
    'fromVisitor', q.author_visitor_id is not null,
    'byOperator', o.id is not null and o.deleted_at is null,
    'authorName', coalesce(o.name, k.name, v.name),
    'body', ${previewBody(sql`q.body`, sql`q.metadata`)},
    'hasImage', q.kind = 'image')
  from message as q
  left join operator as o on o.id = q.author_operator_id
  left join api_key as k on k.workspace_id = q.workspace_id and k.id = q.author_api_key_id
  left join visitor as v on v.workspace_id = q.workspace_id and v.id = q.author_visitor_id
  where q.workspace_id = "message"."workspace_id" and q.id = "message"."reply_to_message_id")`;

/** The quote a client shows. `name` turns the author's name into the one this client uses. */
export function quoteView(
  row: QuoteRow | null,
  name: (row: QuoteRow) => string | null = (one) => one.authorName,
): Quote | null {
  if (row === null) return null;
  const shown = { authorName: name(row), fromVisitor: row.fromVisitor };
  if (row.deleted) return { id: null, ...shown, text: "", hasImage: false };
  return { id: row.id, ...shown, text: plainText(row.body ?? ""), hasImage: row.hasImage };
}

/**
 * The quote as the visitor reads it: an operator by first name, as on replies, and no name for the
 * visitor's own message, which a client calls "You".
 */
export const visitorQuote = (row: QuoteRow | null) =>
  quoteView(row, (quoted) =>
    quoted.fromVisitor
      ? null
      : quoted.byOperator
        ? firstName(quoted.authorName ?? "")
        : quoted.authorName,
  );

/**
 * How a message came: a key's through the REST API or the MCP server, an operator's that sent a
 * key's draft, or a visitor's reply by email.
 */
export const CHANNELS = ["api", "mcp", "draft", "email"] as const;
type Channel = (typeof CHANNELS)[number];

/**
 * A write that did not come the default way: a key's through MCP, an operator's that sent a draft,
 * or a visitor's reply by email, which may come from an address other than the visitor's email.
 */
export type MessageSource =
  | { via: "mcp" }
  | { via: "draft"; draftId: string }
  | { via: "email"; fromAddress: string | null }
  | { via: "outbound"; outbound: OutboundMark; mcp: boolean };

/**
 * A message that an outbound message became: its ID, whether a reply email may carry it, who the
 * visitor sees, a member or the workspace, when not its author, and its buttons, when it has any.
 */
interface OutboundMark {
  id: string;
  sendEmail: boolean;
  sender: { operatorId: string } | "team" | null;
  buttons?: OutboundButton[];
}

/** How a key's write came, when not through the REST API. */
export type KeySource = Extract<MessageSource, { via: "mcp" }>;

type StoredImage = { attachmentId: string; width: number; height: number };
/** A file that is not an image. `size` is in bytes. */
type StoredFile = { attachmentId: string; name: string; size: number };

/** The card of a reply's first bare link: the page's title, and its thumbnail when it had one. */
export type StoredLink = { url: string; title: string; image: StoredImage | null };

/** A message's image or file. One deleted after 12 months, on Dinghy Cloud, keeps only its type. */
export type StoredAttachment =
  | ({ type: "image" } & StoredImage)
  | ({ type: "file" } & StoredFile)
  | { type: "image" | "file"; removed: true };

interface StoredFields {
  id: string;
  conversationId: string;
  seq: bigint;
  kind: MessageKind;
  fromVisitor: boolean;
  /** The operator who sent it, or null for a visitor's message or a key's. */
  authorOperatorId: string | null;
  /** The API key that sent it, or null. */
  authorApiKeyId: string | null;
  /** The sender's own ID, so a client can match a stream copy to its pending line. */
  clientId: string;
  body: string | null;
  attachment: StoredAttachment | null;
  link: StoredLink | null;
  replyTo: QuoteRow | null;
  editedAt: Date | null;
  /** Deleted by an operator: its body and image or file are gone, and it shows as a placeholder. */
  deleted: boolean;
  /** When the visitor's read position first passed this reply, when known. */
  readAt: Date | null;
  /** A bot's handoff note: who it handed the conversation to, with null for the team. */
  handoff: { operatorId: string | null } | null;
  /** The members a note mentions. Empty for any other message. */
  mentions: string[];
  /** The outbound message it came from, or null. */
  outbound: OutboundMark | null;
  /** The button of an outbound message that the visitor's message answered with, or null. */
  button: ChosenButton | null;
  /** Its own position, or its last edit's or delete's, for a stream that sends changes again. */
  changeSeq: bigint;
  createdAt: Date;
}

/**
 * A key's reply: through the API or MCP. `draft`: an operator sent a key's draft. Null for anyone
 * else's message. `email`: a visitor's reply by email, with `fromAddress` when it came from an
 * address other than the visitor's email.
 */
type MessageVia =
  | { via: Exclude<Channel, "email"> | null; fromAddress?: never }
  | { via: "email"; fromAddress: string | null };

export type StoredMessage = StoredFields & MessageVia;

/** A message the visitor may get: any kind but a note. */
export type VisitorMessage = StoredMessage & {
  kind: (typeof VISITOR_KINDS)[number];
  read?: boolean;
};

/** The message as a visitor's, for a read that left notes out. Throws on a note, which is a bug. */
export function visitorMessage(one: StoredMessage): VisitorMessage {
  if (one.kind === "note") throw new Error("A note must never reach a visitor");
  return { ...one, kind: one.kind };
}

export const messageColumns = {
  id: message.id,
  conversationId: message.conversationId,
  seq: message.seq,
  kind: message.kind,
  authorOperatorId: message.authorOperatorId,
  authorVisitorId: message.authorVisitorId,
  authorApiKeyId: message.authorApiKeyId,
  clientId: message.clientId,
  body: message.body,
  metadata: message.metadata,
  replyTo: quoteColumn,
  editedAt: message.editedAt,
  deletedAt: message.deletedAt,
  readAt: message.readAt,
  changedSeq: message.changedSeq,
  createdAt: message.createdAt,
};

interface MessageRow {
  id: string;
  conversationId: string;
  seq: bigint;
  kind: MessageKind;
  authorOperatorId: string | null;
  authorVisitorId: string | null;
  authorApiKeyId: string | null;
  clientId: string;
  body: string | null;
  metadata: unknown;
  replyTo: QuoteRow | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  readAt: Date | null;
  changedSeq: bigint | null;
  createdAt: Date;
}

interface MessageMetadata {
  image?: StoredImage;
  imageRemoved?: boolean;
  file?: StoredFile;
  fileRemoved?: boolean;
  /** Set on an operator's reply sent with its link's card. */
  link?: StoredLink;
  /** Set on a key's reply that came through MCP, an operator's that sent a draft, and an email. */
  via?: Exclude<Channel, "api">;
  /** Set on a reply by email from an address other than the visitor's email: that address. */
  fromAddress?: string;
  /** Set on a bot's handoff note: who it handed the conversation to, or null for the team. */
  handoff?: { operatorId: string | null };
  /** Set on a note that mentions members. */
  mentions?: string[];
  /** Set on a message that an outbound message became. */
  outbound?: OutboundMark;
  /** Set on a visitor's message that answered with an outbound message's button. */
  button?: ChosenButton;
}

/**
 * A key's message without a `via` came through the REST API, which writes none. An outbound
 * message keeps the way its key sent it.
 */
function viaOf(meta: MessageMetadata | null, authorApiKeyId: string | null): MessageVia {
  if (meta?.via === "email") return { via: "email", fromAddress: meta.fromAddress ?? null };
  if (meta?.via === "draft") return { via: "draft" };
  return { via: authorApiKeyId === null ? null : (meta?.via ?? "api") };
}

/** What a message's metadata holds about the way it came. */
function sourceMetadata(source: MessageSource | undefined): MessageMetadata {
  if (source === undefined) return {};
  if (source.via === "outbound") {
    return { outbound: source.outbound, ...(source.mcp && { via: "mcp" }) };
  }
  if (source.via === "email") {
    return {
      via: "email",
      ...(source.fromAddress !== null && { fromAddress: source.fromAddress }),
    };
  }
  return { via: source.via };
}

/** The attachment from the metadata, which keeps the shape that messages have always stored. */
function attachmentOf(meta: MessageMetadata | null): StoredAttachment | null {
  if (meta?.image !== undefined) return { type: "image", ...meta.image };
  if (meta?.file !== undefined) return { type: "file", ...meta.file };
  if (meta?.imageRemoved === true) return { type: "image", removed: true };
  if (meta?.fileRemoved === true) return { type: "file", removed: true };
  return null;
}

export function stored({
  authorVisitorId,
  metadata,
  deletedAt,
  changedSeq,
  ...row
}: MessageRow): StoredMessage {
  const meta = metadata as MessageMetadata | null;
  return {
    ...row,
    attachment: attachmentOf(meta),
    link: meta?.link ?? null,
    fromVisitor: authorVisitorId !== null,
    deleted: deletedAt !== null,
    ...viaOf(meta, row.authorApiKeyId),
    handoff: meta?.handoff ?? null,
    mentions: meta?.mentions ?? [],
    outbound: meta?.outbound ?? null,
    button: meta?.button ?? null,
    changeSeq: changedSeq ?? row.seq,
  };
}

/**
 * Unassigns a conversation whose assignee left the team. Such an assignee hides it from everyone's
 * waiting count and lists, and a reply would not take it over.
 */
async function dropDepartedAssignee(tx: Transaction, workspaceId: string, conversationId: string) {
  const stillMember = tx
    .select({ operatorId: workspaceMember.operatorId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(workspaceMember.operatorId, conversation.assigneeOperatorId),
        isNull(workspaceMember.removedAt),
      ),
    );
  await tx
    .update(conversation)
    .set({ assigneeOperatorId: null })
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.id, conversationId),
        notExists(stillMember),
      ),
    );
}

/**
 * The conversation a visitor's message goes to: their open one, else their newest closed one,
 * reopened with its assignee, else a new one. No time limit applies, so a visitor keeps one thread.
 * A message for one conversation goes there, reopened if closed, and never to another. The
 * workspace lock makes this safe to race. `team` names who reopens or starts it for an outbound
 * message, when not the visitor.
 */
export async function visitorConversation(
  tx: Transaction,
  workspaceId: string,
  author: VisitorAuthor,
  startedPage: string | null,
  team?: { reopenedBy: StatusActor },
): Promise<{ id: string; started: "created" | "reopened" | null }> {
  const [newest] = await newestConversation(tx, workspaceId, author);
  return takeConversation(tx, workspaceId, author, newest, startedPage, team);
}

type VisitorAuthor = Extract<Author, { kind: "visitor" }>;

interface NewestConversation {
  id: string;
  status: "open" | "closed";
}

/** The conversation a visitor's message goes to as it stands: their open one first, else the newest. */
const newestConversation = (
  tx: Transaction,
  workspaceId: string,
  { visitorId, conversationId }: VisitorAuthor,
) =>
  tx
    .select({ id: conversation.id, status: conversation.status })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, visitorId),
        conversationId === undefined ? undefined : eq(conversation.id, conversationId),
      ),
    )
    .orderBy(sql`${conversation.status} = 'open' desc`, desc(conversation.createdAt))
    .limit(1);

/** visitorConversation, from the newest conversation already read under the workspace lock. */
async function takeConversation(
  tx: Transaction,
  workspaceId: string,
  { visitorId, conversationId }: VisitorAuthor,
  newest: NewestConversation | undefined,
  startedPage: string | null,
  team?: { reopenedBy: StatusActor },
): Promise<{ id: string; started: "created" | "reopened" | null }> {
  if (newest?.status === "open") return { id: newest.id, started: null };
  if (newest !== undefined) {
    const opener = team?.reopenedBy ?? { kind: "visitor", visitorId };
    await setConversationStatus(tx, workspaceId, newest.id, "open", opener);
    await dropDepartedAssignee(tx, workspaceId, newest.id);
    return { id: newest.id, started: "reopened" };
  }
  if (conversationId !== undefined) throw new Error("The visitor's conversation is gone");
  const [created] = await tx
    .insert(conversation)
    .values({
      workspaceId,
      visitorId,
      startedPage,
      startedBy: team === undefined ? "visitor" : "team",
    })
    .returning({ id: conversation.id });
  if (created === undefined) throw new Error("The conversation insert returned no row");
  return { id: created.id, started: "created" };
}

/**
 * True when the workspace has an enabled webhook, read in the event's own insert, so a workspace
 * with none gives the worker nothing to do.
 */
export const wantsWebhook = (workspaceId: string) =>
  sql<boolean>`exists (select 1 from ${webhook} where ${webhook.workspaceId} = ${workspaceId} and ${webhook.enabled})`;

/** An image or a file that is stored, and waits for its message. */
export type NewAttachment = {
  attachmentId: string;
  storageKey: string;
  byteSize: number;
  contentType: string;
} & ({ type: "image"; width: number; height: number } | { type: "file"; name: string });

export type NewImage = Extract<NewAttachment, { type: "image" }>;

/** A link's card that waits for its reply, with its thumbnail stored. */
export type NewLink = { url: string; title: string; image: NewImage | null };

const linkMetadata = ({ url, title, image }: NewLink): StoredLink => ({
  url,
  title,
  image: image && { attachmentId: image.attachmentId, width: image.width, height: image.height },
});

/** What a message's metadata holds about its image or file. */
const attachmentMetadata = ({ attachmentId, ...attachment }: NewAttachment): MessageMetadata =>
  attachment.type === "image"
    ? { image: { attachmentId, width: attachment.width, height: attachment.height } }
    : { file: { attachmentId, name: attachment.name, size: attachment.byteSize } };

/**
 * The quoted message is not a message people wrote in this conversation, or it was deleted. A reply
 * cannot quote a note, as the visitor would see the quote.
 */
export class InvalidReplyToError extends Error {
  constructor() {
    super("The quoted message is not in this conversation.");
  }
}

/**
 * Throws InvalidReplyToError unless the quoted message is a live chat line of this conversation, or
 * for a note, a live note too.
 */
export async function checkQuote(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  messageId: string,
  isNote: boolean,
): Promise<void> {
  const [found] = await tx
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.id, messageId),
        eq(message.conversationId, conversationId),
        isNote ? isWritten() : isChat(),
        isNull(message.deletedAt),
      ),
    );
  if (found === undefined) throw new InvalidReplyToError();
}

/** Whether the conversation exists and is open. */
export async function conversationIsOpen(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<boolean> {
  const [found] = await tx
    .select({ status: conversation.status })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  return found?.status === "open";
}

export class ConversationClosedError extends Error {
  constructor() {
    super("This conversation is closed.");
  }
}

/** The workspace stopped taking messages: it was suspended, became read-only or was deleted. */
export class WorkspaceClosedError extends Error {
  readonly access: WorkspaceAccess;
  constructor(access: WorkspaceAccess) {
    super(`This workspace takes no messages: ${access}.`);
    this.access = access;
  }
}

/** The workspace's access when it takes no message from this author, or null when it takes one. */
export async function refusedAccess(
  tx: Transaction,
  workspaceId: string,
  author: Author,
): Promise<WorkspaceAccess | null> {
  return refusal(tx, workspaceId, author, await workspaceAccess(tx, workspaceId));
}

/** The access that refuses this author's message, from the access just read, or null. */
async function refusal(
  tx: Transaction,
  workspaceId: string,
  author: Author,
  found: WorkspaceAccess,
): Promise<WorkspaceAccess | null> {
  const welcome = !writable(found) && (await inWelcomeChat(tx, workspaceId, author));
  const access = welcome ? await welcomeAccess(tx, workspaceId, found) : found;
  return writableFor(access, { welcome }) ? null : access;
}

/** Waits for a write, and returns a WorkspaceClosedError instead of throwing it. */
export const catchClosed = <T>(write: Promise<T>): Promise<T | WorkspaceClosedError> =>
  write.catch((error: unknown) => {
    if (error instanceof WorkspaceClosedError) return error;
    throw error;
  });

/** Waits for a write, and returns `{ kind: "closed" }` instead of throwing ConversationClosedError. */
export const catchConversationClosed = <T>(write: Promise<T>): Promise<T | { kind: "closed" }> =>
  write.catch((error: unknown) => {
    if (error instanceof ConversationClosedError) return { kind: "closed" as const };
    throw error;
  });

/** Takes the next position and the workspace row lock, which lasts until commit. */
export const nextSeq = (tx: Transaction, workspaceId: string): Promise<bigint> =>
  takeSeqs(tx, workspaceId, 1);

/** Takes `count` positions in a row and the workspace row lock. Answers the first position. */
async function takeSeqs(tx: Transaction, workspaceId: string, count: number): Promise<bigint> {
  const [last] = await tx
    .update(workspace)
    .set({ eventSeq: sql`${workspace.eventSeq} + ${count}` })
    .where(eq(workspace.id, workspaceId))
    .returning({ seq: workspace.eventSeq });
  if (last === undefined) throw new Error("The workspace row is missing");
  return last.seq - BigInt(count - 1);
}

/**
 * Takes the workspace row lock, which lasts until commit, without taking a position: a write that
 * may take none, such as a key's reply that the gate refuses. It reads whether bots are paused,
 * which the pause changes under the same lock.
 */
export async function lockWorkspace(
  tx: Transaction,
  workspaceId: string,
): Promise<{ botsPaused: boolean }> {
  const [row] = await tx
    .select({ botsPausedAt: workspace.botsPausedAt })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for("no key update");
  if (row === undefined) throw new Error("The workspace row is missing");
  return { botsPaused: row.botsPausedAt !== null };
}

/**
 * Whether the message goes to a welcome chat. A welcome chat's visitor has no other conversation,
 * so a visitor's message, which is a copy from the other side, is checked by its visitor.
 */
async function inWelcomeChat(tx: Transaction, workspaceId: string, author: Author) {
  const target =
    author.kind === "visitor"
      ? eq(conversation.visitorId, author.visitorId)
      : eq(conversation.id, author.conversationId);
  const [row] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), target, eq(conversation.welcome, true)))
    .limit(1);
  return row !== undefined;
}

/**
 * Writes a message and its event in the caller's transaction. A retry returns the original.
 *
 * The first statement takes the workspace row lock, and the lock lasts until commit. So the order
 * of the sequence matches the order of commits, and a client at cursor N can never miss a message
 * below N that commits later. A retry leaves a gap in the sequence, which is harmless.
 *
 * Keep the caller's transaction short, because this lock serializes writes in the workspace. An
 * image, a file or a link's thumbnail counts against the plan's storage under the same lock, and
 * throws StorageFullError past it.
 *
 * The routes refuse a closed workspace up front, but an upload can take a while to arrive. So this
 * reads the workspace's access again under the lock, which `chat suspend` and the billing change to
 * read-only also take, and throws WorkspaceClosedError.
 */
export async function appendMessage(
  tx: Transaction,
  workspaceId: string,
  author: Author,
  input: {
    clientId: string;
    body?: string;
    page?: string | null;
    /** False for a message that nobody needs to hear about, such as the cloud's welcome. */
    alert?: boolean;
    /** An earlier message of the same conversation that this one quotes. */
    replyToMessageId?: string | undefined;
    source?: MessageSource | undefined;
    /** A bot's handoff note: who takes the conversation, with null for the team. */
    handoffTo?: string | null | undefined;
    /** A visitor's answer with an outbound message's button. */
    button?: ChosenButton | undefined;
    /** The caller created the conversation for this message, as an outbound message does. */
    conversationCreated?: boolean;
  } & (
    | { attachment?: NewAttachment; link?: NewLink | undefined; note?: false }
    | { attachment?: undefined; note: true; mentions?: string[] | undefined }
  ),
  limits: Pick<Limits, "mayStore"> = NO_LIMITS,
): Promise<{ message: StoredMessage; created: boolean; conversationStarted: boolean }> {
  const seq = await nextSeq(tx, workspaceId);
  const sender =
    author.kind === "visitor"
      ? eq(message.authorVisitorId, author.visitorId)
      : author.kind === "operator"
        ? eq(message.authorOperatorId, author.operatorId)
        : eq(message.authorApiKeyId, author.apiKeyId);
  const sameClientId = and(
    eq(message.workspaceId, workspaceId),
    sender,
    eq(message.clientId, input.clientId),
  );
  // The access, the retry lookup and a visitor's conversation, in one statement of their own after
  // the lock: it sees every change committed before the lock, such as a suspension or a change to
  // read-only, which take the same lock, an original message that committed before this retry got
  // the lock, and a close or a reopen of the conversation.
  const newest =
    author.kind === "visitor"
      ? sql`(select row_to_json(newest) from (${newestConversation(tx, workspaceId, author)}) as newest)`
      : sql`null`;
  const checked = await tx.execute<{
    access: WorkspaceAccess;
    existing_id: string | null;
    newest: NewestConversation | null;
  }>(
    sql`select workspace_access(${workspaceId}) as access,
      (${tx.select({ id: message.id }).from(message).where(sameClientId)}) as existing_id,
      ${newest} as newest`,
  );
  const refused = await refusal(tx, workspaceId, author, checked.rows[0]?.access ?? "deleted");
  if (refused !== null) throw new WorkspaceClosedError(refused);

  // A retry is rare, so only then does this read the whole original.
  const existingId = checked.rows[0]?.existing_id ?? null;
  const [existing] =
    existingId === null
      ? []
      : await tx
          .select(messageColumns)
          .from(message)
          .where(and(eq(message.workspaceId, workspaceId), eq(message.id, existingId)));
  if (existing !== undefined) {
    // A retry after a lost answer must still tell the widget, so this asks whether the original
    // was its conversation's first message. Only a visitor's message starts one.
    const original = { message: stored(existing), created: false };
    if (author.kind !== "visitor") return { ...original, conversationStarted: false };
    const [earlier] = await tx
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.workspaceId, workspaceId),
          eq(message.conversationId, existing.conversationId),
          lt(message.seq, existing.seq),
        ),
      )
      .limit(1);
    return { ...original, conversationStarted: earlier === undefined };
  }

  // After the retry lookup, and under the lock, so a close cannot slip in before this reply and a
  // retry of a reply that already committed still gets its original message. A note goes in a
  // closed conversation too, and never assigns it.
  const isNote = input.note === true;
  let assignsReplier = false;
  if (author.kind !== "visitor" && !isNote) {
    const [target] = await tx
      .select({ status: conversation.status, assignee: conversation.assigneeOperatorId })
      .from(conversation)
      .where(
        and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, author.conversationId)),
      );
    if (target?.status !== "open") throw new ConversationClosedError();
    // An outbound message assigns its sender when the visitor answers, if anyone.
    assignsReplier =
      author.kind === "operator" &&
      input.source?.via !== "outbound" &&
      target.assignee === null &&
      !(await hasOperatorReply(tx, workspaceId, author.conversationId));
  }
  const { attachment: upload } = input;
  const link = input.note === true ? undefined : input.link;
  // A link's thumbnail is an attachment row too, so deletes, storage and retention count it.
  const kept = upload ?? link?.image ?? undefined;
  if (kept !== undefined && !(await limits.mayStore(tx, workspaceId, kept.byteSize))) {
    throw new StorageFullError();
  }

  const target =
    author.kind === "visitor"
      ? await takeConversation(
          tx,
          workspaceId,
          author,
          checked.rows[0]?.newest ?? undefined,
          input.page ?? null,
        )
      : { id: author.conversationId, started: null };
  const conversationId = target.id;
  const created = target.started === "created" || input.conversationCreated === true;
  // The reopen's status line took a later position than this message's, and must come first.
  const messageSeq = target.started === "reopened" ? await nextSeq(tx, workspaceId) : seq;
  if (input.replyToMessageId !== undefined) {
    await checkQuote(tx, workspaceId, conversationId, input.replyToMessageId, isNote);
  }
  const mentions = isNote
    ? await mentionable(
        tx,
        workspaceId,
        input.mentions ?? [],
        author.kind === "operator" ? author.operatorId : null,
      )
    : [];
  const metadata: MessageMetadata = {
    ...(upload !== undefined && attachmentMetadata(upload)),
    ...(link !== undefined && { link: linkMetadata(link) }),
    ...sourceMetadata(input.source),
    ...(input.button !== undefined && { button: input.button }),
    ...(input.handoffTo !== undefined && { handoff: { operatorId: input.handoffTo } }),
    ...(mentions.length > 0 && { mentions }),
  };
  // Made here, so the event's insert can name it in the message's own statement.
  const messageId = randomUUID();
  // The payload holds IDs only, so deleting a message removes its text.
  const noted = tx.$with("noted").as(
    tx.insert(event).values({
      workspaceId,
      seq: messageSeq,
      kind: "message.created",
      payload: {
        messageId,
        conversationId,
        fromVisitor: author.kind === "visitor",
        ...(created ? { conversationCreated: true } : {}),
        ...(mentions.length > 0 && { mentions }),
      } satisfies MessagePayload,
      // A note alerts only the members it mentions, and its visitor never hears of it.
      needsAlert: isNote ? mentions.length > 0 : (input.alert ?? true),
      needsWebhook: wantsWebhook(workspaceId),
    }),
  );
  // A note is not activity in the chat, so the inbox keeps the conversation in its place. The
  // visitor writing ends a snooze, under the lock, so a snooze that races this message cannot hide it.
  const touched = tx.$with("touched", {}).as(
    tx
      .update(conversation)
      .set({
        updatedAt: sql`now()`,
        ...(author.kind === "visitor" && { snoozedAt: null, snoozedUntil: null }),
      })
      .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)))
      .getSQL(),
  );
  // One statement for the message, its event and the conversation's activity, so the workspace
  // lock waits on one round trip for the three. Each part writes another table.
  const [row] = await tx
    .with(...(isNote ? [noted] : [noted, touched]))
    .insert(message)
    .values({
      id: messageId,
      workspaceId,
      conversationId,
      seq: messageSeq,
      kind: isNote ? "note" : (upload?.type ?? "text"),
      clientId: input.clientId,
      body: input.body ?? null,
      metadata,
      replyToMessageId: input.replyToMessageId ?? null,
      ...(author.kind === "visitor"
        ? { authorVisitorId: author.visitorId }
        : author.kind === "operator"
          ? { authorOperatorId: author.operatorId }
          : { authorApiKeyId: author.apiKeyId }),
    })
    .returning(messageColumns);
  if (row === undefined) throw new Error("The message insert returned no row");
  if (kept !== undefined) {
    await tx.insert(attachment).values({
      workspaceId,
      id: kept.attachmentId,
      messageId: row.id,
      storageKey: kept.storageKey,
      byteSize: kept.byteSize,
      contentType: kept.contentType,
      ...(kept.type === "image"
        ? { width: kept.width, height: kept.height }
        : { filename: kept.name }),
    });
  }

  // The operator who answers an unassigned conversation first takes it. A key's reply never does.
  if (assignsReplier && author.kind === "operator") {
    await assignConversation(tx, workspaceId, conversationId, author.operatorId);
  }
  // A new visitor message, or a person's answer, leaves the drafts that wait behind. A note reaches
  // no visitor, so it answers nothing. A reopened conversation keeps its drafts, so they go stale too.
  if ((author.kind === "visitor" && !created) || (author.kind === "operator" && !isNote)) {
    const sentDraftId = input.source?.via === "draft" ? input.source.draftId : undefined;
    await markDraftsStale(tx, workspaceId, conversationId, sentDraftId);
  }
  return { message: stored(row), created: true, conversationStarted: created };
}

/**
 * The members a note may mention, of those it names: the current members, without its author, who
 * needs no alert of their own note.
 */
export async function mentionable(
  tx: Transaction,
  workspaceId: string,
  named: string[],
  authorOperatorId: string | null,
): Promise<string[]> {
  const wanted = [...new Set(named)].filter((id) => id !== authorOperatorId);
  if (wanted.length === 0) return [];
  const members = await tx
    .select({ id: workspaceMember.operatorId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        inArray(workspaceMember.operatorId, wanted),
        isNull(workspaceMember.removedAt),
      ),
    );
  return wanted.filter((id) => members.some((member) => member.id === id));
}

/**
 * A visitor wrote again, or a person answered, so the drafts that wait may answer an older question.
 * They stay, marked stale, their change requests end, and a `draft.changed` event tells the operator
 * apps. The draft that an
 * operator sends is not one of them.
 */
async function markDraftsStale(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  sentDraftId: string | undefined,
) {
  const marked = await tx
    .update(draftReply)
    .set({ staleAt: sql`now()` })
    .where(
      and(
        eq(draftReply.workspaceId, workspaceId),
        eq(draftReply.conversationId, conversationId),
        isNull(draftReply.resolved),
        isNull(draftReply.staleAt),
        sentDraftId === undefined ? undefined : ne(draftReply.id, sentDraftId),
      ),
    )
    .returning({ id: draftReply.id });
  if (marked.length === 0) return;
  await cancelChangeRequests(
    tx,
    workspaceId,
    marked.map((one) => one.id),
  );
  await recordConversationChange(tx, workspaceId, conversationId, "draft.changed");
}

/**
 * Ends the change requests that wait on these drafts, because the draft was sent, discarded or went
 * stale: a new draft for it would answer an old question.
 */
export async function cancelChangeRequests(
  tx: Transaction,
  workspaceId: string,
  draftIds: string[],
): Promise<void> {
  await tx
    .update(draftChangeRequest)
    .set({ status: "cancelled", resolvedAt: sql`now()` })
    .where(
      and(
        eq(draftChangeRequest.workspaceId, workspaceId),
        inArray(draftChangeRequest.draftId, draftIds),
        eq(draftChangeRequest.status, "pending"),
      ),
    );
}

/** Whether an operator has replied in this conversation. */
async function hasOperatorReply(tx: Transaction, workspaceId: string, conversationId: string) {
  const [found] = await tx
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversationId),
        isNotNull(message.authorOperatorId),
        isChat(),
      ),
    )
    .limit(1);
  return found !== undefined;
}

interface ReadState {
  lastReadSeq: bigint;
  unread: number;
}

/** How many operator messages this visitor has not read. */
export async function readState(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
): Promise<ReadState> {
  const [row] = await tx
    .select({ lastReadSeq: visitor.lastReadSeq })
    .from(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId)));
  if (row === undefined) return { lastReadSeq: 0n, unread: 0 };
  const unread = await tx.$count(
    tx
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
          eq(message.workspaceId, workspaceId),
          eq(conversation.visitorId, visitorId),
          isNull(message.authorVisitorId),
          isChat(),
          isNull(message.deletedAt),
          isNull(message.readAt),
          gt(
            message.seq,
            sql`greatest(${row.lastReadSeq}::bigint, ${conversation.visitorReadSeq})`,
          ),
        ),
      ),
  );
  return { lastReadSeq: row.lastReadSeq, unread };
}

/**
 * Moves the read position forward. It never moves back, because tabs can report out of order, and
 * it stops at the feed's position, so a wrong value cannot hide messages that arrive later. Answers
 * the team replies it passed, the only lines whose receipts change.
 */
export async function markRead(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  seq: bigint,
): Promise<string[]> {
  const target = sql`least(${seq}::bigint, (
    select ${workspace.eventSeq} from ${workspace} where ${workspace.id} = ${workspaceId}
  ))`;
  const one = and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId));
  const [before] = await tx
    .select({ lastReadSeq: visitor.lastReadSeq })
    .from(visitor)
    .where(one)
    .for("no key update");
  if (before === undefined) return [];
  const [moved] = await tx
    .update(visitor)
    .set({ lastReadSeq: target })
    .where(and(one, sql`${visitor.lastReadSeq} < ${target}`))
    .returning({ lastReadSeq: visitor.lastReadSeq });
  if (moved === undefined) return [];
  // The replies this read passed, so their info can say when the visitor read them.
  const passed = await tx
    .update(message)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        inArray(message.conversationId, visitorConversations(tx, workspaceId, visitorId)),
        isNull(message.authorVisitorId),
        isChat(),
        isNull(message.readAt),
        gt(message.seq, before.lastReadSeq),
        sql`${message.seq} > (
          select c.visitor_read_seq from conversation c
          where c.workspace_id = ${message.workspaceId} and c.id = ${message.conversationId}
        )`,
        lte(message.seq, moved.lastReadSeq),
      ),
    )
    .returning({ id: message.id });
  return passed.map((one) => one.id);
}

const visitorConversations = (tx: Transaction, workspaceId: string, visitorId: string) =>
  tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.visitorId, visitorId)));

export interface Cursor {
  generation: number;
  seq: bigint;
}

export function formatCursor({ generation, seq }: Cursor): string {
  return `${generation}.${seq}`;
}

// 18 digits always fit a Postgres bigint, and 9 always fit an integer.
export const CURSOR_PATTERN = /^\d{1,9}\.\d{1,18}$/;

export function parseCursor(value: string): Cursor {
  const [generation = "", seq = ""] = value.split(".");
  return { generation: Number(generation), seq: BigInt(seq) };
}

interface MessagePage {
  messages: VisitorMessage[];
  cursor: Cursor;
  hasMore: boolean;
  /** The cursor is from before a restore or an import, so the client must load from the start. */
  resync: boolean;
}

/** One visitor's messages after a cursor, in commit order. */
export async function listVisitorMessages(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  after: Cursor | undefined,
  limit: number,
): Promise<MessagePage> {
  const [current] = await tx
    .select({ generation: workspace.feedGeneration })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (current === undefined) throw new Error("The workspace row is missing");
  const start = { generation: current.generation, seq: 0n };
  if (after !== undefined && after.generation !== current.generation) {
    return { messages: [], cursor: start, hasMore: false, resync: true };
  }

  const position = after ?? start;
  // An edit or a delete sends the message again, at its change's position. New rows and changed
  // rows are read apart, so each read follows an index: message_seq_key and message_changed_idx.
  // A note is the team's own, so the visitor never gets it.
  const read = (condition: SQL | undefined, order: AnyColumn) =>
    tx
      .select({
        ...messageColumns,
        read: sql<boolean>`${message.readAt} is not null or ${message.seq} <= ${conversation.visitorReadSeq}`,
      })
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
          eq(message.workspaceId, workspaceId),
          eq(conversation.visitorId, visitorId),
          ne(message.kind, "note"),
          condition,
        ),
      )
      .orderBy(asc(order))
      .limit(limit + 1);
  const fresh = await read(
    and(gt(message.seq, position.seq), isNull(message.changedSeq)),
    message.seq,
  );
  const changed = await read(gt(message.changedSeq, position.seq), message.changedSeq);
  const rows = [...fresh, ...changed]
    .map(({ read, ...row }) => ({ ...visitorMessage(stored(row)), ...(read && { read }) }))
    .sort((one, other) => (one.changeSeq < other.changeSeq ? -1 : 1));
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    messages: page,
    cursor: { generation: current.generation, seq: last?.changeSeq ?? position.seq },
    hasMore: rows.length > limit,
    resync: false,
  };
}

export interface ConversationRow {
  id: string;
  status: "open" | "closed";
  updatedAt: Date;
  assigneeOperatorId: string | null;
  startedPage: string | null;
  /** `team` when an outbound message started it. */
  startedBy: "visitor" | "team";
  welcome: boolean;
  visitorId: string;
  visitorBlockedAt: Date | null;
  visitorEmail: string | null;
  visitorUserId: string | null;
  visitorName: string | null;
  visitorAttributes: unknown;
  visitorPageContext: unknown;
  visitorDevice: string | null;
  visitorLastPage: string | null;
  visitorLastSeenAt: Date | null;
  visitorCountry: string | null;
  visitorTimeZone: string | null;
  visitorLocale: Locale | null;
  /** A test visitor, made by a bot's simulated message. */
  visitorIsTest: boolean;
  /** Since when a person handles it, so bots stay quiet. */
  humanSince: Date | null;
  /** The assignee's name, for the handler. */
  assigneeName: string | null;
  /** The key that took part last, whoever handles it now, or null when none did. */
  botKey: KeyName | null;
  /** Null unless it is snoozed now. */
  snooze: Snooze | null;
  /** Its labels' IDs. */
  labelIds: string[];
}

/** How long a snooze lasts: until a time, or with null until the visitor writes. */
export interface Snooze {
  until: Date | null;
}

/** A key's ID and name. */
interface KeyName {
  id: string;
  name: string;
}

/** The assignee's name, read in the same statement as each listed row. */
const assigneeName = sql<string | null>`(
  select o.name from operator as o where o.id = "conversation"."assignee_operator_id")`;

/**
 * The key that wrote the conversation's newest message, draft or note, or handed it off. A note is a
 * message, so one probe reads both. Read in the same statement as each listed row, with one backward
 * index probe per table and no sort.
 */
const botKey = sql<KeyName | null>`(
  select json_build_object('id', k.id, 'name', k.name) from api_key as k
  where k.workspace_id = "conversation"."workspace_id" and k.id = coalesce((
    select case greatest(by_message.at, by_draft.at)
      when by_message.at then by_message.key_id
      when by_draft.at then by_draft.key_id end
    from (select 1) as one
    left join lateral (
      select m.author_api_key_id as key_id, m.created_at as at from message as m
      where m.workspace_id = "conversation"."workspace_id" and m.conversation_id = "conversation"."id"
        and m.author_api_key_id is not null
      order by m.seq desc limit 1) as by_message on true
    left join lateral (
      select d.api_key_id as key_id, d.created_at as at from draft_reply as d
      where d.workspace_id = "conversation"."workspace_id" and d.conversation_id = "conversation"."id"
      order by d.created_at desc limit 1) as by_draft on true
  ), "conversation"."handoff_by_api_key_id"))`;

/**
 * Whether a conversation is snoozed now: an operator snoozed it and its time, if any, has not come.
 * A visitor message, a close and a reopen clear the snooze, so only the time is read here. `row` names
 * the conversation in a statement written by hand, such as sql`c`.
 */
const snoozedNow = (row: SQLWrapper = conversation) =>
  sql<boolean>`(${row}.snoozed_at is not null and (${row}.snoozed_until is null or ${row}.snoozed_until > now()))`;

/**
 * The conversation's labels, read in the same statement as each listed row. The primary key's order,
 * so the probe needs no sort.
 */
const labelIds = sql<string[]>`array(
  select l.label_id from conversation_label as l
  where l.workspace_id = "conversation"."workspace_id" and l.conversation_id = "conversation"."id"
  order by l.label_id)`;

const conversationColumns = {
  id: conversation.id,
  status: conversation.status,
  updatedAt: conversation.updatedAt,
  assigneeOperatorId: conversation.assigneeOperatorId,
  startedPage: conversation.startedPage,
  startedBy: conversation.startedBy,
  welcome: conversation.welcome,
  visitorId: conversation.visitorId,
  visitorBlockedAt: visitor.blockedAt,
  visitorEmail: visitor.email,
  visitorUserId: visitor.userId,
  visitorName: visitor.name,
  visitorAttributes: visitor.attributes,
  visitorPageContext: visitor.pageContext,
  visitorDevice: visitor.device,
  visitorLastPage: visitor.lastPage,
  visitorLastSeenAt: visitor.lastSeenAt,
  visitorCountry: visitor.country,
  visitorTimeZone: visitor.timeZone,
  visitorLocale: visitor.locale,
  visitorIsTest: visitor.isTest,
  humanSince: conversation.humanSince,
  assigneeName,
  botKey,
  snoozed: snoozedNow(),
  snoozedUntil: conversation.snoozedUntil,
  labelIds,
};

/** A row with its snooze as one value, so an ended snooze's time never reads as a snooze. */
function withSnooze<Row extends { snoozed: boolean; snoozedUntil: Date | null }>({
  snoozed,
  snoozedUntil,
  ...row
}: Row) {
  return { ...row, snooze: snoozed ? { until: snoozedUntil } : null };
}

/** The visitor-wide cursor and any earlier read this conversation kept through a merge. */
export const visitorReadSeq =
  sql<bigint>`greatest(${visitor.lastReadSeq}, ${conversation.visitorReadSeq})`.mapWith(
    visitor.lastReadSeq,
  );

/** Joins a conversation to its visitor, inside the same workspace. */
export function joinVisitor() {
  return and(
    eq(visitor.workspaceId, conversation.workspaceId),
    eq(visitor.id, conversation.visitorId),
  );
}

/**
 * A conversation's visitor, or undefined. With `lock`, the visitor's row stays locked until commit.
 * A change to a message takes this lock before the message's, as a read does. FOR NO KEY UPDATE still
 * orders edits and reads, and lets a planner's chat link pass its foreign key check on this row.
 */
export async function conversationVisitor(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  lock?: "no key update",
) {
  const query = tx
    .select({ id: visitor.id, email: visitor.email, lastReadSeq: visitorReadSeq })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  const [row] = lock === undefined ? await query : await query.for(lock, { of: visitor });
  return row;
}

type ChatKind = (typeof CHAT_KINDS)[number];

/** A chat message's kind, for a subquery that `isChat` already filtered. */
const chatKind = () => sql<ChatKind>`${message.kind}`.as("kind");

/** The newest chat message of a conversation, as a list shows it. */
export interface LastMessage {
  body: string | null;
  /** A file that was removed has no body, and only its kind tells it from an image. */
  kind: ChatKind;
  fromVisitor: boolean;
  createdAt: Date;
}

const conversationSubject = sql<string | null>`(
  select nullif(left(btrim(split_part(m.body, chr(10), 1)), 120), '')
  from ${message} as m
  where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
    and m.kind = 'text' and m.deleted_at is null
  order by m.seq limit 1
)`;

const hasReadyDraft = (operatorId: string | null) =>
  operatorId === null
    ? sql<boolean>`false`
    : sql<boolean>`exists (
  select 1 from ${draftReply} as d
  where d.workspace_id = ${conversation}.workspace_id and d.conversation_id = ${conversation}.id
    and d.resolved is null and d.stale_at is null
)`;

export interface ConversationSummary extends ConversationRow {
  waitingSince?: string;
  queueAt?: string;
  hasReadyDraft: boolean;
  subject: string | null;
  lastMessage: LastMessage | null;
  unread: boolean;
}

/**
 * Whether a conversation, named by its alias in the query, is a bot's test visitor's. Nobody is
 * told about one: it alerts nobody, is never unread and stays out of the numbers.
 */
export const conversationHasTestVisitor = (alias: SQL) => sql<boolean>`exists (
  select 1 from ${visitor} as tv
  where tv.workspace_id = ${alias}.workspace_id and tv.id = ${alias}.visitor_id and tv.is_test
)`;

/**
 * Whether a conversation, named by its alias in the query, counts in the numbers: neither the
 * welcome chat nor a bot's test visitor's.
 */
export const countedConversation = (alias: SQL) =>
  sql<boolean>`not ${alias}.welcome and not ${conversationHasTestVisitor(alias)}`;

/**
 * Whether the conversation in the query has a visitor message, or a note that mentions this
 * operator, past their read position. An API key, null here, has no position, so nothing is unread
 * for it. A bot's test visitor is never unread, as it alerts nobody. Any other note is not a
 * message, so it is never unread. The probe walks message_conversation_idx from the position up.
 */
function unreadBy(operatorId: string | null) {
  if (operatorId === null) return sql<boolean>`false`;
  // Aliased, because Drizzle leaves the table off a column when a query has no join.
  return sql<boolean>`not ${conversationHasTestVisitor(sql`${conversation}`)} and exists (
    select 1 from ${message} as m
    where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
      and (m.author_visitor_id is not null or m.kind = 'note' and m.metadata->'mentions' ? ${operatorId})
      and m.deleted_at is null
      and m.seq > coalesce((
        select r.read_seq from ${conversationRead} as r
        where r.workspace_id = ${conversation}.workspace_id and r.conversation_id = ${conversation}.id
          and r.operator_id = ${operatorId}
      ), 0)
  )`;
}

/** Whether one conversation is unread for this operator. False for an API key, as null. */
export async function isUnread(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  operatorId: string | null,
): Promise<boolean> {
  const [row] = await tx
    .select({ unread: unreadBy(operatorId) })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  return row?.unread === true;
}

/**
 * Moves an operator's read position in a conversation forward to `seq`. It never moves back, as
 * tabs can report out of order, and it stops at the conversation's newest message. False when the
 * conversation does not exist.
 */
export async function markConversationRead(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  operatorId: string,
  seq: bigint,
): Promise<boolean> {
  const result = await tx.execute(sql`
    insert into ${conversationRead} (workspace_id, conversation_id, operator_id, read_seq)
    select c.workspace_id, c.id, ${operatorId}, least(${seq}::bigint, coalesce((
             select max(m.seq) from ${message} as m
             where m.workspace_id = c.workspace_id and m.conversation_id = c.id
           ), 0))
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and c.id = ${conversationId}
    on conflict (workspace_id, conversation_id, operator_id) do update
      set read_seq = greatest(${conversationRead}.read_seq, excluded.read_seq)
    returning 1`);
  return result.rows.length > 0;
}

/**
 * Marks these conversations read up to their newest message, for one operator, in one statement. A
 * position never moves back. The conversations whose position moved, or that had none.
 */
export async function markConversationsRead(
  tx: Transaction,
  workspaceId: string,
  conversationIds: string[],
  operatorId: string,
): Promise<Set<string>> {
  if (conversationIds.length === 0) return new Set();
  const result = await tx.execute<{ conversation_id: string }>(sql`
    insert into ${conversationRead} (workspace_id, conversation_id, operator_id, read_seq)
    select c.workspace_id, c.id, ${operatorId}, coalesce((
             select max(m.seq) from ${message} as m
             where m.workspace_id = c.workspace_id and m.conversation_id = c.id
           ), 0)
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and c.id in ${conversationIds}
    on conflict (workspace_id, conversation_id, operator_id) do update
      set read_seq = greatest(${conversationRead}.read_seq, excluded.read_seq)
      where ${conversationRead}.read_seq < excluded.read_seq
    returning conversation_id`);
  return new Set(result.rows.map((row) => row.conversation_id));
}

/**
 * Marks every conversation read up to its newest message, for one member or for every current one,
 * so a teammate who joins or a workspace that arrives by import does not start with all its
 * history unread. A position never moves back.
 */
export async function markHistoryRead(
  tx: Transaction,
  workspaceId: string,
  operatorId?: string,
): Promise<void> {
  await tx.execute(sql`
    insert into ${conversationRead} (workspace_id, conversation_id, operator_id, read_seq)
    select ${workspaceId}, newest.conversation_id, member.operator_id, newest.seq
    from (
      select m.conversation_id, max(m.seq) as seq from ${message} as m
      where m.workspace_id = ${workspaceId} group by m.conversation_id
    ) as newest
    join ${workspaceMember} as member
      on member.workspace_id = ${workspaceId} and member.removed_at is null
      ${operatorId === undefined ? sql`` : sql`and member.operator_id = ${operatorId}`}
    on conflict (workspace_id, conversation_id, operator_id) do update
      set read_seq = greatest(${conversationRead}.read_seq, excluded.read_seq)`);
}

/** Whose conversations a list holds: everyone's, one operator's, or no one's. */
export type AssigneeFilter =
  | { kind: "all" }
  | { kind: "operator"; operatorId: string }
  | { kind: "none" };

/**
 * What a list holds: whose conversations, with a label ID only those with that label, and with
 * `startedByTeam` only those an outbound message started and the visitor has not answered yet.
 */
export interface ListFilter {
  assignee: AssigneeFilter;
  queue?: "personal" | "waiting" | "snoozed" | undefined;
  labelId?: string | undefined;
  startedByTeam?: boolean | undefined;
}

/** Started by the team, and the visitor has written nothing in it. */
const startedByTeam = () =>
  sql`(${conversation.startedBy} = 'team' and not exists (
    select 1 from ${message} as m
    where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
      and m.author_visitor_id is not null))`;

/** Only when the filter names a label, so a list without one never reads the labels. */
function labelCondition(workspaceId: string, labelId: string | undefined) {
  if (labelId === undefined) return undefined;
  return inArray(
    conversation.id,
    sql`(select l.conversation_id from ${conversationLabel} as l
         where l.workspace_id = ${workspaceId} and l.label_id = ${labelId})`,
  );
}

function assigneeCondition(assignee: AssigneeFilter) {
  if (assignee.kind === "all") return undefined;
  if (assignee.kind === "none") return isNull(conversation.assigneeOperatorId);
  return eq(conversation.assigneeOperatorId, assignee.operatorId);
}

/** A follow-up from the visitor does not restart the wait. Read through message_conversation_idx. */
function firstUnanswered(row: SQLWrapper) {
  return sql<string>`(select date_trunc('milliseconds', v.created_at) from ${message} as v
    where ${chatMessageOf("v", row)} and v.author_visitor_id is not null
      and v.seq > coalesce((
        select r.seq from ${message} as r where ${chatMessageOf("r", row)}
        and r.author_visitor_id is null order by r.seq desc limit 1), -1)
    order by v.seq limit 1)`;
}

/** Queues use ascending time and ID. Indefinite snoozes sort after every scheduled return. */
export async function listConversations(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
  status: "open" | "closed",
  filter: ListFilter,
  before: { updatedAt: Date; id: string } | undefined,
  limit: number,
): Promise<{ conversations: ConversationSummary[]; hasMore: boolean }> {
  // One index probe per listed conversation, through message_conversation_idx backwards.
  const newest = tx
    .select({
      body: message.body,
      kind: chatKind(),
      metadata: message.metadata,
      authorVisitorId: message.authorVisitorId,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        isNull(message.deletedAt),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("newest");
  // The page first, through conversation_list_idx, so the joins below read its rows only. Joined
  // in one query, Postgres read the newest message of every conversation with the status, then
  // sorted them: 190 ms for 35,000 closed ones.
  const queue = filter.queue;
  const waiting = queue === "waiting" || queue === "personal";
  const orderTime = waiting
    ? firstUnanswered(conversation)
    : queue === "snoozed"
      ? sql`coalesce(date_trunc('milliseconds', ${conversation.snoozedUntil}), '9999-12-31 23:59:59+00'::timestamptz)`
      : sql`${conversation.updatedAt}`;
  const order = queue ? asc : desc;
  const page = tx
    .select({ id: conversation.id, sortAt: orderTime.as("sort_at") })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.status, status),
        assigneeCondition(filter.assignee),
        queue ? eq(conversation.status, "open") : undefined,
        queue === "personal" ? canAnswer(conversation, operatorId) : undefined,
        waiting ? waitsForReply(conversation) : queue === "snoozed" ? snoozedNow() : undefined,
        labelCondition(workspaceId, filter.labelId),
        filter.startedByTeam === true ? startedByTeam() : undefined,
        // A row comparison bounds the scan of conversation_list_idx, where an OR would not.
        before === undefined
          ? undefined
          : sql`(${orderTime}, ${conversation.id}) ${queue ? sql`>` : sql`<`} (${before.updatedAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      ),
    )
    .orderBy(order(orderTime), order(conversation.id))
    .limit(limit + 1)
    .as("page");
  const rows = await tx
    .select({
      ...conversationColumns,
      subject: conversationSubject,
      hasReadyDraft: hasReadyDraft(operatorId),
      unread: unreadBy(operatorId),
      sortAt: page.sortAt,
      waitStart: waiting
        ? page.sortAt
        : status === "open" && !queue
          ? sql`case when ${newest.authorVisitorId} is not null and not ${snoozedNow()} then ${firstUnanswered(conversation)} end`
          : sql`null`,
      lastBody: previewBody(newest.body, newest.metadata),
      lastKind: newest.kind,
      lastAuthorVisitorId: newest.authorVisitorId,
      lastCreatedAt: newest.createdAt,
    })
    .from(page)
    .innerJoin(
      conversation,
      and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, page.id)),
    )
    .innerJoin(visitor, joinVisitor())
    .leftJoinLateral(newest, sql`true`)
    // The page's own columns, so the rows keep its index order with no second sort.
    .orderBy(order(page.sortAt), order(page.id));
  return {
    conversations: rows
      .slice(0, limit)
      .map(
        ({
          lastBody,
          lastKind,
          lastAuthorVisitorId,
          lastCreatedAt,
          sortAt,
          waitStart,
          ...row
        }) => ({
          ...withSnooze(row),
          ...(queue && { queueAt: new Date(String(sortAt)).toISOString() }),
          ...(waitStart != null && { waitingSince: new Date(String(waitStart)).toISOString() }),
          lastMessage:
            lastCreatedAt === null || lastKind === null
              ? null
              : {
                  body: lastBody,
                  kind: lastKind,
                  fromVisitor: lastAuthorVisitorId !== null,
                  createdAt: lastCreatedAt,
                },
        }),
      ),
    hasMore: rows.length > limit,
  };
}

/** Open conversations for each assignee filter, across all pages: one scan of the workspace's. */
export interface OpenCounts {
  all: number;
  /** The operator's own. Always 0 for an API key, which has no assignments. */
  mine: number;
  unassigned: number;
}

export async function countOpenByAssignee(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
): Promise<OpenCounts> {
  const result = await tx.execute<{ every: number; mine: number; unassigned: number }>(sql`
    select count(*)::int as every,
           count(*) filter (where assignee_operator_id = ${operatorId}::uuid)::int as mine,
           count(*) filter (where assignee_operator_id is null)::int as unassigned
    from ${conversation}
    where workspace_id = ${workspaceId} and status = 'open'`);
  const row = result.rows[0];
  return { all: row?.every ?? 0, mine: row?.mine ?? 0, unassigned: row?.unassigned ?? 0 };
}

/** A chat message, as `alias`, of the conversation `c` in a statement written by hand. */
function chatMessageOf(alias: string, row: SQLWrapper = sql`c`): SQL {
  const m = sql.identifier(alias);
  return sql`${m}.workspace_id = ${row}.workspace_id and ${m}.conversation_id = ${row}.id
    and ${isChat(sql`${m}.kind`)} and ${m}.deleted_at is null`;
}

/**
 * Whether the conversation `c` waits for a reply: it is open, not snoozed, and its newest chat
 * message is from the visitor.
 */
const waitsForReply = (
  row: SQLWrapper,
) => sql`${row}.status = 'open' and not ${snoozedNow(row)} and (
  select m.author_visitor_id is not null from ${message} as m
  where ${chatMessageOf("m", row)} order by m.seq desc limit 1)`;

const canAnswer = (row: SQLWrapper, operatorId: string | null) =>
  operatorId === null
    ? sql`true`
    : sql`(${row}.assignee_operator_id is null or ${row}.assignee_operator_id = ${operatorId})`;

/**
 * How many open conversations wait for a reply. For an operator, only the ones assigned to them or
 * to no one, as a teammate's are not theirs to answer. An API key, with no assignments, counts them
 * all. It is not a per-operator read state.
 */
export async function countWaiting(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
): Promise<number> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and ${waitsForReply(sql`c`)} and ${canAnswer(sql`c`, operatorId)}`);
  return result.rows[0]?.count ?? 0;
}

/**
 * When each of these conversations that waits for a reply started to wait: the visitor's first
 * message since the team's latest one. The ones that do not wait are left out.
 */
export async function waitingSince(tx: Transaction, workspaceId: string, ids: string[]) {
  const waiting = new Map<string, { since: string; assigneeOperatorId: string | null }>();
  if (ids.length === 0) return waiting;
  const result = await tx.execute<{ id: string; since: string; assignee: string | null }>(sql`
    select c.id, c.assignee_operator_id as assignee, ${firstUnanswered(sql`c`)} as since
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and ${inArray(sql`c.id`, ids)} and ${waitsForReply(sql`c`)}`);
  for (const { id, since, assignee } of result.rows)
    waiting.set(id, { since: new Date(since).toISOString(), assigneeOperatorId: assignee });
  return waiting;
}

/**
 * How long until the workspace's next timed snooze ends, by the database's clock, or null with none.
 * A snooze ends with no event, so a client loads the list again then. Only an open conversation has
 * a snooze, which the conversation_snooze check holds, so conversation_snooze_end_idx serves this.
 */
export async function nextSnoozeEndMs(
  tx: Transaction,
  workspaceId: string,
): Promise<number | null> {
  const result = await tx.execute<{ ms: number | null }>(sql`
    select ceil(extract(epoch from min(snoozed_until) - now()) * 1000)::float8 as ms
    from ${conversation}
    where workspace_id = ${workspaceId} and snoozed_until > now()`);
  return result.rows[0]?.ms ?? null;
}

/** A reply's author: its operator's or API key's name, and an operator picture's time. */
export interface MessageAuthor {
  name: string;
  pictureUpdatedAt: Date | null;
  /** A deleted account, whose name is the placeholder for a former team member. */
  isDeleted: boolean;
}

/** These operators, by ID. A removed member keeps a name, so old replies keep it. */
async function operatorAuthors(
  tx: Transaction,
  ids: Iterable<string | null>,
): Promise<Map<string, MessageAuthor>> {
  const wanted = [...new Set([...ids].filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await tx
    .select({
      id: operator.id,
      name: operator.name,
      pictureUpdatedAt: operator.pictureUpdatedAt,
      deletedAt: operator.deletedAt,
    })
    .from(operator)
    .where(inArray(operator.id, wanted));
  return new Map(
    rows.map(({ id, deletedAt, ...author }) => [id, { ...author, isDeleted: deletedAt !== null }]),
  );
}

/** The names of these API keys, by ID. A revoked key keeps its row, so old replies keep its name. */
async function apiKeyNames(
  tx: Transaction,
  workspaceId: string,
  ids: Iterable<string | null>,
): Promise<Map<string, string>> {
  const wanted = [...new Set([...ids].filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await tx
    .select({ id: apiKey.id, name: apiKey.name })
    .from(apiKey)
    .where(and(eq(apiKey.workspaceId, workspaceId), inArray(apiKey.id, wanted)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Who wrote a message, and the member it shows as, when it came from an outbound message. */
export type MessageAuthorIds = Pick<StoredMessage, "authorOperatorId" | "authorApiKeyId"> & {
  outbound?: Pick<OutboundMark, "sender"> | null;
};

/** Each message's author, by the operator's or the key's ID. Both are random UUIDs. */
export async function messageAuthors(
  tx: Transaction,
  workspaceId: string,
  messages: MessageAuthorIds[],
): Promise<Map<string, MessageAuthor>> {
  const operators = await operatorAuthors(
    tx,
    messages.flatMap((one) => [one.authorOperatorId, memberSender(one.outbound ?? null)]),
  );
  const keys = await apiKeyNames(
    tx,
    workspaceId,
    messages.map((one) => one.authorApiKeyId),
  );
  const keyAuthors = [...keys].map(
    ([id, name]) => [id, { name, pictureUpdatedAt: null, isDeleted: false }] as const,
  );
  return new Map([...operators, ...keyAuthors]);
}

/** The member an outbound message shows as its sender, or null. */
export const memberSender = (outbound: Pick<OutboundMark, "sender"> | null) =>
  outbound !== null && typeof outbound.sender === "object" && outbound.sender !== null
    ? outbound.sender.operatorId
    : null;

/** Each message's author name, by the operator's or the key's ID. */
export async function authorNames(
  tx: Transaction,
  workspaceId: string,
  messages: MessageAuthorIds[],
): Promise<Map<string, string>> {
  const authors = await messageAuthors(tx, workspaceId, messages);
  return new Map([...authors].map(([id, author]) => [id, author.name]));
}

/** One message, or null when it does not exist. A deleted one is found, with `deleted` set. */
export async function findMessage(
  tx: Transaction,
  workspaceId: string,
  messageId: string,
): Promise<StoredMessage | null> {
  return (await findMessages(tx, workspaceId, [messageId])).get(messageId) ?? null;
}

/** The messages of these IDs that exist, by ID, in one query. */
export async function findMessages(
  tx: Transaction,
  workspaceId: string,
  messageIds: string[],
): Promise<Map<string, StoredMessage>> {
  if (messageIds.length === 0) return new Map();
  const rows = await tx
    .select(messageColumns)
    .from(message)
    .where(and(eq(message.workspaceId, workspaceId), inArray(message.id, messageIds)));
  return new Map(rows.map((row) => [row.id, stored(row)]));
}

export async function findConversation(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<ConversationRow | null> {
  return (await findConversations(tx, workspaceId, [conversationId])).get(conversationId) ?? null;
}

/** The conversations of these IDs that exist, by ID, in one query. */
export async function findConversations(
  tx: Transaction,
  workspaceId: string,
  conversationIds: string[],
): Promise<Map<string, ConversationRow>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await tx
    .select(conversationColumns)
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .where(
      and(eq(conversation.workspaceId, workspaceId), inArray(conversation.id, conversationIds)),
    );
  return new Map(rows.map((row) => [row.id, withSnooze(row)]));
}

/**
 * Closes or reopens a conversation. Its event tells other operators, and a status line with the
 * event's sequence tells the visitor, in the same transaction, so both see it in order. The line has
 * no message.created event, so it raises no reply alert and no message webhook. A close asks the
 * worker whether to email the visitor a transcript. False when it already had this status.
 */
export async function setConversationStatus(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  status: "open" | "closed",
  actor: StatusActor,
): Promise<boolean> {
  const seq = await nextSeq(tx, workspaceId);
  const changed = await tx
    .update(conversation)
    // A close ends a snooze, and a reopen starts with none.
    .set({ status, updatedAt: sql`now()`, snoozedAt: null, snoozedUntil: null })
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.id, conversationId),
        ne(conversation.status, status),
      ),
    )
    .returning({ id: conversation.id });
  if (changed.length === 0) return false;
  const [line] = await tx
    .insert(message)
    .values({
      workspaceId,
      conversationId,
      seq,
      kind: status === "closed" ? "closed" : "reopened",
      // One line per change, so the sequence makes it unique.
      clientId: `status-${seq}`,
      ...(actor.kind === "visitor"
        ? { authorVisitorId: actor.visitorId }
        : actor.kind === "operator"
          ? { authorOperatorId: actor.operatorId }
          : { authorApiKeyId: actor.apiKeyId }),
    })
    .returning({ id: message.id });
  if (line === undefined) throw new Error("The status line insert returned no row");
  await tx.insert(event).values({
    workspaceId,
    seq,
    kind: status === "closed" ? "conversation.closed" : "conversation.reopened",
    payload: { conversationId, messageId: line.id } satisfies StatusPayload,
    // A close may email the visitor a transcript, which the worker decides.
    needsAlert: status === "closed",
    needsWebhook: wantsWebhook(workspaceId),
  });
  return true;
}

/**
 * Snoozes an open conversation, or ends its snooze with null. An event tells other operators, and
 * the visitor hears nothing. False when no open conversation has this ID.
 */
export async function snoozeConversation(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  snooze: Snooze | null,
): Promise<boolean> {
  const seq = await nextSeq(tx, workspaceId);
  const changed = await tx
    .update(conversation)
    .set({
      snoozedAt: snooze === null ? null : sql`now()`,
      snoozedUntil: snooze?.until ?? null,
    })
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.id, conversationId),
        eq(conversation.status, "open"),
      ),
    )
    .returning({ id: conversation.id });
  if (changed.length === 0) return false;
  await tx.insert(event).values({
    workspaceId,
    seq,
    kind: "conversation.snoozed",
    payload: { conversationId },
  });
  return true;
}

/**
 * The payload of a close, a reopen or a transcript request: the conversation, and its status line,
 * or for a request the newest message that is not deleted.
 */
export interface StatusPayload {
  conversationId: string;
  messageId: string;
}

/** Sets or clears the assignee. An event tells other operators. Returns false with no such row. */
export async function assignConversation(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  operatorId: string | null,
): Promise<boolean> {
  const seq = await nextSeq(tx, workspaceId);
  const changed = await tx
    .update(conversation)
    .set({ assigneeOperatorId: operatorId })
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)))
    .returning({ id: conversation.id });
  if (changed.length === 0) return false;
  await tx.insert(event).values({
    workspaceId,
    seq,
    kind: "conversation.assigned",
    payload: { conversationId },
    needsWebhook: wantsWebhook(workspaceId),
  });
  return true;
}

type ConversationChange = Extract<EventKind, `conversation.${string}` | "draft.changed">;

/** Tells every open operator app that this conversation, or its drafts, changed. It holds no text. */
export const recordConversationChange = (
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  kind: ConversationChange,
): Promise<void> => recordConversationChanges(tx, workspaceId, [conversationId], kind);

/** The same change to several conversations, with an event each, in one insert. */
export async function recordConversationChanges(
  tx: Transaction,
  workspaceId: string,
  conversationIds: string[],
  kind: ConversationChange,
): Promise<void> {
  if (conversationIds.length === 0) return;
  const first = await takeSeqs(tx, workspaceId, conversationIds.length);
  await tx.insert(event).values(
    conversationIds.map((conversationId, index) => ({
      workspaceId,
      seq: first + BigInt(index),
      kind,
      payload: { conversationId },
    })),
  );
}

/** Tells every open operator app to read the team again. It holds no names. */
export async function recordTeamChange(tx: Transaction, workspaceId: string): Promise<void> {
  const seq = await nextSeq(tx, workspaceId);
  await tx.insert(event).values({ workspaceId, seq, kind: "team.changed" });
}

/** Tells every open operator app to read the workspace's billing state and `me` again. */
export async function recordBillingChange(tx: Transaction, workspaceId: string): Promise<void> {
  const seq = await nextSeq(tx, workspaceId);
  await tx.insert(event).values({ workspaceId, seq, kind: "billing.changed" });
}

/**
 * Runs a settings write in the workspace's context, such as a new name, logo, saved reply or label.
 * The work answers a refusal (`{ error }`) or null for a missing row when it changed nothing.
 * Otherwise this records `workspace.changed` in the same transaction and wakes the open operator
 * apps after the commit, so they read `me` and the settings again. A lost wake only delays that
 * until the next one.
 */
export async function changeWorkspace<T extends object | null>(
  db: Database,
  live: Live,
  workspaceId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const isChange = (outcome: T) => outcome !== null && !("error" in outcome);
  const outcome = await withWorkspace(db, workspaceId, async (tx) => {
    const done = await work(tx);
    if (isChange(done)) {
      const seq = await nextSeq(tx, workspaceId);
      await tx.insert(event).values({ workspaceId, seq, kind: "workspace.changed" });
    }
    return done;
  });
  if (isChange(outcome)) live.wake(workspaceId, OPERATORS);
  return outcome;
}

export interface FeedEvent {
  seq: bigint;
  kind: EventKind;
  // Null for a team or billing change.
  conversationId: string | null;
  /** On a new message: whether the visitor wrote it. */
  fromVisitor: boolean;
  /** The IDs the event names, which the key event stream reads back. */
  payload: unknown;
}

/**
 * The workspace's events after a cursor. They name what changed and hold no text, and a client
 * loads what it needs. With no cursor it starts at the present, because a client loads its lists
 * after the stream is ready.
 */
export async function listWorkspaceEvents(
  tx: Transaction,
  workspaceId: string,
  after: Cursor | undefined,
  limit: number,
): Promise<{ events: FeedEvent[]; cursor: Cursor; hasMore: boolean; resync: boolean }> {
  const [current] = await tx
    .select({ generation: workspace.feedGeneration, seq: workspace.eventSeq })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (current === undefined) throw new Error("The workspace row is missing");
  const present = { generation: current.generation, seq: current.seq };
  if (after === undefined) return { events: [], cursor: present, hasMore: false, resync: false };
  if (after.generation !== current.generation) {
    return { events: [], cursor: present, hasMore: false, resync: true };
  }
  // Pruning removed the events after this cursor, so the client must load again.
  if (after.seq < current.seq) {
    const [oldest] = await tx
      .select({ seq: event.seq })
      .from(event)
      .where(eq(event.workspaceId, workspaceId))
      .orderBy(asc(event.seq))
      .limit(1);
    if (oldest === undefined || oldest.seq > after.seq + 1n) {
      return { events: [], cursor: present, hasMore: false, resync: true };
    }
  }
  const rows = await tx
    .select({ seq: event.seq, kind: event.kind, payload: event.payload })
    .from(event)
    .where(and(eq(event.workspaceId, workspaceId), gt(event.seq, after.seq)))
    .orderBy(asc(event.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    events: page.map((row) => ({
      seq: row.seq,
      kind: row.kind,
      conversationId: (row.payload as { conversationId?: string }).conversationId ?? null,
      fromVisitor: (row.payload as { fromVisitor?: boolean }).fromVisitor === true,
      payload: row.payload,
    })),
    cursor: { generation: current.generation, seq: page.at(-1)?.seq ?? after.seq },
    hasMore: rows.length > limit,
    resync: false,
  };
}

/** `%` and `_` match anything in a LIKE pattern, so a search for them must escape them. */
export const containing = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * Conversations, open and closed, whose visitor's name, email or user ID, or one of whose messages,
 * holds the text, newest activity first. A match in a message becomes the preview, and
 * `matchCount` counts the messages and notes that hold it.
 */
export async function searchConversations(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
  text: string,
  limit: number,
): Promise<(ConversationSummary & { matchCount: number })[]> {
  const pattern = containing(text);
  // The matches first, so the previews below are read for one page of them only. The functions
  // read the trigram indexes, which a query under row-level security cannot use for ILIKE.
  const ofVisitors = sql`(select visitor_search_ids(${pattern}))`;
  const inMessages = sql`(select message_search_conversations(${pattern}))`;
  const matched = tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        or(inArray(conversation.visitorId, ofVisitors), inArray(conversation.id, inMessages)),
      ),
    )
    .orderBy(desc(conversation.updatedAt), desc(conversation.id))
    .limit(limit);
  // The newest matching message of each conversation. A note matches the search, but the preview
  // shows chat only.
  const hit = tx
    .select({ body: message.body })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        ilike(message.body, pattern),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("hit");
  const hits = tx
    .select({ count: sql<number>`count(*)::int`.as("count") })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isNull(message.deletedAt),
        ilike(message.body, pattern),
      ),
    )
    .as("hits");
  const newest = tx
    .select({
      body: message.body,
      kind: chatKind(),
      metadata: message.metadata,
      authorVisitorId: message.authorVisitorId,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        isNull(message.deletedAt),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("newest");
  const rows = await tx
    .select({
      ...conversationColumns,
      subject: conversationSubject,
      hasReadyDraft: hasReadyDraft(operatorId),
      unread: unreadBy(operatorId),
      hitBody: hit.body,
      matchCount: hits.count,
      lastBody: previewBody(newest.body, newest.metadata),
      lastKind: newest.kind,
      lastAuthorVisitorId: newest.authorVisitorId,
      lastCreatedAt: newest.createdAt,
    })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .leftJoinLateral(hit, sql`true`)
    .innerJoinLateral(hits, sql`true`)
    .leftJoinLateral(newest, sql`true`)
    .where(and(eq(conversation.workspaceId, workspaceId), inArray(conversation.id, matched)))
    .orderBy(desc(conversation.updatedAt), desc(conversation.id));
  // The matching message's text is the preview. Who wrote last and when still come from the
  // newest message, so a conversation shows as waiting only when the visitor wrote last.
  return rows.map(
    ({ hitBody, lastBody, lastKind, lastAuthorVisitorId, lastCreatedAt, ...row }) => ({
      ...withSnooze(row),
      lastMessage:
        lastCreatedAt === null || lastKind === null
          ? null
          : {
              body: hitBody ?? lastBody,
              kind: hitBody === null ? lastKind : "text",
              fromVisitor: lastAuthorVisitorId !== null,
              createdAt: lastCreatedAt,
            },
    }),
  );
}
