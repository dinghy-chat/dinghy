// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "vitest";
import { teamUpgrade } from "./plans.tsx";

test("a full team gets a plan with space for one more teammate or a way to contact Dinghy", () => {
  expect(teamUpgrade(5).hint).toContain("15 teammates");
  expect(teamUpgrade(15).hint).toContain("50 teammates");
  expect(teamUpgrade(49).contact).toBeUndefined();
  expect(teamUpgrade(50).contact).toBe("hello@dinghy.chat");
});
