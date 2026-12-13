import { describe, expect, test } from "vitest";
import {
  displayLink,
  fillsRow,
  foundMessageIds,
  matchSavedReplies,
  menuPlacement,
  typedSlash,
  visitorContext,
} from "./src/thread-logic.ts";
import type { Message, SavedReply } from "./src/types.ts";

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
  test("shows the visitor's country and local time", () => {
    const { place, time } = visitorContext("FR", "Europe/Paris", now);
    expect(place).toBe("France");
    expect(time).toMatch(/^9:41\s?PM$/);
  });

  test("omits missing countries and unknown time zones independently", () => {
    expect(visitorContext("FR", "Not/AZone", now)).toEqual({ place: "France", time: null });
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
    expect(typedSlash("/sig", 4)).toEqual({ from: 0, to: 4, word: "sig" });
    expect(typedSlash("Hi /", 4)).toEqual({ from: 3, to: 4, word: "" });
    expect(typedSlash("and/or", 6)).toBeNull();
    expect(typedSlash("see https://a.example/x", 23)).toBeNull();
  });

  test("lists shortcuts that start with the word first", () => {
    const found = matchSavedReplies([reply("mobile-sig"), reply("sig"), reply("sync")], "sig");
    expect(found.map((item) => item.shortcut)).toEqual(["sig", "mobile-sig"]);
  });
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
  // An iPhone 16's bubble holds about 40 letters on a line.
  const wraps = (body: string, fontScale = 1) => fillsRow(body, 322, fontScale);

  test("is true for a line that wraps, not for short lines", () => {
    expect(wraps("Thanks!\nSee you soon")).toBe(false);
    expect(wraps("DNS can take up to 24h. Shipmail checks on its own.")).toBe(true);
    expect(wraps(`key ${"a".repeat(40)}`)).toBe(true);
  });

  test("counts the words the bubble shows, not the Markdown or a link's scheme", () => {
    expect(wraps("[Click here for help](https://example.com/help)")).toBe(false);
    expect(wraps("See https://dinghy.chat/docs/self-hosting")).toBe(false);
  });

  test("follows the text size, the screen and wide characters", () => {
    expect(wraps("Your domain is ready to receive mail", 1.25)).toBe(true);
    expect(fillsRow("DNS can take up to 24h. Shipmail checks on its own.", 700, 1)).toBe(false);
    expect(wraps("你好，我们已经收到你的邮件，会尽快回复你的问题")).toBe(true);
  });
});
