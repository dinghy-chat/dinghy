import { expect, test } from "vitest";
import { isCampaignChange } from "./live.ts";

test("campaigns load again for their own changes, and not for each chat message", () => {
  expect(isCampaignChange("campaign.updated")).toBe(true);
  expect(isCampaignChange("outbound_message.replied")).toBe(true);
  // A save of the settings for every campaign.
  expect(isCampaignChange("workspace.changed")).toBe(true);
  expect(isCampaignChange("message.created")).toBe(false);
  expect(isCampaignChange("conversation.closed")).toBe(false);
});
