import { expect, test } from "vitest";
import { merge } from "./chat.tsx";
import type { ChatMessage } from "./client.ts";

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    conversationId: "conv1",
    seq: "1",
    kind: "text",
    fromVisitor: false,
    clientId: "c1",
    body: "Hello there",
    attachment: null,
    fromBot: false,
    authorId: "op1",
    authorName: "Alice",
    authorPictureUrl: null,
    replyTo: null,
    link: null,
    deleted: false,
    outboundId: null,
    buttons: [],
    rating: null,
    createdAt: "2026-12-19T15:00:00.000Z",
    ...overrides,
  };
}

test("deleted messages are omitted from history instead of rendering a placeholder", () => {
  const lines = merge([], [message({ id: "m1", seq: "1", body: null, deleted: true })], 0n);
  expect(lines).toEqual([]);
});

test("a live delete removes the existing message from the visitor's chat", () => {
  let lines = merge([], [message({ id: "m1", seq: "1", body: "First" })], 0n);
  lines = merge(lines, [message({ id: "m2", seq: "2", clientId: "c2", body: "Second" })], 0n);
  lines = merge(lines, [message({ id: "m1", seq: "1", body: null, deleted: true })], 0n);

  expect(lines.map((line) => ({ id: line.id, body: line.body }))).toEqual([
    { id: "m2", body: "Second" },
  ]);
});

test("a delete matches a pending message by its client ID too", () => {
  const pending = {
    id: "c1",
    seq: null,
    body: "My password",
    attachment: null,
    fromVisitor: true,
    author: null,
    status: "sending" as const,
  };
  const lines = merge(
    [pending],
    [message({ id: "m1", clientId: "c1", fromVisitor: true, body: null, deleted: true })],
    0n,
  );
  expect(lines).toEqual([]);
});

test("messages take their place in commit order, and a pending line stays last", () => {
  const pending = {
    id: "c9",
    seq: null,
    body: "Sending",
    attachment: null,
    fromVisitor: true,
    author: null,
    status: "sending" as const,
  };
  const newest = merge([pending], [message({ id: "m10", seq: "10" })], 0n);
  const lines = merge(
    newest,
    [
      message({ id: "m9", seq: "9", clientId: "b" }),
      message({ id: "m2", seq: "2", clientId: "a" }),
    ],
    0n,
  );
  expect(lines.map((line) => line.id)).toEqual(["m2", "m9", "m10", "c9"]);
});

test("the last copy of a message wins, and it keeps its place", () => {
  const lines = merge(
    [],
    [
      message({ id: "m1", seq: "1", clientId: "a", body: "Before" }),
      message({ id: "m2", seq: "2", clientId: "b", body: "Next" }),
      message({ id: "m1", seq: "1", clientId: "a", body: "After" }),
    ],
    0n,
  );
  expect(lines.map((line) => line.body)).toEqual(["After", "Next"]);
});

test("an edit of a message that is not loaded stays out of the lines", () => {
  const loaded = merge([], [message({ id: "m50", seq: "50", clientId: "a" })], 50n);
  const edited = message({ id: "m3", seq: "3", clientId: "b", body: "Edited" });
  expect(merge(loaded, [edited], 50n).map((line) => line.id)).toEqual(["m50"]);
  expect(merge(loaded, [edited], 0n).map((line) => line.id)).toEqual(["m3", "m50"]);
});
