import { afterEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { type PushStatus, registerForPush } from "./notifications";
import { render, resetHooks } from "./test-hooks";
import { usePush } from "./use-push";

vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: vi.fn() }) } }));
vi.mock("./notifications", () => ({ registerForPush: vi.fn() }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
afterEach(resetHooks);

test("a late permission check cannot unregister alerts for the new workspace", async () => {
  const late = Promise.withResolvers<PushStatus>();
  const first = { refresh: () => late.promise, dispose: vi.fn(), unregister: vi.fn() };
  const next = {
    refresh: vi.fn(async () => "enabled" as const),
    dispose: vi.fn(),
    unregister: vi.fn(),
  };
  vi.mocked(registerForPush)
    .mockResolvedValueOnce({ registration: first, status: "enabled" })
    .mockResolvedValueOnce({ registration: next, status: "enabled" });
  const scope = { current: "first" };
  const handleFailure = vi.fn();
  const api = {} as DinghyApi;
  const show = () => render(() => usePush(api, scope.current, scope, handleFailure));
  show();
  await Promise.resolve();
  const check = show().syncPush(false);
  scope.current = "next";
  show();
  await Promise.resolve();
  late.resolve("denied");
  await check;
  expect(first.dispose).toHaveBeenCalledOnce();
  expect(next.unregister).not.toHaveBeenCalled();
  await show().syncPush(false);
  expect(next.refresh).toHaveBeenCalledOnce();
  show().disposePush();
  expect(next.dispose).toHaveBeenCalledOnce();
});
