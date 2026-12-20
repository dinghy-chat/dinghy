import { afterEach, expect, test, vi } from "vitest";
import { useReplayChoice } from "./use-replay-choice.ts";

const cloud = "https://app.dinghy.chat";
const project = { key: "phc_example", host: "https://eu.i.posthog.com" };
const mock = vi.hoisted(() => ({
  request: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
  state: null as unknown,
  deps: [] as unknown[],
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock("expo/fetch", () => ({ fetch: mock.request }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: mock.get,
  setItemAsync: mock.set,
  deleteItemAsync: mock.remove,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
}));
vi.mock("react", () => ({
  useState: () => [
    mock.state,
    (value: unknown) => {
      mock.state = value;
    },
  ],
  useEffect: (run: () => (() => void) | undefined, deps: unknown[]) => {
    if (deps.every((value, i) => value === mock.deps[i])) return;
    mock.cleanup?.();
    mock.deps = deps;
    mock.cleanup = run();
  },
}));

function show(operatorId?: string, origin = cloud, isForeground = true) {
  // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effects above.
  return useReplayChoice(origin, operatorId, isForeground);
}

afterEach(() => {
  mock.cleanup?.();
  mock.cleanup = undefined;
  mock.state = null;
  mock.deps = [];
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test("replay needs the operator's own permission and stops on withdrawal", async () => {
  vi.stubGlobal("__DEV__", false);
  mock.request.mockImplementation(async () => Response.json({ analytics: project }));
  mock.get.mockResolvedValueOnce(null).mockResolvedValueOnce("allow");
  mock.set.mockResolvedValue(undefined);
  expect(show()).toBeNull();
  expect(mock.request).not.toHaveBeenCalled();
  expect(show("anna")).toBeNull();
  await vi.waitFor(() => expect(mock.state).not.toBeNull());
  const prompt = show("anna");
  expect(prompt).toMatchObject({ choice: "ask", project: null });
  prompt?.choose("allow");
  expect(show("anna")?.project).toEqual({ ...project, operatorId: "anna" });
  expect(mock.set).toHaveBeenCalledWith("dinghy.replay.v1.anna", "allow", expect.anything());
  expect(show("bob")).toBeNull();
  await vi.waitFor(() => expect(mock.state).not.toBeNull());
  const saved = show("bob");
  expect(saved?.project?.operatorId).toBe("bob");
  saved?.choose("decline");
  expect(show("bob")?.project).toBeNull();
  expect(mock.set).toHaveBeenCalledWith("dinghy.replay.v1.bob", "decline", expect.anything());
  expect(show("bob", "https://chat.example.org")).toBeNull();
  expect(mock.request).toHaveBeenCalledTimes(2);
});

test("a sign-out cancels a late grant and development builds never load settings", async () => {
  vi.stubGlobal("__DEV__", true);
  expect(show("developer")).toBeNull();
  expect(mock.request).not.toHaveBeenCalled();
  vi.stubGlobal("__DEV__", false);
  mock.request.mockResolvedValue(Response.json({ analytics: project }));
  const saved = Promise.withResolvers<string>();
  mock.get.mockReturnValue(saved.promise);
  show("anna");
  await vi.waitFor(() => expect(mock.get).toHaveBeenCalledOnce());
  show();
  saved.resolve("allow");
  await saved.promise;
  expect(mock.state).toBeNull();
});

test("returning to the app retries a failed lookup and keeps an active recording", async () => {
  vi.stubGlobal("__DEV__", false);
  mock.request
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ analytics: project }));
  mock.get.mockResolvedValueOnce("allow");
  expect(show("anna")).toBeNull();
  await Promise.resolve();
  expect(show("anna", cloud, false)).toBeNull();
  expect(show("anna")).toBeNull();
  await vi.waitFor(() => expect(mock.state).not.toBeNull());
  const active = show("anna")?.project;
  expect(active?.operatorId).toBe("anna");
  show("anna", cloud, false);
  expect(show("anna")?.project).toBe(active);
  expect(mock.request).toHaveBeenCalledTimes(2);
});
