import { escapeHtml } from "../../../packages/widget/src/markdown.ts";
import type { AlertDetails, AlertVisitor, PushPayload } from "./push.ts";

/** Telegram's own limit is 4096 characters, and an alert needs far less to be read at a glance. */
export const ALERT_TEXT_CHARACTERS = 1000;
export const PAGE_PATH_CHARACTERS = 100;
const SEPARATOR = " · ";
const ELLIPSIS = "…";
// Only a base for a page saved as a path. Its origin never shows.
const PATH_BASE = "https://page.invalid";

const text = {
  visitor: "A visitor",
  test: " (test)",
  handoff: "Bot handoff",
  waiting: (waited: string) => `No reply for ${waited}`,
  mentioned: (who: string) => `${who} mentioned you`,
  testWorks: "Alerts work in this chat.",
};

const regions = new Intl.DisplayNames(["en"], { type: "region" });

const cut = (words: string, max: number) => {
  const characters = Array.from(words);
  return characters.length <= max ? words : characters.slice(0, max).join("") + ELLIPSIS;
};

const pagePath = (page: string) =>
  URL.canParse(page, PATH_BASE) ? new URL(page, PATH_BASE).pathname : null;

const visitorName = (visitor: AlertVisitor) => visitor.name ?? visitor.email ?? text.visitor;

/** The email, when the name shows in its place, then the country and the page. */
function whoAndWhere(visitor: AlertVisitor): string[] {
  const path = visitor.page === null ? null : pagePath(visitor.page);
  return [
    visitor.name === null ? null : visitor.email,
    visitor.country === null ? null : (regions.of(visitor.country) ?? visitor.country),
    path === null ? null : cut(path, PAGE_PATH_CHARACTERS),
  ].filter((part) => part !== null);
}

const joined = (parts: string[]) => parts.map(escapeHtml).join(SEPARATOR);

/** The bold line, the line about the visitor, and the words, as Telegram's HTML. */
function alertLines({ visitor, ...said }: AlertDetails): [string, string, string] {
  const testMark = visitor.isTest ? text.test : "";
  const named = visitorName(visitor) + testMark;
  if (said.kind === "message" || said.kind === "waiting") {
    const words = escapeHtml(cut(said.text, ALERT_TEXT_CHARACTERS));
    const quoted = said.isAttachment ? `<i>${words}</i>` : words;
    return said.kind === "message"
      ? [named, joined(whoAndWhere(visitor)), quoted]
      : [text.waiting(said.waited), joined([named, ...whoAndWhere(visitor)]), quoted];
  }
  const heading = said.kind === "handoff" ? text.handoff : text.mentioned(said.by);
  const note = escapeHtml(cut(said.note, ALERT_TEXT_CHARACTERS));
  return [heading, joined([named, ...whoAndWhere(visitor)]), note];
}

/**
 * An alert as Telegram's HTML: the bold line and the words first, because a phone's preview shows
 * only the first lines, then what is known of the visitor. The words are a quote, so the facts never
 * read as part of the message. Every value that is not a fixed string is escaped.
 */
export function telegramAlertHtml({ title, details }: PushPayload): string {
  if (details === undefined) return `<b>${escapeHtml(title)}</b>\n${text.testWorks}`;
  const [heading, about, words] = alertLines(details);
  const first = `<b>${escapeHtml(heading)}</b>${SEPARATOR}${escapeHtml(title)}`;
  const quoted = `${first}\n<blockquote>${words}</blockquote>`;
  return about === "" ? quoted : `${quoted}\n${about}`;
}
