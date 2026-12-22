import { expect, test, vi } from "vitest";
import type { Me } from "./types";
import { waitingInAll } from "./use-inbox";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const accountIn = (...ids: string[]) =>
  ids.map((id) => ({ workspaceId: id, name: id })) as Me["workspaces"];

test("the icon counts no workspace that the operator left, also when the counts are old", () => {
  // The last counts that loaded. The open workspace's own count is newer.
  const counts = { support: 1, sales: 3, billing: 5 };
  const waiting = (...ids: string[]) => waitingInAll(accountIn(...ids), "support", 2, counts);
  expect(waiting("support", "sales", "billing")).toBe(10);
  expect(waiting("support", "sales")).toBe(5);
  expect(waiting("support")).toBe(2);
  // A workspace that the operator just joined has no count yet.
  expect(waiting("support", "new")).toBe(2);
});
