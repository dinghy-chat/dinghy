import { expect, test } from "vitest";
import {
  type InboxPage,
  type ListPosition,
  nextInboxPage,
  preserveReads,
  refreshInboxPages,
} from "./inbox-pages.ts";

const row = (id: string) => ({ id, updatedAt: "2026-12-12T10:00:00.000Z" });
const page = (
  ids: string,
  hasMore = true,
  refreshOlder = false,
): InboxPage<ReturnType<typeof row>> => ({
  conversations: ids.split("").map(row),
  hasMore,
  waiting: 12,
  openBy: { all: 15, mine: 9, unassigned: 6 },
  snoozeEndsInMs: null,
  sync: { cursor: "1.5", refreshOlder },
});
const loaded = () => ({ ...page("dcba"), checkOlderAt: Date.now() + 60_000 });
const active = () => false;

test("a read during a load survives the response unless the conversation changed", () => {
  const conversations = loaded().conversations.map((item) => ({ ...item, unread: true }));
  const start = { ...loaded(), conversations };
  const current = {
    ...start,
    conversations: conversations.map((item) =>
      item.id === "a" || item.id === "b" ? { ...item, unread: false } : item,
    ),
  };
  const response = {
    ...start,
    conversations: conversations.map((item) =>
      item.id === "b" ? { ...item, updatedAt: "2026-12-12T10:01:00.000Z" } : item,
    ),
  };
  expect(preserveReads(start, current, response).conversations.map((row) => row.unread)).toEqual([
    true,
    true,
    true,
    false,
  ]);
  expect(preserveReads(start, start, response)).toBe(response);
});

test("the first load stops at one page and Load more only requests rows below it", async () => {
  const calls: ListPosition[] = [];
  const read = async (position: ListPosition) => {
    calls.push(position);
    return "before" in position ? { ...page("ba", false), waiting: 13 } : page("dc");
  };
  const first = await refreshInboxPages(null, 2, read, active);
  expect(calls).toEqual([{ changesAfter: "0" }]);
  const second = await nextInboxPage(first, read);
  expect(calls[1]).toEqual({ before: row("c") });
  expect(second).toMatchObject({
    conversations: loaded().conversations,
    waiting: 12,
    hasMore: false,
  });
});

test("a reply moves an older row up once and keeps the displaced row without another request", async () => {
  const calls: ListPosition[] = [];
  const result = await refreshInboxPages(
    loaded(),
    2,
    async (position) => {
      calls.push(position);
      return page("bd");
    },
    active,
  );
  expect(calls).toEqual([{ changesAfter: "1.5" }]);
  expect(result.conversations).toEqual(page("bdca").conversations);
});

test("new conversations leave displaced rows reachable past the loaded window", async () => {
  const previous = { ...loaded(), hasMore: false };
  const result = await refreshInboxPages(previous, 2, async () => page("ed"), active);
  expect(result.hasMore).toBe(true);
  expect(result.conversations).toEqual(page("edcb").conversations);
  const end = await nextInboxPage(result, async () => page("a", false));
  expect(end.conversations).toEqual(page("edcba").conversations);
});

test.each(["old server", "invalidated", "snooze expired"])(
  "refresh only the requested depth on %s",
  async (why) => {
    const previous = loaded();
    if (why === "snooze expired") previous.checkOlderAt = 0;
    const calls: ListPosition[] = [];
    const result = await refreshInboxPages(
      previous,
      2,
      async (position) => {
        calls.push(position);
        if ("before" in position) return page("a0");
        const fresh = page("dc", true, why === "invalidated");
        if (why === "old server") delete fresh.sync;
        return fresh;
      },
      active,
    );
    expect(result.conversations).toEqual(page("dca0").conversations);
    expect(calls).toEqual([{ changesAfter: "1.5" }, { before: row("c") }]);
  },
);

test("a failed older page leaves the last good rows and cursor intact", async () => {
  const previous = loaded();
  await expect(
    refreshInboxPages(
      previous,
      2,
      async (position) => {
        if ("before" in position) throw new Error("offline");
        return { ...page("ed"), sync: { cursor: "1.6", refreshOlder: true } };
      },
      active,
    ),
  ).rejects.toThrow("offline");
  expect(previous).toMatchObject(page("dcba"));
});

test("switching filters stops the walk before another old page", async () => {
  const calls: ListPosition[] = [];
  await refreshInboxPages(
    loaded(),
    2,
    async (position) => {
      calls.push(position);
      return page("dc", true, true);
    },
    () => true,
  );
  expect(calls).toHaveLength(1);
});
