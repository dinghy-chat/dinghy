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
  const lines = merge([], message({ id: "m1", seq: "1", body: null, deleted: true }));
  expect(lines).toEqual([]);
});

test("a live delete removes the existing message from the visitor's chat", () => {
  let lines = merge([], message({ id: "m1", seq: "1", body: "First" }));
  lines = merge(lines, message({ id: "m2", seq: "2", clientId: "c2", body: "Second" }));
  lines = merge(lines, message({ id: "m1", seq: "1", body: null, deleted: true }));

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
    message({ id: "m1", clientId: "c1", fromVisitor: true, body: null, deleted: true }),
  );
  expect(lines).toEqual([]);
});
