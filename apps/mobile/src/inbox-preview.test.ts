import { expect, test } from "vitest";
import { inboxPaging, inboxPreview } from "./inbox-preview.ts";
import type { Conversation } from "./types.ts";

const lastMessage = {
  body: "**Bonjour,**\n\nThe fix works now.",
  kind: "text",
  fromVisitor: false,
  createdAt: "2026-11-26T15:00:00Z",
} satisfies Conversation["lastMessage"];

test("the preview keeps the latest message's first line and joins the rest", () => {
  expect(inboxPreview(lastMessage)).toBe("Bonjour, The fix works now.");
});

test("the preview shows an attachment label when the latest message has no text", () => {
  expect(inboxPreview({ ...lastMessage, body: null, kind: "image" })).toBe("Attachment");
});

test("a conversation without a message has no preview", () => {
  expect(inboxPreview(null)).toBeNull();
});

test("short searches can load more local matches until the server takes over", () => {
  expect(inboxPaging("Jo", true, false)).toEqual({ notice: "mobileSearchLoaded", more: true });
  expect(inboxPaging("Jon", true, false)).toEqual({ notice: null, more: false });
  expect(inboxPaging("Jo", false, false)).toEqual({ notice: null, more: false });
});

test("an offline inbox explains its partial list without offering a network request", () => {
  expect(inboxPaging("", true, true)).toEqual({ notice: "mobileOfflineRows", more: false });
  expect(inboxPaging("", true, false)).toEqual({ notice: "mobileRecentConversations", more: true });
});

test("Longest wait explains why the first page is not the newest chats", () => {
  expect(inboxPaging("", true, false, "wait")).toEqual({
    notice: "mobileWaitConversations",
    more: true,
  });
  expect(inboxPaging("Jo", true, false, "wait")).toEqual({
    notice: "mobileSearchLoaded",
    more: true,
  });
});
