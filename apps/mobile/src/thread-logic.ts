// Pure rules for the conversation screen: where the message menu opens, the visitor line in the
// header, and how `/` picks a saved reply in the composer. No React Native here, so tests run in Node.

import { plainText } from "../../../packages/widget/src/markdown.ts";
import { holdsWords } from "../../operator/src/find.ts";
import type { TextId } from "../../operator/src/text.ts";
import type { HelpArticle, Member, Message, SavedReply, SuggestedReply, Workspace } from "./types";

export type Rect = { x: number; y: number; width: number; height: number };

export type MenuPlacement = {
  /** Where the menu's top-left corner goes, in window points. */
  top: number;
  left: number;
  /** Where the lifted copy of the anchor goes. It moves up only when the anchor is too tall. */
  liftTop: number;
  /** The lowest point the lifted copy may reach, so a tall bubble never covers the menu. */
  liftBottom: number;
  above: boolean;
};

const GAP = 8;
/** The least space between a menu and the screen's edges, in points. */
export const MENU_MARGIN = 16;

/**
 * The menu opens 8 pt under the anchor, on the anchor's side. When it does not fit below, it opens
 * above. When it fits neither way, the anchor is taller than the screen allows: the menu sits at
 * the bottom and the lifted copy moves up to end just above it, as if the list had scrolled.
 */
export function menuPlacement(
  anchor: Rect,
  menu: { width: number; height: number },
  screen: { width: number; height: number; top: number; bottom: number },
  side: "start" | "end",
): MenuPlacement {
  const lowest = screen.height - screen.bottom - MENU_MARGIN;
  const highest = screen.top + MENU_MARGIN;
  const preferred = side === "start" ? anchor.x : anchor.x + anchor.width - menu.width;
  const left = Math.min(Math.max(preferred, MENU_MARGIN), screen.width - menu.width - MENU_MARGIN);
  const below = anchor.y + anchor.height + GAP;
  if (below + menu.height <= lowest) {
    return {
      top: below,
      left,
      liftTop: anchor.y,
      liftBottom: anchor.y + anchor.height,
      above: false,
    };
  }
  const above = anchor.y - GAP - menu.height;
  if (above >= highest) {
    return {
      top: above,
      left,
      liftTop: anchor.y,
      liftBottom: anchor.y + anchor.height,
      above: true,
    };
  }
  const top = Math.max(highest, lowest - menu.height);
  const liftBottom = top - GAP;
  return { top, left, liftTop: liftBottom - anchor.height, liftBottom, above: false };
}

/** "Portugal" for PT, in the phone's language, or the code when it has no name for it. */
function countryName(country: string): string {
  try {
    return new Intl.DisplayNames([], { type: "region" }).of(country) ?? country;
  } catch {
    return country;
  }
}

/** "9:41 PM" in the given zone, or null for a zone the phone does not know. */
export function clockIn(timeZone: string, now: Date | number): string | null {
  try {
    return new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit", timeZone }).format(
      now,
    );
  } catch {
    return null;
  }
}

export function visitorContext(country: string | null, timeZone: string | null, now: Date) {
  return {
    place: country ? countryName(country) : null,
    time: timeZone ? clockIn(timeZone, now) : null,
  };
}

/** A trigger `/` or `@` at the start of a line or after a space, and the word typed after it. */
const TYPED_TRIGGER = { "/": /(?:^|\s)\/([^\s/@]*)$/, "@": /(?:^|\s)@([^\s/@]*)$/ };

export type TypedWord = { from: number; to: number; word: string };

/** The `/word` or `@word` that ends at the caret, or null. */
export function typedAfter(trigger: "/" | "@", text: string, caret: number): TypedWord | null {
  const found = TYPED_TRIGGER[trigger].exec(text.slice(0, caret));
  if (!found) return null;
  const word = found[1] ?? "";
  return { from: caret - word.length - 1, to: caret, word };
}

const SHOWN_MAX = 8;

/** The saved replies whose shortcut holds the word, those that start with it first, as on the web. */
export function matchSavedReplies(replies: SavedReply[], word: string): SavedReply[] {
  const typed = word.toLowerCase();
  return replies
    .filter((reply) => reply.shortcut.toLowerCase().includes(typed))
    .sort(
      (a, b) =>
        Number(b.shortcut.toLowerCase().startsWith(typed)) -
        Number(a.shortcut.toLowerCase().startsWith(typed)),
    )
    .slice(0, SHOWN_MAX);
}

/** The saved replies whose shortcut or text holds the search, as on the web. */
export function searchSavedReplies(replies: SavedReply[], query: string): SavedReply[] {
  const words = query.trim().toLowerCase();
  return replies.filter(
    (reply) =>
      `/${reply.shortcut.toLowerCase()}`.includes(words) ||
      reply.body.toLowerCase().includes(words),
  );
}

const languageOf = (locale: string) => locale.toLowerCase().split("-")[0];

/** The articles whose title holds each word, those in the visitor's language first, as on the web. */
export function matchArticles(
  articles: HelpArticle[],
  query: string,
  visitorLocale: string | null,
): HelpArticle[] {
  const words = query.toLowerCase().split(/\s+/);
  const wanted = visitorLocale === null ? null : languageOf(visitorLocale);
  const isTheirs = (article: HelpArticle) => languageOf(article.locale) === wanted;
  return articles
    .filter(({ title }) => words.every((word) => title.toLowerCase().includes(word)))
    .sort((a, b) => Number(isTheirs(b)) - Number(isTheirs(a)))
    .slice(0, SHOWN_MAX);
}

/**
 * A Markdown link to the article. The messages' Markdown has no escapes, so square brackets, which
 * would end the link, become round ones, and the marks of bold, italic and code go.
 */
export const articleLink = ({ title, url }: HelpArticle) =>
  `[${title.replaceAll("[", "(").replaceAll("]", ")").replace(/[*`]/g, "")}](${url})`;

/** The teammates whose name holds the word typed after `@`, as on the web. */
export function matchMembers(members: Member[], meId: string, word: string): Member[] {
  const typed = word.toLowerCase();
  return members
    .filter((member) => member.id !== meId && member.name.toLowerCase().includes(typed))
    .slice(0, SHOWN_MAX);
}

/** A saved reply's words on one line, for the list. */
export const savedReplyPreview = (reply: SavedReply) => plainText(reply.body).replace(/\s+/g, " ");

/** The thread's margin on each side, in points. */
const THREAD_MARGIN_PT = 16;
/** A bubble's widest share of the thread. */
export const BUBBLE_SHARE = 0.88;
/** How far under the row's width a bubble may be and still have wrapped, in points. */
const ROUNDING_PT = 1;

/**
 * Whether a bubble `bubblePt` wide, on a screen `screenPt` wide, is as wide as its row: a bubble
 * fits its text, so its text wrapped.
 */
export const fillsRow = (bubblePt: number, screenPt: number) =>
  bubblePt >= (screenPt - 2 * THREAD_MARGIN_PT) * BUBBLE_SHARE - ROUNDING_PT;

/** A bare link as people read it: no scheme, and no slash at the end of a bare domain. */
export function displayLink(href: string): string {
  return href.replace(/^(https?:\/\/|mailto:)/i, "").replace(/^([^/]+)\/$/, "$1");
}

/** The IDs of the messages and notes whose text holds the find bar's words, oldest first. */
export const foundMessageIds = (messages: Message[], words: string): string[] =>
  messages
    .filter(
      (message) =>
        (message.kind === "text" || message.kind === "note") &&
        !message.deleted &&
        message.body !== null &&
        holdsWords(message.body, words),
    )
    .map((message) => message.id);

/** The position of the newest message that the visitor sees. A note leaves suggestions as they are. */
export function latestChatSeq(messages: Message[]): bigint {
  const isChat = ({ kind }: Message) => kind === "text" || kind === "image" || kind === "file";
  return BigInt(messages.findLast(isChat)?.seq ?? 0);
}

/**
 * Whether the chat went on after the operator started to edit a suggestion, with `afterSeq` as the
 * newest message then. The message and the suggestion's new status can arrive in either order.
 */
export const isEditOutdated = (
  { draft, afterSeq }: { draft: SuggestedReply; afterSeq: bigint },
  messages: Message[],
  drafts: SuggestedReply[],
) =>
  latestChatSeq(messages) > afterSeq ||
  (draft.status === "open" && drafts.some((one) => one.id === draft.id && one.status === "stale"));

/** Why nobody can reply here, or null. Dinghy Cloud's support chat also works while read-only. */
export function repliesOffReason(
  workspace: Workspace | null,
  isSupportChat: boolean,
): TextId | null {
  if (workspace === null) return null;
  if (workspace.suspended) return "suspendedHelp";
  if (workspace.readOnly) {
    if (isSupportChat) return null;
    if (workspace.trial)
      return workspace.role === "owner" ? "mobileTrialEnded" : "trialEndedMember";
    return workspace.role === "owner" ? "mobileReadOnly" : "readOnlyMember";
  }
  if (workspace.active) return null;
  if (workspace.waiting) return "waitingBannerShort";
  return workspace.role === "owner" ? "mobileActivate" : "turnOnMember";
}

/** Who owns an open conversation. `unknown` until the app has read it, such as from an alert. */
export type Ownership = "unknown" | "me" | "teammate" | "nobody";

export function ownershipOf(
  assigneeOperatorId: string | null,
  meId: string,
  isLoaded: boolean,
): Ownership {
  if (!isLoaded) return "unknown";
  if (assigneeOperatorId === null) return "nobody";
  return assigneeOperatorId === meId ? "me" : "teammate";
}
