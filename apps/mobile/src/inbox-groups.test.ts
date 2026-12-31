import { expect, test } from "vitest";
import { type Group, type InboxRow, inboxRows, rowTime } from "./inbox-groups";
import type { Conversation } from "./types";

const ME = "me";
const all = { needsReply: true, teammates: true, waiting: true, bot: true, snoozed: true };

function conversation(id: string, minute: number, change: Partial<Conversation> = {}) {
  const createdAt = `2026-12-22T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    id,
    status: "open",
    updatedAt: createdAt,
    assigneeOperatorId: null,
    visitor: {
      id: `visitor-${id}`,
      name: id,
      email: null,
      userId: null,
      country: null,
      timeZone: null,
      locale: null,
      pictureUrl: null,
    },
    lastMessage: { body: "Hi", kind: "text", fromVisitor: true, createdAt },
    handler: null,
    unread: false,
    snooze: null,
    labelIds: [],
    ...change,
  } satisfies Conversation;
}

const named = (rows: InboxRow[]) =>
  rows.map((row) => (row.kind === "header" ? `${row.group} ${row.count}` : row.conversation.id));

test("the longest wait comes first, and a snoozed chat has its own group whoever owns it", () => {
  const rows = inboxRows(
    [
      conversation("new", 30),
      conversation("old", 10),
      conversation("hers", 5, { assigneeOperatorId: "ana" }),
      conversation("later", 1, { assigneeOperatorId: "ana", snooze: { until: null } }),
    ],
    "all",
    ME,
    all,
  );
  expect(named(rows)).toEqual([
    "needsReply 2",
    "old",
    "new",
    "teammates 1",
    "hers",
    "waiting 0",
    "bot 0",
    "snoozed 1",
    "later",
  ]);
});

test("a folded group keeps its count, and an empty Inbox has no rows", () => {
  const folded: Record<Group, boolean> = { ...all, teammates: false };
  const rows = inboxRows([conversation("a", 1, { assigneeOperatorId: "ana" })], "all", ME, folded);
  expect(named(rows)).toEqual(["needsReply 0", "teammates 1", "waiting 0", "bot 0"]);
  expect(inboxRows([], "all", ME, all)).toEqual([]);
});

test("closed chats are one list in the server's order", () => {
  const closed = [
    conversation("second", 20, { status: "closed" }),
    conversation("first", 40, { status: "closed" }),
  ];
  expect(named(inboxRows(closed, "closed", ME, all))).toEqual(["second", "first"]);
});

test("Longest wait keeps the server's order across teammates and snoozes", () => {
  const hers = conversation("hers", 26, {
    assigneeOperatorId: "ana",
    waitingSince: "2026-12-22T10:01:00.000Z",
  });
  const mine = conversation("mine", 3);
  const later = conversation("later", 15, { snooze: { until: null } });
  const rows = inboxRows([hers, mine, later], "wait", ME, {
    ...all,
    teammates: false,
    snoozed: false,
  });
  expect(named(rows)).toEqual(["hers", "mine", "later"]);
  expect(rowTime(hers)).toBe("2026-12-22T10:01:00.000Z");
  expect(rowTime(mine)).toBe(mine.lastMessage?.createdAt);
});
