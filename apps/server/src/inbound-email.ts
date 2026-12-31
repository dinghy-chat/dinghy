import { randomBytes, timingSafeEqual } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { Context } from "hono";
import PostalMime, { type Address, type Attachment, type Email } from "postal-mime";
import { type Locale, MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import type { App } from "./app.ts";
import type { WhoCanTake } from "./automations.ts";
import { asUuid } from "./chat-link.ts";
import { appendVisitorReply, recheckCampaigns } from "./contact-checks.ts";
import {
  conversation,
  replyAddress,
  senderAddress,
  visitor,
  widgetSettings,
  workspace,
} from "./db/schema.ts";
import {
  type Database,
  type Transaction,
  withWorkspace,
  workspaceAccess,
  writable,
} from "./db/tenant.ts";
import { errorAnswer, failure, NOT_FOUND, okContent } from "./errors.ts";
import { decodeEntities } from "./html-entities.ts";
import { emailIdentity, sha256Hex } from "./identity.ts";
import { VisitorEmail, VisitorName } from "./inputs.ts";
import type { Limits } from "./limits.ts";
import { type Signals, wakeConversation } from "./live.ts";
import { closedFailure } from "./member.ts";
import { type MessageSource, type NewAttachment, WorkspaceClosedError } from "./messages.ts";
import { type RateLimit, TOO_MANY_REQUESTS } from "./rate-limit.ts";
import { SIGNATURE_TOLERANCE_MINUTES, SIGNATURE_TOLERANCE_SECONDS } from "./setup-code.ts";
import type { ShipmailInbound } from "./shipmail-inbound.ts";
import { HOUR_SECONDS } from "./time.ts";
import type { Uploads } from "./uploads.ts";
import { sentClientIds, spendVisitorUpload } from "./visitor-uploads.ts";
import { REPLY_MARKERS, visitorWords } from "./visitor-words.ts";
import { signatureDigest } from "./webhooks.ts";

/** The settings for replies by email. At least one of the two receivers is on. */
export interface InboundEmail {
  /** The domain of reply addresses, whose mail reaches this server. */
  domain: string;
  /** Signs each email the raw forwarder posts. Without it, that route is off. */
  secret?: string | undefined;
  /** Shipmail's webhook for the mailbox that gets the replies. Without it, that route is off. */
  shipmail?: ShipmailInbound | undefined;
  /** The address Dinghy sends from, whose own mail must never start a chat. */
  ownAddress?: string | undefined;
}

const PATH = "/v1/inbound-email";
export const REPLY_ADDRESS_DAYS = 90;
export const EMAIL_MAX_MB = 25;
export const EMAIL_MAX_BYTES = EMAIL_MAX_MB * 1024 * 1024;
const ATTACHMENTS_MAX = 5;
/** A signature logo is smaller; a pasted screenshot is larger. */
const INLINE_IMAGE_MIN_BYTES = 16 * 1024;
/** The text goes in as at most this many messages, so one email cannot fill a conversation. */
const TEXT_PARTS_MAX = 10;
/** Beyond this much text, accept only a reply whose complete quote marker we already saw. */
const TEXT_READ_MAX = 4 * TEXT_PARTS_MAX * MESSAGE_MAX;
/** How far back from a part's end a paragraph or line break may be to end the part there. */
const BREAK_SEARCH_CHARS = 1000;
export const MESSAGES_PER_ADDRESS_PER_HOUR = 20;
/** Emails that may start or continue chats in one workspace, whoever they come from. */
const INBOX_EMAILS_PER_HOUR = 300;
/** Gmail sends the code that confirms a forwarding address from here, and the team must see it. */
const FORWARDING_CONFIRMATION = "forwarding-noreply@google.com";
/** Emails this process holds at once, each up to EMAIL_MAX_BYTES, so many cannot fill its memory. */
const EMAILS_AT_ONCE = 4;
const SIGNATURE_HEADER = "dinghy-inbound-signature";

// The local part may hold 64 characters: "reply+", the workspace in hex, a dot, and 128 random bits
// in base 36, which a mail system that changes the case cannot change.
const ADDRESS_IN_HEADER = /reply\+[0-9a-f]{32}\.[0-9a-z]{25}@[a-z0-9.-]+/gi;
const ADDRESS = /^reply\+([0-9a-f]{32})\.([0-9a-z]{25})@(.+)$/;
const TOKEN_LENGTH = 25;
/**
 * Headers in which mail systems write the address an email was forwarded to. `To` still names the
 * team's own address then.
 */
const DELIVERY_HEADERS = new Set([
  "delivered-to",
  "x-forwarded-to",
  "x-original-to",
  "envelope-to",
  "received",
]);

// The subjects of out-of-office answers in common mail apps, in a few languages. Mail apps put a
// separator and the old subject after these words, or nothing. Any other word after them is a
// person's, such as "Absence de réponse à ma demande", and a lost email is worse than an extra one.
const OUT_OF_OFFICE =
  /^\s*(auto(matic)?[ -]?(reply|response)|out of (the )?office( auto-?reply)?|réponse automatique|absent|absence( du bureau)?|respuesta automática|fuera de la oficina|automatische antwort|abwesenheit(snotiz|smeldung|sbenachrichtigung|sassistent)?|resposta automática|fora do escritório|ausência( temporária)?)\s*([:–—-]|$)/i;

/** Makes the secret part of an address that takes email. */
export const newAddressToken = (): string =>
  BigInt(`0x${randomBytes(16).toString("hex")}`)
    .toString(36)
    .padStart(TOKEN_LENGTH, "0");

export const inboundAddress = (workspaceId: string, token: string, domain: string): string =>
  `reply+${workspaceId.replaceAll("-", "")}.${token}@${domain}`;

/** Makes the Reply-To address of an email to a visitor, in the caller's workspace transaction. */
export async function createReplyAddress(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  conversationId: string,
  domain: string,
): Promise<string> {
  const token = newAddressToken();
  await tx
    .insert(replyAddress)
    .values({ workspaceId, tokenHash: sha256Hex(token), visitorId, conversationId });
  return inboundAddress(workspaceId, token, domain);
}

/** Deletes addresses unused for 90 days across workspaces, for the worker. Returns how many went. */
export async function pruneReplyAddresses(db: Database, limit: number): Promise<number> {
  const result = await db.execute(sql`
    DELETE FROM reply_address WHERE (workspace_id, id) IN (
      SELECT workspace_id, id FROM reply_address
      WHERE last_used_at < now() - make_interval(days => ${REPLY_ADDRESS_DAYS}) LIMIT ${limit})`);
  return result.rowCount ?? 0;
}

const unquoted = (line: string) => line.replace(/^[>\s]+/, "").trimEnd();

// Outlook's header lines above a copy, in each language the widget speaks, and the rule of
// underscores or dashes above them. Any other "Name: value" line is the visitor's text.
const HEADER_LINE =
  /^(from|sent|date|to|cc|subject|de|envoyé|à|objet|para|asunto|von|gesendet|datum|an|betreff|enviad[oa]|enviad[oa] em|data|assunto)\s?: /iu;
const FROM_LINE = /^(from|de|von)\s?: /i;
const UNDERSCORE_RULE = /^_{5,}$/;
/** Whether the line is Outlook's rule. It has no pattern for the dashes, so a long line stays cheap. */
const isRuleLine = (line: string) =>
  UNDERSCORE_RULE.test(line) ||
  (line.length >= 6 && line.startsWith("---") && line.endsWith("---"));
// A line such as "On Monday, Acme wrote:", which may wrap onto a second line.
const WROTE_LINE = /\b(wrote|a écrit|escribió|escreveu)\s?:$/iu;
const WROTE_START = /^(on|le|el|em|no dia|a(?=\s+\d))\b/i;
// German puts the verb before the name, or the date last: "Am 13. Nov. 2026 schrieb Acme:", "Am
// 13.11.2026 hat Acme geschrieben:" and "Acme schrieb am 13.11.2026:". The date tells them from the
// visitor's own words.
const GERMAN_WROTE = /^am\s.*\d.*\s(schrieb\s.+|hat\s.+\sgeschrieben)\s?:$|\sschrieb am\s.*\d.*:$/i;
const GERMAN_START = /^am\s|\sschrieb am\s/i;
// What tells a wrapped "wrote:" line from the visitor's own line above a short one, such as "On
// invoice 482 I was charged twice": a year and then a time, and the sender's address at the end. Mail
// apps also break a line only once it is full. A line this misses stays in the chat, which is better
// than losing what they wrote.
const YEAR_AND_TIME = /\b20\d\d\b.*\b\d?\d:\d\d\b/;
const ADDRESS_END = /@\S+\s*(wrote|a écrit|escribió|escreveu|geschrieben)?\s?:$/iu;
// Mail apps wrap at 72 columns or more, and some break a little early, in front of the address.
const FULL_LINE_MIN = 60;
// French puts a space in front of the closing mark.
const SENTENCE_END = /[.!?]\s?["'”“’»)\]]*$/;
const isWrapped = (lines: string[]) =>
  YEAR_AND_TIME.test(lines[0] ?? "") &&
  ADDRESS_END.test(lines.join(" ")) &&
  lines.every((line, index) => {
    const next = lines[index + 1];
    if (next === undefined) return true;
    // The first word of the next line had no room on this one, which ends no sentence.
    return !SENTENCE_END.test(line) && `${line} ${next.split(" ", 1)[0]}`.length >= FULL_LINE_MIN;
  });
// How many lines a wrapped "wrote:" line may take, and how long it may be, so a long line stays cheap.
const WROTE_LINES_MAX = 3;
const WROTE_LENGTH_MAX = 500;

/**
 * Where the lines that name the quote start, just above it: a "wrote:" line, or Outlook's headers
 * from From: on, with the rule above them. Null when the lines above are the visitor's own. HTML
 * mail often has no blank line between the visitor's text and these lines, so only they go.
 */
function attributionStart(lines: string[], end: number): number | null {
  const isWrote = WROTE_LINE.test(lines[end - 1] ?? "");
  // A wrapped "wrote:" line has no blank line in it, so the visitor's text starts above one.
  for (let at = end - 1; at >= Math.max(0, end - WROTE_LINES_MAX); at -= 1) {
    const line = lines[at] ?? "";
    if (line === "") break;
    const wrote = lines.slice(at, end);
    const joined = wrote.join(" ");
    if (joined.length > WROTE_LENGTH_MAX) break;
    const isNamed = (isWrote && WROTE_START.test(line)) || GERMAN_WROTE.test(joined);
    if (at === end - 1) {
      if (isNamed) return at;
      continue;
    }
    // Above the last line, only the nearest one that starts like a "wrote:" line decides, so the
    // search never goes on into the visitor's own "On 3 May" line above it.
    if (!WROTE_START.test(line) && !GERMAN_START.test(line)) continue;
    if (isNamed && isWrapped(wrote)) return at;
    break;
  }
  if (isWrote) return end - 1;
  let from = end - 1;
  while (from >= 0 && HEADER_LINE.test(lines[from] ?? "") && !FROM_LINE.test(lines[from] ?? "")) {
    from -= 1;
  }
  if (from < 0 || !FROM_LINE.test(lines[from] ?? "")) return null;
  return isRuleLine(lines[from - 1] ?? "") ? from - 1 : from;
}

/**
 * What the visitor wrote: the text above the quote of Dinghy's email. The quote starts at the
 * marker, as a whole line once quote marks go, and the lines just above it go too when they name
 * the quote. Without the marker the whole text stays. Signatures stay too, because no
 * rule finds them without sometimes cutting what people wrote. Null means the read limit
 * stopped us before a complete marker or the end of the email.
 */
export function replyText(text: string, limit = Infinity): string | null {
  const original = text.slice(0, limit).replace(/\r\n?/g, "\n").split("\n");
  // A partial line can look like the marker even when the visitor's sentence continues.
  if (text.length > limit) original.pop();
  const lines = original.map(unquoted);
  const marker = lines.findIndex((line) => REPLY_MARKERS.includes(line));
  if (marker === -1) return text.length > limit ? null : text.trim();
  let cut = marker;
  while (cut > 0 && lines[cut - 1] === "") cut -= 1;
  return original
    .slice(0, attributionStart(lines, cut) ?? cut)
    .join("\n")
    .trim();
}

// Tags whose contents are no text, and the tags that end a line: a break and a block's end.
const HIDDEN_TAGS = new Set(["head", "style", "script", "title"]);
const LINE_TAGS = /^(br|\/(p|div|li|tr|table|blockquote|h[1-6]))$/;

/**
 * The text of an email with only HTML: tags go, blocks and breaks end lines, entities decode. It
 * walks the HTML once with indexOf, because anyone can send it, and a regular expression over a
 * tag that never closes can take quadratic time.
 */
export function htmlText(html: string): string {
  let text = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    text += html.slice(at, open === -1 ? html.length : open).replace(/\s+/g, " ");
    if (open === -1) break;
    if (!/[a-z!?/]/i.test(html[open + 1] ?? "")) {
      text += "<";
      at = open + 1;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close === -1) break;
    // Lowercasing the whole email can move tag offsets, for example after a Turkish İ.
    const tag = html.slice(open + 1, Math.min(close, open + 12));
    const name = /^\/?[a-z0-9]*/i.exec(tag)?.[0].toLowerCase() ?? "";
    if (LINE_TAGS.test(name)) text += "\n";
    at = close + 1;
    if (HIDDEN_TAGS.has(name)) {
      const end = new RegExp(`</${name}`, "ig");
      end.lastIndex = at;
      at = end.exec(html)?.index ?? html.length;
    }
  }
  return decodeEntities(text)
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** An answer from another mail system's robot, which must not answer it back. */
function isAutoReply(email: Email): boolean {
  const header = (key: string) =>
    email.headers
      .find((one) => one.key === key)
      ?.value.trim()
      .toLowerCase();
  const submitted = header("auto-submitted")?.split(";")[0]?.trim();
  if (submitted !== undefined && submitted !== "no") return true;
  const precedence = header("precedence");
  if (precedence === "bulk" || precedence === "list") return true;
  return OUT_OF_OFFICE.test(email.subject ?? "");
}

const addresses = (list: Address[] | undefined): string[] =>
  (list ?? []).flatMap((one) =>
    one.group === undefined ? one.address : one.group.map((member) => member.address),
  );

/** The workspace and token of a reply address at the domain, or null for any other address. */
export function parseReplyAddress(recipient: string, domain: string) {
  const match = ADDRESS.exec(recipient.toLowerCase());
  if (match?.[1] === undefined || match[2] === undefined || match[3] !== domain) return null;
  return { workspaceId: asUuid(match[1]), token: match[2] };
}

/** Keep recipient order and look up adjacent addresses in the same workspace together. */
function replyTargets(email: Email, domain: string) {
  const forwardedTo = email.headers
    .filter((one) => DELIVERY_HEADERS.has(one.key))
    .flatMap((one) => one.value.match(ADDRESS_IN_HEADER) ?? []);
  const recipients = [...addresses(email.to), ...addresses(email.cc), ...forwardedTo];
  const groups: { workspaceId: string; tokens: string[] }[] = [];
  for (const recipient of new Set(recipients)) {
    const target = parseReplyAddress(recipient, domain);
    if (target === null) continue;
    const last = groups.at(-1);
    if (last?.workspaceId === target.workspaceId) last.tokens.push(target.token);
    else groups.push({ workspaceId: target.workspaceId, tokens: [target.token] });
  }
  return groups;
}

interface Signed {
  time: number;
  digest: Buffer;
}

/** `Dinghy-Inbound-Signature` is `t=<time>,v1=<HMAC-SHA256 of "time.body">`, as webhooks sign. */
function parseSignature(header: string | undefined): Signed | null {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const time = Number(match[1]);
  return Math.abs(Date.now() / 1000 - time) > SIGNATURE_TOLERANCE_SECONDS
    ? null
    : { time, digest: Buffer.from(match[2], "hex") };
}

// The pattern fixes v1 at 32 bytes, so timingSafeEqual never throws on length.
const signatureMatches = (secret: string, signed: Signed, body: Uint8Array) =>
  timingSafeEqual(signatureDigest(secret, signed.time, body), signed.digest);

/** Only the first current address receives the message and renews its expiry. */
async function findAddress(tx: Transaction, workspaceId: string, tokens: string[]) {
  const hashes = tokens.map(sha256Hex);
  const rows = await tx
    .select({
      id: replyAddress.id,
      tokenHash: replyAddress.tokenHash,
      visitorId: replyAddress.visitorId,
      conversationId: replyAddress.conversationId,
      email: visitor.email,
      locale: visitor.locale,
      blocked: sql<boolean>`${visitor.blockedAt} is not null`,
      filesAllowed: sql<boolean>`coalesce(${widgetSettings.visitorFiles}, false)`,
    })
    .from(replyAddress)
    .innerJoin(
      visitor,
      and(
        eq(visitor.workspaceId, replyAddress.workspaceId),
        eq(visitor.id, replyAddress.visitorId),
      ),
    )
    // The conversation must still be the visitor's own.
    .innerJoin(
      conversation,
      and(
        eq(conversation.workspaceId, replyAddress.workspaceId),
        eq(conversation.id, replyAddress.conversationId),
        eq(conversation.visitorId, replyAddress.visitorId),
      ),
    )
    .leftJoin(widgetSettings, eq(widgetSettings.workspaceId, replyAddress.workspaceId))
    .where(
      and(
        eq(replyAddress.workspaceId, workspaceId),
        inArray(replyAddress.tokenHash, hashes),
        gt(replyAddress.lastUsedAt, sql`now() - make_interval(days => ${REPLY_ADDRESS_DAYS})`),
      ),
    );
  const byHash = new Map(rows.map((row) => [row.tokenHash, row]));
  const ordered = hashes.map((hash) => byHash.get(hash));
  const first = ordered.findIndex((row) => row !== undefined);
  const earlier = first === -1 ? tokens : tokens.slice(0, first);
  if (earlier.length > 0 && (await includesInbox(tx, workspaceId, earlier)))
    return "inbox" as const;
  const found = ordered[first];
  if (found === undefined) return null;
  await tx
    .update(replyAddress)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(replyAddress.workspaceId, workspaceId), eq(replyAddress.id, found.id)));
  return found;
}

/** Whose messages the email becomes. With no conversation, they go to the open one or a new one. */
interface Writer {
  visitorId: string;
  conversationId: string | undefined;
  email: string | null;
  locale: Locale | null;
  blocked: boolean;
  filesAllowed: boolean;
}

/** Whether any recipient is the address that starts this workspace's chats. */
async function includesInbox(tx: Transaction, workspaceId: string, tokens: string[]) {
  const [row] = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(and(eq(workspace.id, workspaceId), inArray(workspace.emailInboxToken, tokens)));
  return row !== undefined;
}

/**
 * The person who writes from this address, new or known. They are a contact of their own, never a
 * visitor with the same email, because anyone can write any address in From.
 */
async function emailWriter(tx: Transaction, workspaceId: string, from: Sender): Promise<Writer> {
  const [settings] = await tx
    .select({ filesAllowed: widgetSettings.visitorFiles })
    .from(widgetSettings)
    .where(eq(widgetSettings.workspaceId, workspaceId));
  const [row] = await tx
    .insert(visitor)
    .values({
      workspaceId,
      tokenHash: emailIdentity(workspaceId, from.address),
      email: from.address,
      name: VisitorName.safeParse(from.name).data ?? null,
    })
    .onConflictDoUpdate({
      target: visitor.tokenHash,
      // Nothing changes, but the insert then answers with the row that was there.
      set: { tokenHash: sql`excluded.token_hash` },
    })
    .returning({
      visitorId: visitor.id,
      email: visitor.email,
      locale: visitor.locale,
      blocked: sql<boolean>`${visitor.blockedAt} is not null`,
      isNew: sql<boolean>`xmax = 0`,
    });
  if (row === undefined) throw new Error("The visitor insert returned no row");
  const { isNew, ...writer } = row;
  if (isNew) await recheckCampaigns(tx, workspaceId, writer.visitorId, "all");
  return { ...writer, conversationId: undefined, filesAllowed: settings?.filesAllowed ?? false };
}

interface Sender {
  address: string;
  name: string;
}

export const OK = { ok: true as const };
export const BAD_SIGNATURE = failure("bad_signature", "The signature is missing, stale or wrong.");
const LENGTH_REQUIRED = failure("length_required", "Send the email with a Content-Length.");
const TEXT_MAX = (TEXT_PARTS_MAX * MESSAGE_MAX).toLocaleString("en-US");
const TOO_LARGE = failure(
  "too_large",
  `An email can be up to ${EMAIL_MAX_MB} MB, with up to ${TEXT_MAX} characters of text.`,
);
const BUSY = failure("busy", "Too many emails at once. Try again.");
const BLOCKED = failure("blocked", "This visitor cannot send messages.");

const inboundEmailRoute = createRoute({
  method: "post",
  path: PATH,
  summary: "Receive a visitor's reply by email, as raw MIME",
  description: `For the mail forwarder, and only on a server with \`INBOUND_EMAIL_DOMAIN\` and \`INBOUND_EMAIL_SECRET\` set. The body is the email as it arrived, up to ${EMAIL_MAX_MB} MB, with a \`Content-Length\`. \`Dinghy-Inbound-Signature\` is \`t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" under INBOUND_EMAIL_SECRET>\`, and the time must be within ${SIGNATURE_TOLERANCE_MINUTES} minutes. The email goes to the conversation of its \`reply+…\` recipient as the visitor's messages, with \`via: "email"\`. Sending it again adds nothing. Answers from robots, such as out-of-office replies, are dropped with a 200.`,
  request: {
    body: { content: { "message/rfc822": { schema: z.string() } }, required: true },
  },
  responses: {
    200: {
      description: "Taken, or dropped as an automatic answer or an email with no sender",
      content: okContent,
    },
    401: errorAnswer(
      `bad_signature: the signature is missing, more than ${SIGNATURE_TOLERANCE_MINUTES} minutes old, or wrong`,
    ),
    402: errorAnswer(
      "payment_required: the workspace waits for payment. read_only: the subscription ended",
    ),
    403: errorAnswer(
      "blocked: the team blocked this visitor. suspended: the server's admin suspended the workspace",
    ),
    404: errorAnswer("not_found: no current reply address among the recipients"),
    411: errorAnswer("length_required: the request has no Content-Length"),
    413: errorAnswer(
      `too_large: the email is over ${EMAIL_MAX_MB} MB, or its text is over ${TEXT_MAX} characters (${TEXT_PARTS_MAX} messages)`,
    ),
    429: errorAnswer(
      `too_many_requests: over ${MESSAGES_PER_ADDRESS_PER_HOUR} emails to this address in an hour`,
    ),
    503: errorAnswer(
      `busy: ${EMAILS_AT_ONCE} emails are being received, or the image queue is full`,
    ),
  },
});

interface IntakeOptions {
  /** An address on this server that accepts new conversations directly. */
  inbox?: { workspaceId: string; address: string } | undefined;
  db: Database;
  /** The domain of reply addresses, lower case. */
  domain: string;
  ownAddress: string | undefined;
  uploads: Uploads | undefined;
  limits: Limits;
  live: Signals;
  rateLimit: RateLimit;
  whoCanTake: WhoCanTake;
}

type Failure = ReturnType<typeof failure>;

/**
 * What became of an email. 200 took it, had taken it, or dropped it as an automatic answer. A
 * closed workspace, unpaid or suspended, refuses it until it opens again. 429 and 503 ask the
 * sender to retry later. The rest refuse it for good.
 */
export type Received =
  | { status: 200 }
  | { status: 402 | 403; body: Failure; isWorkspaceClosed: true }
  | { status: 403 | 404 | 413; body: Failure }
  | { status: 429 | 503; body: Failure; retryAfterSeconds: number };

const BUSY_RETRY_SECONDS = 1;
const BUSY_NOW = { status: 503, body: BUSY, retryAfterSeconds: BUSY_RETRY_SECONDS } as const;

/**
 * The emails this process holds. Every intake shares it, so the process holds at most
 * EMAILS_AT_ONCE, whether they came by a web route or the worker's Shipmail sweep, which in the
 * 'all' role run in one process.
 */
let held = 0;

/** Takes in emails for every route that receives them, and for the Shipmail sweep. */
export function createEmailIntake(options: IntakeOptions) {
  return {
    /** Runs `work` while it holds one email, or answers busy without running it. */
    async hold<T>(work: () => Promise<T>): Promise<T | typeof BUSY_NOW> {
      if (held >= EMAILS_AT_ONCE) return BUSY_NOW;
      held += 1;
      try {
        return await work();
      } finally {
        held -= 1;
      }
    },
    /** Takes an email whose sender was checked, as the visitor's messages. */
    receive: (body: Buffer) => receive(options, body),
  };
}

export type EmailIntake = ReturnType<typeof createEmailIntake>;

/** The answer to a sender that posted an email, for the outcomes its route can give. */
export function receivedAnswer<Status extends Exclude<Received["status"], 200>>(
  c: Context,
  received: { status: 200 } | { status: Status; body: Failure; retryAfterSeconds?: number },
) {
  if (!("body" in received)) return c.json(OK, 200);
  const { body, status, retryAfterSeconds } = received;
  if (retryAfterSeconds !== undefined) c.header("retry-after", String(retryAfterSeconds));
  return c.json(body, status);
}

/**
 * The route the mail forwarder posts each reply to. It checks the length, the signature's age and
 * the emails it holds before it reads a byte of the body, so no request makes it hold more.
 */
export function registerInboundEmail(app: App, intake: EmailIntake, secret: string): void {
  app.openapi(inboundEmailRoute, async (c) => {
    const length = c.req.header("content-length");
    if (length === undefined || !/^\d{1,12}$/.test(length)) return c.json(LENGTH_REQUIRED, 411);
    if (Number(length) > EMAIL_MAX_BYTES) return c.json(TOO_LARGE, 413);
    const signed = parseSignature(c.req.header(SIGNATURE_HEADER));
    if (signed === null) return c.json(BAD_SIGNATURE, 401);
    const received = await intake.hold(async () => {
      const body = Buffer.from(await c.req.arrayBuffer());
      return signatureMatches(secret, signed, body) ? intake.receive(body) : null;
    });
    return received === null ? c.json(BAD_SIGNATURE, 401) : receivedAnswer(c, received);
  });
}

const refused = (retryAfterSeconds: number): Received => ({
  status: 429,
  body: TOO_MANY_REQUESTS,
  retryAfterSeconds,
});

async function receive(options: IntakeOptions, body: Buffer): Promise<Received> {
  const { db, domain } = options;
  const email = await PostalMime.parse(body);
  const address = email.from?.address?.toLowerCase();
  const isConfirmation = address === FORWARDING_CONFIRMATION;
  // An email with no sender is malformed or junk, and a message must not pass as the visitor's.
  if (!address || (isAutoReply(email) && !isConfirmation)) return { status: 200 };
  const from = { address, name: email.from?.name ?? "" };
  const targets = replyTargets(email, domain);
  for (const { workspaceId, tokens } of targets) {
    const reply = await withWorkspace(db, workspaceId, (tx) =>
      findAddress(tx, workspaceId, tokens),
    );
    if (reply === null) continue;
    if (reply !== "inbox") return receiveReply(options, workspaceId, reply, email, body);
    return receiveNew(options, workspaceId, from, email, body);
  }
  // Never send a reply for another workspace to support, even if its token expired.
  const { inbox } = options;
  if (
    inbox &&
    targets.length === 0 &&
    [...addresses(email.to), ...addresses(email.cc)].some(
      (recipient) => recipient.toLowerCase() === inbox.address,
    )
  ) {
    return receiveNew(options, inbox.workspaceId, from, email, body);
  }
  return { status: 404, body: NOT_FOUND };
}

/** An answer to one of Dinghy's emails, for the conversation the email was about. */
async function receiveReply(
  options: IntakeOptions,
  workspaceId: string,
  reply: Writer & { id: string },
  email: Email,
  body: Buffer,
): Promise<Received> {
  if (reply.blocked) return { status: 403, body: BLOCKED };
  const wait = await options.rateLimit.hit(
    "inbound-email",
    reply.id,
    MESSAGES_PER_ADDRESS_PER_HOUR,
    HOUR_SECONDS,
  );
  if (wait !== null) return refused(wait);
  return add(options, workspaceId, reply, email, body);
}

/** An email to the workspace's own address, from anyone. */
async function receiveNew(
  options: IntakeOptions,
  workspaceId: string,
  from: Sender,
  email: Email,
  body: Buffer,
): Promise<Received> {
  // An alert to the team's own mailbox must not start a chat with itself.
  if (from.address === options.ownAddress || !VisitorEmail.safeParse(from.address).success)
    return { status: 200 };
  // Nor an email to a visitor that came back through the team's forwarding.
  const isOwnSender = await withWorkspace(options.db, workspaceId, (tx) =>
    tx.$count(
      senderAddress,
      and(eq(senderAddress.workspaceId, workspaceId), eq(senderAddress.address, from.address)),
    ),
  );
  if (isOwnSender > 0) return { status: 200 };
  const { rateLimit } = options;
  const wait =
    (await rateLimit.hit(
      "email-inbox-sender",
      emailIdentity(workspaceId, from.address),
      MESSAGES_PER_ADDRESS_PER_HOUR,
      HOUR_SECONDS,
    )) ?? (await rateLimit.hit("email-inbox", workspaceId, INBOX_EMAILS_PER_HOUR, HOUR_SECONDS));
  if (wait !== null) return refused(wait);
  // An email that answers another one has its subject in the chat already, or in its quote.
  const subject = email.inReplyTo === undefined ? (email.subject?.trim() ?? "") : "";
  return add(options, workspaceId, from, email, body, subject);
}

async function add(
  options: IntakeOptions,
  workspaceId: string,
  from: Writer | Sender,
  email: Email,
  body: Buffer,
  subject = "",
): Promise<Received> {
  const written = replyText(email.text ?? htmlText(email.html ?? ""), TEXT_READ_MAX);
  const parts =
    written === null
      ? null
      : textParts([subject, written].filter(Boolean).join("\n\n").replaceAll("\0", ""));
  try {
    const writer =
      "visitorId" in from
        ? from
        : await withWorkspace(options.db, workspaceId, async (tx) => {
            // A closed workspace still refuses delivery first. Rejected mail must not create a contact.
            const access = await workspaceAccess(tx, workspaceId);
            if (!writable(access)) throw new WorkspaceClosedError(access);
            return parts === null ? null : emailWriter(tx, workspaceId, from);
          });
    if (parts === null || writer === null) return { status: 413, body: TOO_LARGE };
    if (writer.blocked) return { status: 403, body: BLOCKED };
    const added = await addMessages(options, workspaceId, writer, email, body, parts);
    if (added === "busy") return BUSY_NOW;
    if (added.created) wakeConversation(options.live, workspaceId, writer.visitorId);
    return { status: 200 };
  } catch (error) {
    if (!(error instanceof WorkspaceClosedError)) throw error;
    // A deleted workspace never opens again, so its address is as gone as an unknown one.
    if (error.access === "deleted") return { status: 404, body: NOT_FOUND };
    return { ...closedFailure(error.access), isWorkspaceClosed: true };
  }
}

/**
 * The end of the part that starts at `start`: a paragraph break near the limit, else a line break,
 * else the limit. Lengths count UTF-16 units, so a part is within MESSAGE_MAX characters too.
 */
function partEnd(text: string, start: number, preferBreaks: boolean): number {
  const limit = start + MESSAGE_MAX;
  if (limit >= text.length) return text.length;
  if (preferBreaks) {
    const earliest = limit - BREAK_SEARCH_CHARS;
    const paragraph = text.lastIndexOf("\n\n", limit - 2);
    if (paragraph > earliest) return paragraph;
    const line = text.lastIndexOf("\n", limit - 1);
    if (line > earliest) return line;
  }
  // A cut between the halves of a surrogate pair would break the character on both sides.
  return /[\uD800-\uDBFF]/.test(text[limit - 1] ?? "") ? limit - 1 : limit;
}

/** The text as consecutive messages, or null when it needs more than TEXT_PARTS_MAX of them. */
export function textParts(text: string): string[] | null {
  // A preferred break can waste enough room to require an eleventh message.
  return splitText(text, true) ?? splitText(text, false);
}

function splitText(text: string, preferBreaks: boolean): string[] | null {
  const parts: string[] = [];
  for (let at = 0; at < text.length; ) {
    if (parts.length === TEXT_PARTS_MAX) return null;
    const end = partEnd(text, at, preferBreaks);
    const part = text.slice(at, end).trim();
    if (part !== "") parts.push(part);
    at = end;
  }
  return parts;
}

/** The note goes on the last part when it fits, else after it, so it is never cut. */
const withNote = (parts: string[], note: string) => {
  const last = parts.at(-1);
  if (note === "") return parts;
  if (last === undefined) return [note];
  const joined = `${last}\n\n${note}`;
  return joined.length <= MESSAGE_MAX ? [...parts.slice(0, -1), joined] : [...parts, note];
};

/**
 * Adds the email's attachments, then its text, as the visitor's messages. The text
 * comes last, so it can say which attachments were left out.
 */
async function addMessages(
  { db, uploads, limits, rateLimit, whoCanTake }: IntakeOptions,
  workspaceId: string,
  address: Writer,
  email: Email,
  body: Buffer,
  parts: string[],
): Promise<{ created: boolean } | "busy"> {
  const sender = email.from?.address?.toLowerCase() ?? "";
  const source: MessageSource = {
    via: "email",
    fromAddress: sender === address.email?.toLowerCase() ? null : sender,
  };
  const { visitorId, conversationId } = address;
  const online = await whoCanTake(workspaceId);
  const append = (clientId: string, input: { body: string } | { attachment: NewAttachment }) =>
    withWorkspace(db, workspaceId, (tx) =>
      appendVisitorReply(
        tx,
        workspaceId,
        { kind: "visitor", visitorId, conversationId },
        { clientId, ...input, source },
        online,
        undefined,
        limits,
      ),
    );
  const clientId = `email:${sha256Hex(email.messageId ?? body)}`;
  const from = { workspaceId, visitorId, clientAddress: null };
  const fileClientId = (index: number) => `${clientId}:${index + 1}`;
  // An email that arrives again must not spend its attachments' bytes again.
  const sent =
    email.attachments.length === 0
      ? new Set<string>()
      : await withWorkspace(db, workspaceId, (tx) =>
          sentClientIds(
            tx,
            workspaceId,
            visitorId,
            Array.from({ length: ATTACHMENTS_MAX }, (_, index) => fileClientId(index)),
          ),
        );
  const files = await addAttachments(
    uploads,
    workspaceId,
    address,
    email,
    async (index, attachment) =>
      sent.has(fileClientId(index)) ||
      (await spendVisitorUpload(rateLimit, from, attachment.byteSize)) === null
        ? append(fileClientId(index), { attachment })
        : { created: false, isOverBudget: true },
  );
  if (files === "busy") return files;
  const words = visitorWords(address.locale);
  const note = files.leftOut > 0 ? words.attachmentsLeftOut(files.leftOut, ATTACHMENTS_MAX) : "";
  let created = files.created;
  for (const [index, part] of withNote(parts, note).entries()) {
    const added = await append(`${clientId}:text${index + 1}`, { body: part });
    created ||= added.created;
  }
  return { created };
}

/**
 * Whether an attachment is a small image inside the HTML, such as a signature logo, which
 * would otherwise come with every answer. A larger one, such as a pasted screenshot, stays.
 */
const isSmallInlineImage = ({ related, mimeType, content }: Attachment) =>
  related === true &&
  mimeType.startsWith("image/") &&
  (typeof content === "string" ? content.length : content.byteLength) < INLINE_IMAGE_MIN_BYTES;

/**
 * Adds the first 5 attachments through the uploads' checks and image queue, and counts the ones
 * left out. Small inline images are skipped without a count. The body limit bounds their decoded
 * size too, since decoding never makes one larger. A busy image queue stops here, so the
 * sender's retry brings the rest.
 */
async function addAttachments(
  uploads: Uploads | undefined,
  workspaceId: string,
  address: Writer,
  email: Email,
  append: (
    index: number,
    attachment: NewAttachment,
  ) => Promise<{ created: boolean; isOverBudget?: boolean }>,
): Promise<{ created: boolean; leftOut: number } | "busy"> {
  let created = false;
  let leftOut = 0;
  const attachments = email.attachments.filter((one) => !isSmallInlineImage(one));
  for (const [index, { content, filename }] of attachments.entries()) {
    if (uploads === undefined || index >= ATTACHMENTS_MAX) {
      leftOut += 1;
      continue;
    }
    const bytes = typeof content === "string" ? Buffer.from(content) : new Uint8Array(content);
    const kept = await uploads.receiveBytes(
      bytes,
      workspaceId,
      (upload) => append(index, upload),
      address.filesAllowed ? (filename ?? "") : null,
    );
    if ("result" in kept && kept.result.isOverBudget !== true) created ||= kept.result.created;
    else if ("refused" in kept && kept.refused === "busy") return "busy";
    else leftOut += 1;
  }
  return { created, leftOut };
}
