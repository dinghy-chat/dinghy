import { expect, test, vi } from "vitest";
import type { Me } from "./types";
import { waitingInAll } from "./use-inbox";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const accountIn = (...ids: string[]) =>
  ids.map((id) => ({ workspaceId: id, name: id })) as Me["workspaces"];

test("the icon counts no workspace that the operator left, also when the counts are old", () => {
  // The last counts that loaded. The open workspace's own count is newer.
  const counts = { support: 1, sales: 3, billing: 5 };
  const waiting = (...ids: string[]) => waitingInAll(accountIn(...ids), "support", 2, counts).total;
  expect(waiting("support", "sales", "billing")).toBe(10);
  expect(waiting("support", "sales")).toBe(5);
  expect(waiting("support")).toBe(2);
  // A workspace that the operator just joined has no count yet.
  expect(waiting("support", "new")).toBe(2);
});

test("an empty queue explains the icon with the count and the workspace that needs a reply", () => {
  const account = accountIn("Shipmail", "Sales", "Support");
  const counts = { Shipmail: 4, Sales: 3, Support: 0, former: 1 };
  expect(waitingInAll(account, "Shipmail", 0, counts)).toEqual({
    total: 3,
    elsewhere: "3 waiting in Sales",
  });
  expect(waitingInAll(account, "Shipmail", 2, { ...counts, Support: 1 })).toEqual({
    total: 6,
    elsewhere: "4 waiting in other workspaces",
  });
  expect(waitingInAll(account, "Shipmail", 0, { ...counts, Sales: 0 })).toEqual({
    total: 0,
    elsewhere: null,
  });
});
