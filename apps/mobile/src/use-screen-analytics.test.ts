import { expect, test, vi } from "vitest";
import { useScreenAnalytics } from "./use-screen-analytics.ts";

const request = vi.hoisted(() => vi.fn());
vi.mock("expo/fetch", () => ({ fetch: request }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

// Keep effects with unchanged dependencies mounted across screen transitions.
const hooks = vi.hoisted(() => ({
  ref: { current: null },
  index: 0,
  effects: [] as { deps: unknown[]; cleanup: (() => void) | undefined }[],
}));
vi.mock("react", () => ({
  useRef: () => hooks.ref,
  useEffectEvent: (callback: unknown) => callback,
  useEffect: (run: () => (() => void) | undefined, deps: unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.effects[index];
    if (previous && deps.every((value, i) => value === previous.deps[i])) return;
    previous?.cleanup?.();
    hooks.effects[index] = { deps, cleanup: run() };
  },
}));

test("only visible screens count, including a new chat opened over the previous one", async () => {
  request.mockResolvedValueOnce(
    Response.json({
      analytics: { host: "https://eu.i.posthog.com", key: "phc_example" },
    }),
  );
  function show(operatorId: string | undefined, active: boolean, key?: string, offline = false) {
    hooks.index = 0;
    // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effects above.
    useScreenAnalytics("https://app.dinghy.chat", operatorId, active, offline, "inbox", key);
  }
  vi.stubGlobal("__DEV__", true);
  show("developer", true);
  show(undefined, true);
  vi.stubGlobal("__DEV__", false);
  show("operator", false);
  expect(request).not.toHaveBeenCalled();
  show("operator", true);
  // A reconnect on the same screen does not count as a visit.
  show("operator", true, undefined, true);
  show("operator", true);
  show("operator", true, "thread-1");
  show("operator", true, "thread-1");
  show("operator", true, "thread-2");
  // Returning to the app counts. Opening a chat offline does not queue a view.
  show("operator", false);
  show("operator", true, "thread-2");
  show("operator", true, "thread-3", true);
  show("operator", true, "thread-3");
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  const names = request.mock.calls
    .slice(1)
    .map(([, init]) => JSON.parse(init.body).properties.$screen_name);
  expect(names).toEqual(["inbox", "conversation", "conversation", "conversation"]);
  show(undefined, true);
  vi.unstubAllGlobals();
});
