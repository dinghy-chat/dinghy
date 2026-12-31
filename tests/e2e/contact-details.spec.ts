import { expect, test } from "@playwright/test";
import { visitor } from "../../apps/server/src/db/schema.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signedIn } from "./links.ts";

const ATTRIBUTES = {
  plan: "Business, billed yearly with 12 seats",
  company: "Brightline Studios",
  seats: 12,
  orgId: "org_8f2k1c9d4e7a6b3f5d",
  createdAt: "2025-02-03",
  adminPage: "https://app.example.com/admin/organizations/org_8f2k1c9d4e7a6b3f5d",
  mailboxCount: 4,
  domainCount: 2,
  trialEndsAt: "2025-02-17",
  lastInvoiceAt: "2026-12-01",
  storageUsedBytes: 734003200,
  apiKeysCreated: 0,
  billingCountry: "France",
  subscriptionStatus: "active",
  subscriptionPlanName: "Business yearly",
  billingPage: "https://app.example.com/admin/billing/cus_9d3e5f7a1b2c4d6e8f",
  signupSource: "newsletter",
  isVerified: true,
  teamRole: "owner",
  openTickets: 1,
  lastLoginAt: "2026-12-30",
  integrationsEnabled: "calendar, webhooks, zapier, api",
  monthlyMessagesSent: 18422,
  referredBy: "maxime",
};

test("a contact with many details shows the first ones, and all of them on request", async ({
  browser,
}) => {
  const server = await startE2EServer({});
  try {
    await server.createOperator("owner@example.com");
    await server.seedConversations(1, "Maya");
    await server.owner.update(visitor).set({
      userId: "user_2f9a7c1e8b5d4036",
      email: "maya@brightline.example",
      device: "Chrome on macOS",
      locale: "en",
      country: "FR",
      timeZone: "Europe/Paris",
      attributes: ATTRIBUTES,
      pageContext: { cartItems: 3 },
    });
    const page = await signedIn(browser, server, "owner@example.com");
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.getByRole("button", { name: /Maya message/ }).click();
    const details = page.locator(".visitor-panel").getByRole("region", { name: "Details" });
    const names = details.locator("dt");
    const first = ["User ID", "adminPage", "apiKeysCreated", "billingCountry", "billingPage"];
    await expect(names).toHaveText([...first, "company", "createdAt", "domainCount"]);
    await expect(details.getByRole("button", { name: "Copy the User ID" })).toBeVisible();
    // The note about unverified details waits for the first of them.
    await expect(details.getByText("Details in italics come from the page.")).toHaveCount(0);

    await details.getByRole("button", { name: "Show all 26" }).click();
    await expect(names).toHaveCount(26);
    await expect(names.last()).toHaveText("cartItems");
    await names.last().scrollIntoViewIfNeeded();
    await expect(page.locator(".panel-head")).toBeInViewport({ ratio: 1 });

    await page.reload();
    await expect(names).toHaveCount(26);
    await details.getByRole("button", { name: "Show fewer" }).click();
    await expect(names).toHaveCount(8);

    // A pinned detail follows the user ID for the whole team, and no longer needs Show all.
    await details.getByRole("button", { name: "Show all 26" }).click();
    await details.getByText("plan", { exact: true }).hover();
    await details.getByRole("button", { name: "Pin plan for the team" }).click();
    await expect(names.nth(1)).toHaveText("plan");
    await details.getByRole("button", { name: "Show fewer" }).click();
    await server.createOperator("teammate@example.com");
    const teammate = await signedIn(browser, server, "teammate@example.com");
    await teammate.setViewportSize({ width: 1400, height: 900 });
    await teammate.getByRole("button", { name: /Maya message/ }).click();
    const theirs = teammate.locator(".visitor-panel").getByRole("region", { name: "Details" });
    await expect(theirs.locator("dt").nth(1)).toHaveText("plan");

    // A teammate's change shows here without a reload.
    await theirs.getByRole("button", { name: "Unpin plan for the team" }).click();
    await expect(names.nth(1)).toHaveText("adminPage");
    await teammate.context().close();
    await page.context().close();
  } finally {
    await server.stop();
  }
});
