import { expect, test } from "vitest";
import { LIVE_TTL_MS } from "../../server/src/live-visitors.ts";
import { t } from "./text.ts";

test("the Visitors page explains when a tab closes or stops sending updates", () => {
  const timeout = `${LIVE_TTL_MS / 1000} seconds`;
  expect(t("liveTabsHelp")).toContain(timeout);
  expect(t("visitorsNoneHint")).toContain(timeout);
  expect(t("visitorsNoneHint")).toContain("as soon as it closes");
});
