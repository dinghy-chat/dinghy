import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ListPosition } from "../../operator/src/inbox-pages.ts";
import type { LocalCache } from "../outbox";
import type { DinghyApi } from "./api";
import { setIconCount } from "./notifications";
import { render as rerender, resetHooks } from "./test-hooks";
import type { Me } from "./types";
import { useIconCount } from "./use-icon-count";
import { useInbox, waitingInAll } from "./use-inbox";

vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("./notifications", () => ({ setIconCount: vi.fn() }));

afterEach(resetHooks);
beforeEach(() => {
  vi.mocked(setIconCount).mockClear();
});

function phone(...workspaceIds: string[]) {
  const workspaces = workspaceIds.map((workspaceId) => ({ workspaceId })) as Me["workspaces"];
  const api = {
    me: vi.fn(async () => ({ workspaces })),
    conversations: vi.fn(async (_position: ListPosition, _scope: string) => ({
      conversations: [],
      hasMore: false,
      waiting: 0,
      sync: { cursor: "1.5", refreshOlder: false },
    })),
    waitingByWorkspace: vi.fn(async (): Promise<Record<string, number>> => ({ sales: 0 })),
  };
  const cache = { inbox: () => null, saveInbox: () => undefined } as unknown as LocalCache;
  const scope = { current: "scope" };
  const setMe = vi.fn();
  const handleFailure = async () => undefined;
  const render = () =>
    rerender(() => {
      const inbox = useInbox(
        api as unknown as DinghyApi,
        cache,
        "scope",
        scope,
        setMe,
        handleFailure,
      );
      const { total } = waitingInAll(workspaces, "support", inbox.waiting, inbox.waitingBy);
      useIconCount(inbox.hasInbox, total, inbox.countsVersion);
      return inbox;
    });
  /** What the icon was set to, by the refresh and by the counts that arrive after it. */
  const refresh = async (isRowsOnly = false) => {
    vi.mocked(setIconCount).mockClear();
    await render().refreshInbox(false, isRowsOnly);
    await new Promise((resolve) => setTimeout(resolve));
    render();
    return vi.mocked(setIconCount).mock.calls.map(([count]) => count);
  };
  return { api, refresh, render, setMe };
}

test("the account warning reaches the phone even if the inbox cannot load", async () => {
  const { api, refresh, setMe } = phone("support");
  const account = { workspaces: [], removalCompletesAt: "2027-01-02T10:00:00Z" };
  api.me.mockResolvedValueOnce(account);
  api.conversations.mockRejectedValueOnce(new Error("inbox unavailable"));
  expect(await refresh()).toEqual([]);
  expect(setMe).toHaveBeenCalledWith(account);
});

test("each refresh sets the icon again, also with the same count, as an alert may have set it", async () => {
  const { refresh } = phone("support");
  await refresh();
  expect(await refresh()).toEqual([0]);
  expect(await refresh(true)).toEqual([0]);
});

test("with other workspaces, the icon is set again once their counts are here", async () => {
  const { api, refresh } = phone("support", "sales");
  await refresh();
  expect(await refresh()).toEqual([0]);
  // Without fresh counts, the old total could erase what an alert of the other workspace set.
  expect(await refresh(true)).toEqual([]);
  api.waitingByWorkspace.mockRejectedValueOnce(new Error("offline"));
  expect(await refresh()).toEqual([]);
});

test("a refresh that fails leaves the icon as it is", async () => {
  const { api, refresh } = phone("support");
  await refresh();
  api.conversations.mockRejectedValueOnce(new Error("offline"));
  expect(await refresh()).toEqual([]);
});

test("a chat's event asks for the changed rows, and any other refresh for the whole page", async () => {
  const { api, refresh } = phone("support");
  await refresh();
  await refresh(true);
  expect(api.conversations).toHaveBeenLastCalledWith(
    { changesAfter: "1.5", changedOnly: true },
    "all",
  );
  await refresh();
  expect(api.conversations).toHaveBeenLastCalledWith({ changesAfter: "0" }, "all");
});

test("opening the workspace list clears the icon when the last chat elsewhere got a reply", async () => {
  const { api, refresh, render } = phone("support", "sales");
  api.waitingByWorkspace.mockResolvedValueOnce({ sales: 3 });
  expect(await refresh()).toEqual([3]);
  const reads = api.conversations.mock.calls.length;
  render().refreshWaiting();
  await new Promise((resolve) => setTimeout(resolve));
  expect(render().waitingBy).toEqual({ sales: 0 });
  expect(setIconCount).toHaveBeenLastCalledWith(0);
  expect(api.conversations).toHaveBeenCalledTimes(reads);
});
