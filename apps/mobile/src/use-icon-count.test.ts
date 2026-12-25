import { beforeEach, expect, test, vi } from "vitest";
import type { ListPosition } from "../../operator/src/inbox-pages.ts";
import type { LocalCache } from "../outbox";
import type { DinghyApi } from "./api";
import { setIconCount } from "./notifications";
import type { Me } from "./types";
import { useIconCount } from "./use-icon-count";
import { useInbox, waitingInAll } from "./use-inbox";

// The hooks keep their state between two renders, and an effect runs when its dependencies change.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", () => {
  type Kept = { value: unknown; deps: unknown[] };
  const keep = (make: () => unknown, deps: unknown[]) => {
    const at = hooks.index++;
    const kept = hooks.slots[at] as Kept | undefined;
    if (kept?.deps.every((dep, index) => Object.is(dep, deps[index]))) return kept.value;
    const value = make();
    hooks.slots[at] = { value, deps };
    return value;
  };
  return {
    useState: (initial: unknown) => {
      const at = hooks.index++;
      if (!(at in hooks.slots)) hooks.slots[at] = initial;
      const set = (next: unknown) => {
        hooks.slots[at] = typeof next === "function" ? next(hooks.slots[at]) : next;
      };
      return [hooks.slots[at], set];
    },
    useRef: (current: unknown) => keep(() => ({ current }), []),
    useMemo: keep,
    useCallback: (callback: unknown, deps: unknown[]) => keep(() => callback, deps),
    useEffect: keep,
    useLayoutEffect: keep,
  };
});
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("./notifications", () => ({ setIconCount: vi.fn() }));

beforeEach(() => {
  hooks.slots = [];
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
  const setMe = () => undefined;
  const handleFailure = async () => undefined;
  const render = () => {
    hooks.index = 0;
    const inbox = useInbox(
      api as unknown as DinghyApi,
      cache,
      "scope",
      scope,
      setMe,
      handleFailure,
    );
    const total = waitingInAll(workspaces, "support", inbox.waiting, inbox.waitingBy);
    useIconCount(inbox.hasInbox, total, inbox.countsVersion);
    return inbox;
  };
  /** What the icon was set to, by the refresh and by the counts that arrive after it. */
  const refresh = async (isRowsOnly = false) => {
    vi.mocked(setIconCount).mockClear();
    await render().refreshInbox(false, isRowsOnly);
    await new Promise((resolve) => setTimeout(resolve));
    render();
    return vi.mocked(setIconCount).mock.calls.map(([count]) => count);
  };
  return { api, refresh };
}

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
