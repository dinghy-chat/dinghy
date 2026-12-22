import { expect, test } from "vitest";
import { ALL_OPEN, filterAddress, filterInAddress, isFiltered } from "./inbox-filters.tsx";

const INBOX = "https://chat.example/inbox?conversation=1";

test("the longest wait order stays in the address, for an open list with no queue", () => {
  const byWait = { ...ALL_OPEN, sort: "wait" as const };
  const address = filterAddress(byWait, INBOX);
  expect(address).toBe("/inbox?conversation=1&sort=wait");
  expect(filterInAddress(address.slice(address.indexOf("?")))).toEqual(byWait);
  expect(isFiltered(byWait)).toBe(true);
  expect(filterAddress(ALL_OPEN, `https://chat.example${address}`)).toBe("/inbox?conversation=1");
  // A queue has its own order, and a closed conversation does not wait.
  expect(filterInAddress("?queue=waiting&sort=wait").sort).toBe("activity");
  expect(filterInAddress("?view=closed&sort=wait").sort).toBe("activity");
});
