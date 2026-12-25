import { afterEach, expect, test, vi } from "vitest";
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

afterEach(() => {
  vi.useRealTimers();
});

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
  const first = await refreshInboxPages(null, 2, read, active, false);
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
    false,
  );
  expect(calls).toEqual([{ changesAfter: "1.5" }]);
  expect(result.conversations).toEqual(page("bdca").conversations);
});

test("new conversations leave displaced rows reachable past the loaded window", async () => {
  const previous = { ...loaded(), hasMore: false };
  const result = await refreshInboxPages(previous, 2, async () => page("ed"), active, false);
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
      false,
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
      false,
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
    false,
  );
  expect(calls).toHaveLength(1);
});

const at = (id: string, second: number) => ({
  id,
  updatedAt: `2026-12-12T10:00:${String(second).padStart(2, "0")}.000Z`,
});
const answer = (rows: ReturnType<typeof at>[], changed: string[]) => ({
  ...page(""),
  hasMore: false,
  waiting: 13,
  conversations: rows,
  sync: { cursor: "1.6", refreshOlder: false, changed },
});
/** Ten rows of a longer list, the newest first, from `j` at second 19 to `a` at second 10. */
const tenRows = () => ({
  ...page(""),
  conversations: "jihgfedcba".split("").map((id, index) => at(id, 19 - index)),
  checkOlderAt: Date.now() + 60_000,
});
const idsOf = ({ conversations }: { conversations: { id: string }[] }) =>
  conversations.map((row) => row.id).join("");

test("an event reads the changed rows alone, and every other row stays the same object", async () => {
  const current = tenRows();
  const calls: ListPosition[] = [];
  const read = async (position: ListPosition) => {
    calls.push(position);
    // `c` moved up, `f` left the list, `x` came from under the page and `z` is still under it.
    return answer([at("c", 30), at("x", 14), at("z", 5)], ["c", "f", "x", "z"]);
  };
  const result = await refreshInboxPages(current, 10, read, active, true);
  expect(calls).toEqual([{ changesAfter: "1.5", changedOnly: true }]);
  // `x` and `e` have the same time, and equal times go by ID.
  expect(idsOf(result)).toBe("cjihgxedba");
  expect(result).toMatchObject({ waiting: 13, hasMore: true, sync: { cursor: "1.6" } });
  expect(result.conversations.at(-1)).toBe(current.conversations.at(-1));
  // The same answer again, as after a lost response, changes nothing.
  const again = await refreshInboxPages(result, 10, read, active, true);
  expect(again.conversations).toEqual(result.conversations);
});

test("a queue rises by its own time, then by ID", async () => {
  const queued = (id: string, second: number) => ({
    ...at(id, 0),
    queueAt: at(id, second).updatedAt,
  });
  const current = { ...tenRows(), hasMore: false, conversations: [queued("b", 1), queued("d", 2)] };
  const read = async () => ({
    ...answer([], ["a", "c", "e"]),
    conversations: [queued("e", 2), queued("c", 2), queued("a", 3)],
  });
  expect(idsOf(await refreshInboxPages(current, 10, read, active, true))).toBe("bcdea");
});

test("a page that closes empty by more than a fifth fills up again", async () => {
  const calls: ListPosition[] = [];
  let gone = ["a", "b"];
  const read = async (position: ListPosition) => {
    calls.push(position);
    return "changedOnly" in position ? answer([], gone) : page("0123456789");
  };
  const short = await refreshInboxPages(tenRows(), 10, read, active, true);
  expect(idsOf(short)).toBe("jihgfedc");
  expect(calls).toHaveLength(1);
  gone = ["c"];
  expect(idsOf(await refreshInboxPages(short, 10, read, active, true))).toBe("0123456789");
  expect(calls.slice(1)).toEqual([
    { changesAfter: "1.6", changedOnly: true },
    { changesAfter: "0" },
  ]);
});

test("an older server, or too many changes, answers with the whole page in one request", async () => {
  const read = vi.fn(async (_position: ListPosition) => page("9876543210"));
  const result = await refreshInboxPages(tenRows(), 10, read, active, true);
  expect(idsOf(result)).toBe("9876543210");
  expect(read).toHaveBeenCalledTimes(1);
  // A server without cursors never gets the question.
  read.mockClear();
  const old = { ...tenRows() };
  delete old.sync;
  await refreshInboxPages(old, 10, read, active, true);
  expect(read).toHaveBeenCalledExactlyOnceWith({ changesAfter: "0" });
});

test("changes without an event are read with the whole page after two minutes", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async (position: ListPosition) =>
    "changedOnly" in position ? answer([], []) : page("9876543210"),
  );
  let list = await refreshInboxPages(null, 10, read, active, true);
  for (let seconds = 0; seconds < 120; seconds += 10) {
    list = await refreshInboxPages(list, 10, read, active, true);
    vi.advanceTimersByTime(10_000);
  }
  expect(read.mock.calls.filter(([position]) => !("changedOnly" in position))).toHaveLength(1);
  await refreshInboxPages(list, 10, read, active, true);
  expect(read).toHaveBeenLastCalledWith({ changesAfter: "0" });
});

test("a snooze that ends while the changes load brings the whole page", async () => {
  vi.useFakeTimers();
  const current = { ...tenRows(), checkOlderAt: Date.now() + 1000 };
  const read = vi.fn(async (position: ListPosition) => {
    if (!("changedOnly" in position)) return page("9876543210");
    vi.advanceTimersByTime(1500);
    return answer([], []);
  });
  expect(idsOf(await refreshInboxPages(current, 10, read, active, true))).toBe("9876543210");
  // A snooze that an event brings bounds the next checks too.
  const snoozed = async () => ({ ...answer([], []), snoozeEndsInMs: 5000 });
  const next = await refreshInboxPages(tenRows(), 10, snoozed, active, true);
  expect(next.checkOlderAt).toBe(Date.now() + 5000);
});

test("a lost answer leaves the list and its cursor for the next event", async () => {
  const current = tenRows();
  const lost = async () => Promise.reject(new Error("offline"));
  await expect(refreshInboxPages(current, 10, lost, active, true)).rejects.toThrow("offline");
  expect(current.sync?.cursor).toBe("1.5");
  expect(idsOf(current)).toBe("jihgfedcba");
});
