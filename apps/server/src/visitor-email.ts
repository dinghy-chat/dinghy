// What a reply email and a transcript share: the limit on emails to a visitor, the stop link, the
// authors' names, the quote above a reply, and the layout with the sentences at the end.

import { createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { escapeHtml } from "../../../packages/widget/src/markdown.ts";
import { quoteStandIn } from "../../../packages/widget/src/quote.ts";
import { firstName } from "../../../packages/widget/src/shared.ts";
import type { ClaimedDelivery } from "./alert-queue.ts";
import { alertDelivery, emailStop, visitor } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { EMAIL_IDENTITY, emailAddressHash } from "./identity.ts";
import { EMAIL_COLORS, letterHtml, oneLine } from "./letter.ts";
import type { MessageAuthor, Quote } from "./messages.ts";
import { DAY_MS } from "./time.ts";
import type { VisitorWords } from "./visitor-words.ts";

/** Whether the visitor only wrote by email. They have no widget, so email is their one way back. */
export const isEmailOnly = () => sql<boolean>`starts_with(${visitor.tokenHash}, ${EMAIL_IDENTITY})`;

/** Someone who has only email got every reply up to this position, or needs none of them. */
export async function repliesEmailed(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  upTo: bigint,
): Promise<void> {
  await tx
    .update(visitor)
    .set({ emailedSeq: sql`greatest(${visitor.emailedSeq}, ${upTo.toString()}::bigint)` })
    .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId), isEmailOnly()));
}

// The emails a visitor gets in a day, reply emails and transcripts together, because anyone can
// type someone else's address into the widget.
export const VISITOR_EMAILS_PER_DAY = 5;
const VISITOR_EMAILS: ClaimedDelivery["channel"][] = ["email", "transcript"];

/** The emails sent to this visitor in the last day, newest first. */
export async function sentToday(tx: Transaction, workspaceId: string, visitorId: string) {
  const rows = await tx
    .select({ channel: alertDelivery.channel, finishedAt: alertDelivery.finishedAt })
    .from(alertDelivery)
    .where(
      and(
        eq(alertDelivery.workspaceId, workspaceId),
        eq(alertDelivery.visitorId, visitorId),
        inArray(alertDelivery.channel, VISITOR_EMAILS),
        eq(alertDelivery.outcome, "sent"),
        gt(alertDelivery.finishedAt, new Date(Date.now() - DAY_MS)),
      ),
    )
    .orderBy(desc(alertDelivery.finishedAt));
  return rows.map((one) => ({ channel: one.channel, finishedAt: one.finishedAt ?? new Date(0) }));
}

// One address in a day, whichever visitors gave it, because a new browser is a new visitor.
export const ADDRESS_EMAILS_PER_DAY = 10;
// One workspace in a day, campaigns included, so that many typed addresses cannot use up the mail
// server's good name. The rest wait, so a campaign to more contacts goes out over several days.
export const WORKSPACE_EMAILS_PER_DAY = 5000;

/**
 * Whether the address or the workspace had its emails of the day, and when it has room again. Null
 * when an email to the address may go now.
 */
export async function emailRoom(
  tx: Transaction,
  workspaceId: string,
  recipientHash: string,
  perDay = WORKSPACE_EMAILS_PER_DAY,
): Promise<{ isAddressFull: boolean; until: Date } | null> {
  const sent = and(
    eq(alertDelivery.workspaceId, workspaceId),
    isNotNull(alertDelivery.recipientHash),
    eq(alertDelivery.outcome, "sent"),
    gt(alertDelivery.finishedAt, new Date(Date.now() - DAY_MS)),
  );
  /** With this many emails in the last day, there is room once the oldest of them is a day old. */
  const roomAfter = async (which: SQL | undefined, most: number) => {
    const [oldest] = await tx
      .select({ finishedAt: alertDelivery.finishedAt })
      .from(alertDelivery)
      .where(which)
      .orderBy(desc(alertDelivery.finishedAt))
      .offset(most - 1)
      .limit(1);
    return oldest?.finishedAt == null ? null : new Date(oldest.finishedAt.getTime() + DAY_MS);
  };
  const toAddress = and(sent, eq(alertDelivery.recipientHash, recipientHash));
  const address = await roomAfter(toAddress, ADDRESS_EMAILS_PER_DAY);
  if (address !== null) return { isAddressFull: true, until: address };
  const all = await roomAfter(sent, perDay);
  return all && { isAddressFull: false, until: all };
}

/** The address followed a stop link in this workspace's emails. */
export async function emailStopped(
  tx: Transaction,
  workspaceId: string,
  email: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ hash: emailStop.addressHash })
    .from(emailStop)
    .where(
      and(
        eq(emailStop.workspaceId, workspaceId),
        eq(emailStop.addressHash, emailAddressHash(email)),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Signs the stop link, so nobody can stop the emails of an address they did not receive at. */
const stopSignature = (secret: string, workspaceId: string, addressHash: string) =>
  createHmac("sha256", secret)
    .update(`email-stop/${workspaceId}/${addressHash}`)
    .digest("base64url");

export function emailStopUrl(
  publicUrl: string,
  secret: string,
  workspaceId: string,
  email: string,
): string {
  const hash = emailAddressHash(email);
  const signature = stopSignature(secret, workspaceId, hash);
  return new URL(`/v1/email-stop/${workspaceId}/${hash}?signature=${signature}`, publicUrl).href;
}

export function verifyEmailStop(
  secret: string,
  workspaceId: string,
  addressHash: string,
  signature: string,
): boolean {
  const expected = Buffer.from(stopSignature(secret, workspaceId, addressHash));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Who wrote a message, for an email to the visitor: the visitor, a member's first name, the
 * workspace for an API key, or the team when the author is gone.
 */
export function visitorAuthorName(
  line: {
    authorVisitorId: string | null;
    authorOperatorId: string | null;
    authorApiKeyId: string | null;
  },
  authors: Map<string, MessageAuthor>,
  placeName: string,
  words: VisitorWords,
): string {
  if (line.authorVisitorId !== null) return words.you;
  // A bot's key has a name for the team, such as "Support bot". A visitor reads the workspace.
  if (line.authorApiKeyId !== null) return placeName;
  const author = authors.get(line.authorOperatorId ?? "");
  if (author === undefined) return words.team(placeName);
  return author.isDeleted ? author.name : firstName(author.name);
}

/** The links of an email to a visitor, and whether a reply to it reaches the conversation. */
export interface VisitorLinks {
  chatUrl: string;
  stopUrl: string;
  canReply: boolean;
}

/**
 * The text of an email to a visitor: the reply marker when it takes replies, a greeting with no
 * name, the paragraphs, why they got it with the stop link, and the workspace's sign-off.
 */
export function visitorLetterText(
  placeName: string,
  paragraphs: string[],
  { stopUrl, canReply }: VisitorLinks,
  words: VisitorWords,
): string {
  return [
    ...(canReply ? [words.replyAbove] : []),
    words.hi,
    ...paragraphs,
    words.linkWarning,
    `${words.gotThisBecause(placeName)} ${words.stopHere(stopUrl)}`,
    words.signOff(oneLine(placeName) || "Dinghy"),
  ].join("\n\n");
}

/** The layout of an email to a visitor: the workspace's header, a button to the chat, the stop link. */
export function visitorLetterHtml(
  placeName: string,
  html: string,
  links: VisitorLinks & { logoUrl: string | null; chatLabel: string },
  words: VisitorWords,
): string {
  const stop = `<a href="${escapeHtml(links.stopUrl)}" style="color:${EMAIL_COLORS.muted};text-decoration:underline">${escapeHtml(words.stopThem)}</a>`;
  return letterHtml({
    ...(links.canReply && { above: escapeHtml(words.replyAbove) }),
    team: placeName,
    logoUrl: links.logoUrl,
    html,
    action: { label: links.chatLabel, url: links.chatUrl },
    footer: [
      escapeHtml(words.linkWarning),
      `${escapeHtml(words.gotThisBecause(placeName))} ${stop}`,
    ],
  });
}

/** A quoted message's lines above a reply: who wrote it, and its text. */
function quoteParts(quote: Quote, words: VisitorWords): [string, string] {
  const standIn = quoteStandIn(quote);
  return [quote.authorName ?? words.you, standIn === null ? quote.text : words[standIn]];
}

/** A reply in an email's plain text: its quote as `> ` lines, then the text. */
export function quotedText(quote: Quote | null, body: string, words: VisitorWords): string {
  if (quote === null) return body;
  const [who, text] = quoteParts(quote, words);
  return `> ${words.lead(who)}\n${text.replace(/^/gm, "> ")}\n\n${body}`;
}

/** A reply in an email's HTML: its quote as a short block with the author's name. */
export function quotedHtml(quote: Quote | null, html: string, words: VisitorWords): string {
  if (quote === null) return html;
  const [who, text] = quoteParts(quote, words);
  return (
    `<div style="margin:0 0 8px;padding:8px 12px;background:${EMAIL_COLORS.quote};border-radius:8px;color:${EMAIL_COLORS.muted};font-size:13px">` +
    `<strong>${escapeHtml(who)}</strong><br>${escapeHtml(text).replace(/\n/g, "<br>")}</div>${html}`
  );
}

// Gmail clips an email at 102 KB and hides the footer with the stop link. This is for the messages'
// HTML, which Gmail counts, and leaves room for the header, the intro and the footer.
const MESSAGES_HTML_BYTES = 80_000;

/**
 * The newest messages whose HTML fits in an email, oldest first. The newest one is kept even when it
 * alone is over the limit.
 */
export function newestThatFit<T>(newestFirst: T[], htmlOf: (line: T) => string): T[] {
  const kept: T[] = [];
  let bytes = 0;
  for (const line of newestFirst) {
    bytes += Buffer.byteLength(htmlOf(line));
    if (kept.length > 0 && bytes > MESSAGES_HTML_BYTES) break;
    kept.push(line);
  }
  return kept.reverse();
}
