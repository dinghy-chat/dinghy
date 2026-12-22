import { expect, test, vi } from "vitest";
import type { LocalCache } from "../outbox";
import type { DinghyApi } from "./api";
import type { Me } from "./types";
import { useInbox } from "./use-inbox";

// The hook runs once, and the test reads what the setters got, in order.
const hooks = vi.hoisted(() => ({ stored: [] as unknown[] }));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, (value: unknown) => hooks.stored.push(value)],
  useRef: (current: unknown) => ({ current }),
  useMemo: (make: () => unknown) => make(),
  useCallback: (callback: unknown) => callback,
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

test("the counts of other workspaces go when the operator is left with one", async () => {
  const accountIn = (...ids: string[]) =>
    ({ workspaces: ids.map((id) => ({ workspaceId: id, name: id })) }) as Me;
  const me = vi.fn(async () => accountIn("support", "sales"));
  const late = Promise.withResolvers<Record<string, number>>();
  const waitingByWorkspace = vi.fn(
    async () => ({ support: 1, sales: 3 }) as Record<string, number>,
  );
  const inbox = useInbox(
    {
      me,
      waitingByWorkspace,
      conversations: async () => ({ conversations: [], hasMore: false, waiting: 1 }),
    } as unknown as DinghyApi,
    { inbox: () => null, saveInbox: () => undefined } as unknown as LocalCache,
    "scope",
    { current: "scope" },
    vi.fn(),
    async (failure) => {
      throw failure;
    },
  );
  await inbox.refreshInbox(false);
  await vi.waitFor(() => expect(hooks.stored).toContainEqual({ support: 1, sales: 3 }));

  waitingByWorkspace.mockReturnValueOnce(late.promise);
  await inbox.refreshInbox(false);
  me.mockResolvedValueOnce(accountIn("support"));
  hooks.stored = [];
  await inbox.refreshInbox(false);
  expect(hooks.stored).toContainEqual({});
  // The count that was on its way stays out.
  late.resolve({ support: 1, sales: 4 });
  await late.promise;
  await Promise.resolve();
  expect(hooks.stored).not.toContainEqual({ support: 1, sales: 4 });
});
