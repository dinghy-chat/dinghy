import { expect, test, vi } from "vitest";
import { useScreenAnalytics } from "./use-screen-analytics.ts";

const sdk = vi.hoisted(() => ({
  screen: vi.fn(),
  stopSessionRecording: vi.fn(),
  optOut: vi.fn(),
  shutdown: vi.fn(),
}));
const start = vi.hoisted(() =>
  vi.fn(function createPostHogMock() {
    return sdk;
  }),
);
vi.mock("posthog-react-native", () => ({ default: start }));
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
  const project = { host: "https://eu.i.posthog.com", key: "phc_example", operatorId: "operator" };
  function show(allowed: boolean, active: boolean, key?: string, offline = false) {
    hooks.index = 0;
    // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effects above.
    useScreenAnalytics(allowed ? project : null, active, offline, "inbox", key);
  }
  show(false, true);
  expect(start).not.toHaveBeenCalled();
  show(true, false);
  expect(sdk.screen).not.toHaveBeenCalled();
  show(true, true);
  // A reconnect on the same screen does not count as a visit.
  show(true, true, undefined, true);
  show(true, true);
  show(true, true, "thread-1");
  show(true, true, "thread-1");
  show(true, true, "thread-2");
  // Returning to the app counts. Opening a chat offline does not queue a view.
  show(true, false);
  show(true, true, "thread-2");
  show(true, true, "thread-3", true);
  show(true, true, "thread-3");
  await vi.waitFor(() => expect(sdk.screen).toHaveBeenCalledTimes(4));
  expect(start).toHaveBeenCalledExactlyOnceWith(
    project.key,
    expect.objectContaining({ enableSessionReplay: true }),
  );
  expect(sdk.screen.mock.calls).toEqual([
    ["inbox"],
    ["conversation"],
    ["conversation"],
    ["conversation"],
  ]);
  show(false, true);
  await vi.waitFor(() => expect(sdk.shutdown).toHaveBeenCalledOnce());
  expect(sdk.stopSessionRecording).toHaveBeenCalledOnce();
  expect(sdk.optOut).toHaveBeenCalledOnce();
});
