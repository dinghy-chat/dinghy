import { describe, expect, test } from "vitest";
import { draftMarkdown, insertSaved } from "./src/rich-draft.ts";
import {
  articleLink,
  displayLink,
  fillsRow,
  foundMessageIds,
  isEditOutdated,
  latestChatSeq,
  matchArticles,
  matchMembers,
  matchSavedReplies,
  menuPlacement,
  ownershipOf,
  repliesOffReason,
  searchSavedReplies,
  typedAfter,
  visitorContext,
} from "./src/thread-logic.ts";
import type { HelpArticle, Message, SavedReply, SuggestedReply, Workspace } from "./src/types.ts";

const screen = { width: 390, height: 844, top: 59, bottom: 34 };
const menu = { width: 248, height: 4 * 46 };

describe("message menu placement", () => {
  test("opens under the bubble, on the bubble's side", () => {
    const place = menuPlacement({ x: 16, y: 160, width: 220, height: 44 }, menu, screen, "start");
    expect(place).toMatchObject({ top: 212, left: 16, above: false, liftTop: 160 });
  });

  test("flips above a bubble near the bottom, aligned to its right edge", () => {
    const place = menuPlacement({ x: 120, y: 700, width: 254, height: 44 }, menu, screen, "end");
    expect(place.above).toBe(true);
    expect(place.top).toBe(700 - 8 - menu.height);
    expect(place.left).toBe(120 + 254 - 248);
  });

  test("keeps the menu on screen for a bubble near an edge", () => {
    const place = menuPlacement({ x: 4, y: 160, width: 40, height: 44 }, menu, screen, "end");
    expect(place.left).toBe(16);
  });

  test("moves a bubble taller than the screen allows up to end above the menu", () => {
    const place = menuPlacement({ x: 16, y: 100, width: 300, height: 700 }, menu, screen, "start");
    expect(place.top).toBe(844 - 34 - 16 - menu.height);
    expect(place.liftBottom).toBe(place.top - 8);
    expect(place.liftTop).toBe(place.liftBottom - 700);
  });
});

describe("visitor line", () => {
  const now = new Date("2026-11-19T20:41:00Z");
  const france = new Intl.DisplayNames([], { type: "region" }).of("FR");
  test("shows the visitor's country and local time", () => {
    const { place, time } = visitorContext("FR", "Europe/Paris", now);
    expect(place).toBe(france);
    expect(time).toBe(
      new Date("2026-11-19T21:41:00Z").toLocaleTimeString([], {
        timeZone: "UTC",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  });

  test("omits missing countries and unknown time zones independently", () => {
    expect(visitorContext("FR", "Not/AZone", now)).toEqual({ place: france, time: null });
    expect(visitorContext(null, "Europe/Paris", now).time).toBeTruthy();
    expect(visitorContext(null, null, now)).toEqual({ place: null, time: null });
  });
});

describe("saved replies in the composer", () => {
  const reply = (shortcut: string, body = shortcut): SavedReply => ({
    id: shortcut,
    shortcut,
    body,
    updatedAt: "2026-11-01T00:00:00Z",
  });

  test("finds the slash word at the caret only at the start of a word", () => {
    expect(typedAfter("/", "/sig", 4)).toEqual({ from: 0, to: 4, word: "sig" });
    expect(typedAfter("/", "Hi /", 4)).toEqual({ from: 3, to: 4, word: "" });
    expect(typedAfter("/", "and/or", 6)).toBeNull();
    expect(typedAfter("/", "see https://a.example/x", 23)).toBeNull();
  });

  test("lists shortcuts that start with the word first", () => {
    const found = matchSavedReplies([reply("mobile-sig"), reply("sig"), reply("sync")], "sig");
    expect(found.map((item) => item.shortcut)).toEqual(["sig", "mobile-sig"]);
  });
});

describe("help articles in the composer", () => {
  const article = (id: string, title: string, locale = "en"): HelpArticle => ({
    id,
    title,
    locale,
    url: `https://help.example.org/${id}/`,
  });

  test("finds each word of the title, the visitor's language first", () => {
    const articles = [
      article("en", "Get a refund"),
      article("other", "Billing"),
      article("br", "Refund no Brasil", "pt-BR"),
    ];
    const found = (query: string, locale: string | null) =>
      matchArticles(articles, query, locale).map(({ id }) => id);
    expect(found("refund", "pt")).toEqual(["br", "en"]);
    expect(found("REFUND get", "pt")).toEqual(["en"]);
    expect(found("", null)).toEqual(["en", "other", "br"]);
  });

  test("a picked article is a link at the caret, also when its title has Markdown marks", () => {
    const link = articleLink(article("a", "Use [tags] and *stars*"));
    const { html } = insertSaved("<html><p>See  now</p></html>", link, { from: 4, to: 4 });
    expect(html).toContain('<a href="https://help.example.org/a/">Use (tags) and stars</a>');
    expect(draftMarkdown(html).markdown).toContain(link);
  });

  test("the search also reads the text of saved replies", () => {
    const replies = [
      { id: "1", shortcut: "Hello", body: "Welcome aboard", updatedAt: "" },
      { id: "2", shortcut: "bye", body: "See you", updatedAt: "" },
    ];
    expect(searchSavedReplies(replies, " aboard ").map(({ id }) => id)).toEqual(["1"]);
    expect(searchSavedReplies(replies, "/hel").map(({ id }) => id)).toEqual(["1"]);
    expect(searchSavedReplies(replies, "")).toHaveLength(2);
  });
});

test("a suggestion is outdated by a new chat message or by its new status, in either order", () => {
  const message = (seq: string, kind: Message["kind"] = "text") => ({ seq, kind }) as Message;
  const draft = { id: "a", status: "open" } as SuggestedReply;
  const before = [message("7"), message("8", "note")];
  const edit = { draft, afterSeq: latestChatSeq(before) };
  expect(edit.afterSeq).toBe(7n);
  expect(isEditOutdated(edit, [...before, message("9", "closed")], [draft])).toBe(false);
  expect(isEditOutdated(edit, [...before, message("10")], [draft])).toBe(true);
  const stale: SuggestedReply = { ...draft, status: "stale" };
  expect(isEditOutdated(edit, before, [stale])).toBe(true);
  // The operator saw that it was old when the edit started.
  expect(isEditOutdated({ ...edit, draft: stale }, before, [stale])).toBe(false);
});

test("replies are off in a closed workspace, and only read-only spares the support chat", () => {
  const workspace = {
    active: true,
    readOnly: false,
    suspended: false,
    role: "member",
  } as Workspace;
  expect(repliesOffReason(null, false)).toBeNull();
  expect(repliesOffReason(workspace, false)).toBeNull();
  expect(repliesOffReason({ ...workspace, readOnly: true }, false)).toBe("readOnlyMember");
  const expired = { ...workspace, readOnly: true, trial: { emailsWaitUntil: null } };
  expect(repliesOffReason(expired, false)).toBe("trialEndedMember");
  expect(repliesOffReason({ ...expired, role: "owner" }, false)).toBe("mobileTrialEnded");
  expect(repliesOffReason({ ...workspace, readOnly: true }, true)).toBeNull();
  const suspended = { ...workspace, readOnly: true, suspended: true };
  expect(repliesOffReason(suspended, true)).toBe("suspendedHelp");
  const inactive = { ...workspace, active: false };
  expect(repliesOffReason(inactive, true)).toBe("turnOnMember");
  expect(repliesOffReason({ ...inactive, role: "owner" }, false)).toBe("mobileActivate");
  expect(repliesOffReason({ ...inactive, waiting: true }, false)).toBe("waitingBannerShort");
});

test("bare links show without their scheme", () => {
  expect(displayLink("https://shipmail.to/docs/inbox/settings")).toBe(
    "shipmail.to/docs/inbox/settings",
  );
  expect(displayLink("https://dinghy.chat/")).toBe("dinghy.chat");
  expect(displayLink("mailto:hello@dinghy.chat")).toBe("hello@dinghy.chat");
});

test("find counts text and notes that hold the words, not deleted or status lines", () => {
  const message = (id: string, kind: Message["kind"], body: string | null, deleted = false) =>
    ({ id, kind, body, deleted }) as Message;
  const messages = [
    message("a", "text", "Where is my REFUND?"),
    message("b", "note", "Refund sent"),
    message("c", "text", "Refund?", true),
    message("d", "closed", null),
    message("e", "text", "Thanks"),
  ];
  expect(foundMessageIds(messages, "refund")).toEqual(["a", "b"]);
});

describe("fillsRow", () => {
  // On a 393 pt iPhone, the widest bubble is (393 - 32) × 0.88 = 317.68 pt.
  test("is true for a bubble as wide as its row, whose text wrapped", () => {
    expect(fillsRow(317.68, 393)).toBe(true);
    expect(fillsRow(317, 393)).toBe(true);
  });

  test("is false for a bubble that fits a short text", () => {
    expect(fillsRow(180, 393)).toBe(false);
    expect(fillsRow(317.68, 700)).toBe(false);
  });
});

test("an @ after a space offers the teammates whose name holds the word, and never yourself", () => {
  const text = "Ask @an";
  expect(typedAfter("@", text, text.length)).toEqual({ from: 4, to: 7, word: "an" });
  // An email address is not a mention.
  expect(typedAfter("@", "ana@example", 11)).toBeNull();
  const members = [
    { id: "me", name: "Anders" },
    { id: "ana", name: "Ana Ruiz" },
    { id: "dan", name: "Dan" },
    { id: "bob", name: "Bob" },
  ] as Parameters<typeof matchMembers>[0];
  expect(matchMembers(members, "me", "an").map((member) => member.id)).toEqual(["ana", "dan"]);
});

test("a conversation opened from an alert has no known owner until it loads", () => {
  expect(ownershipOf(null, "me", false)).toBe("unknown");
  expect(ownershipOf(null, "me", true)).toBe("nobody");
  expect(ownershipOf("me", "me", true)).toBe("me");
  expect(ownershipOf("ana", "me", true)).toBe("teammate");
});
