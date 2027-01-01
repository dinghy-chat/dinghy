// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { cloudDay, operator, session, subscription } from "../../apps/server/src/db/schema.ts";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { createWorkspace } from "../../apps/server/src/workspaces.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { addOperator } from "../../apps/server/test/operators.ts";
import { signInOn } from "../../tests/e2e/links.ts";
import {
  invoiceLine,
  listedSubscription,
  paidInvoice,
  refundOf,
} from "../server/test/fake-account.ts";
import { LARGER_PRICES, STRIPE_PRICE_ID, startFakeStripe } from "../server/test/fake-stripe.ts";

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

test("the operator who runs Dinghy Cloud opens its page from their own menu", async ({ page }) => {
  const email = "founder@example.com";
  let adminId = "";
  let customerId = "";
  const stripe = await startFakeStripe();
  const deleted = paidInvoice("sub_deleted", daysAgo(5), invoiceLine(STRIPE_PRICE_ID, 900));
  stripe.account.refunds.push(refundOf(deleted, daysAgo(1), { amount: 400 }));
  stripe.account.invoices.push(
    deleted,
    paidInvoice("sub_pier", daysAgo(3), invoiceLine(LARGER_PRICES.plus, 1900)),
    paidInvoice("sub_free", daysAgo(2), invoiceLine(STRIPE_PRICE_ID, 900, { discount: 900 })),
  );
  stripe.account.subscriptions.push(
    listedSubscription("sub_deleted", { status: "canceled", endedAt: daysAgo(1) }),
    listedSubscription("sub_pier"),
    listedSubscription("sub_free"),
  );
  const server = await startE2EServer(
    {},
    {
      async cloud({ db, owner }) {
        const team = await createWorkspace(db, "Dinghy", []);
        adminId = (await addOperator({ owner, email, workspaceId: team.id })).id;
        const customer = await createWorkspace(db, `East Pier ${"x".repeat(90)}`, []);
        customerId = (
          await addOperator({
            owner,
            email: "maya@pier.example",
            name: "Maya Chen",
            workspaceId: customer.id,
          })
        ).id;
        const free = await createWorkspace(db, "Quay Books", []);
        await createWorkspace(db, "Harbor Coffee", [], { active: false });
        await owner.insert(subscription).values([
          {
            workspaceId: customer.id,
            plan: "plus",
            activatedAt: daysAgo(3),
            firstPaidAt: daysAgo(3),
            stripeCustomerId: "cus_pier",
            status: "active",
          },
          {
            workspaceId: free.id,
            plan: "cloud",
            activatedAt: daysAgo(2),
            firstPaidAt: daysAgo(2),
            stripeCustomerId: "cus_free",
            status: "active",
          },
        ]);
        await owner.insert(cloudDay).values(
          [1, 10, 95].map((days) => ({
            sampledAt: daysAgo(days),
            day: daysAgo(days).toISOString().slice(0, 10),
            subscriptions: 1,
            listUsd: 19,
            atRiskUsd: 0,
            endingUsd: 0,
            installed: 0,
            chatting: 0,
            replying: 0,
            chats: 0,
            waiting: 0,
            lostWidgets: 0,
          })),
        );
        const planChanges = { prices: LARGER_PRICES, portalId: "bpc_plans" };
        return {
          signup: "early",
          adminId,
          billing: { ...stripe.billing, planChanges },
          analytics: { key: "phc_test", host: "https://eu.i.posthog.com" },
        };
      },
    },
  );
  try {
    let loadedPostHog = false;
    await page.route("**/assets/posthog.js", (route) => {
      loadedPostHog = true;
      return route.abort();
    });
    const menu = page.getByRole("navigation", { name: "Main menu" });
    const inbox = menu.getByRole("button", { name: "Inbox", exact: true });
    const account = page.getByRole("button", { name: /^Your account/ });
    const admin = page.getByRole("menuitem", { name: "Admin", exact: true });
    const title = page.getByRole("heading", { name: "Dinghy Cloud" });
    // Before the second step there is no page, and its address opens the Inbox.
    await signInOn(page, server, email);
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await account.click();
    await expect(page.getByRole("menuitem", { name: "Profile" })).toBeVisible();
    await expect(admin).toHaveCount(0);
    await page.goto(`${server.apiOrigin}/cloud`);
    await expect(inbox).toHaveAttribute("aria-current", "page");

    await server.owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, adminId));
    await server.owner
      .update(session)
      .set({ twoFactorAt: new Date() })
      .where(eq(session.userId, adminId));
    // The app still opens on the Inbox, and the main menu has no item for the page.
    await page.goto(server.apiOrigin);
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await expect(menu.getByRole("button", { name: /Cloud|Admin/ })).toHaveCount(0);
    await account.click();
    await admin.click();
    await expect(title).toBeVisible();
    await expect(page).toHaveURL(/\/cloud\?workspace=/);
    await expect(inbox).toBeVisible();
    await page.reload();
    await expect(title).toBeVisible();

    const stat = (name: string) =>
      page.getByRole("article").filter({ has: page.getByRole("heading", { name }) });
    await expect(stat("Monthly revenue").getByText("$19", { exact: true }).first()).toBeVisible();
    await expect(stat("Monthly revenue")).toContainText("↑ $19");
    await expect(stat("Paying customers")).toContainText("1 customer pays $0 after a discount");
    await page.getByText("Show daily counts").click();
    const days = page.getByRole("table", { name: "Daily counts" }).getByRole("rowheader");
    await expect(days).toHaveCount(2);
    await page.getByRole("radio", { name: "7 days" }).check();
    await expect(days).toHaveCount(1);

    const eastPier = page.getByRole("group").filter({ hasText: "East Pier" });
    await expect(eastPier).toContainText("Widget not installed");
    await eastPier.getByText("East Pier").click();
    await expect(eastPier.getByRole("link", { name: "Open in Stripe" })).toHaveAttribute(
      "href",
      "https://dashboard.stripe.com/customers/cus_pier",
    );

    await page.getByRole("button", { name: "1 signup has not started" }).click();
    await expect(page).toHaveURL(/\/cloud\/customers\?/);
    await expect(page.getByText("Harbor Coffee")).toBeVisible();
    await expect(page.getByText("East Pier")).toBeHidden();
    await page.getByRole("radio", { name: /^All/ }).check();
    await expect(page.getByText("East Pier")).toBeVisible();
    await expect(page.getByText("Cloud, $0 a month")).toBeVisible();
    await page.getByRole("searchbox", { name: "Find a customer" }).fill("harbor");
    await expect(page.getByText("East Pier")).toBeHidden();

    // The link that PostHog shows beside a person's replay.
    await page.goto(`${server.apiOrigin}/cloud/${customerId}`);
    await expect(page.getByRole("link", { name: "maya@pier.example" })).toHaveAttribute(
      "href",
      "mailto:maya@pier.example",
    );
    await expect(page.getByText("East Pier")).toBeVisible();
    await expect(page.getByText("Harbor Coffee")).toBeHidden();
    // The report's own choices start over after the load.
    await page.getByRole("radio", { name: "Revenue" }).check();
    await page.getByRole("radio", { name: "7 days" }).check();
    const chart = page.getByRole("slider", { name: "Monthly revenue" });
    await chart.press("Home");
    await expect(chart).toHaveAttribute("aria-valuetext", /: \$0, Cloud \$0, Plus \$0$/);
    await chart.press("End");
    await expect(chart).toHaveAttribute("aria-valuetext", /: \$19, Cloud \$0, Plus \$19$/);
    // Over the 7 days chosen before, the customer started on the middle one.
    const { width, height } = (await chart.boundingBox()) ?? { width: 0, height: 0 };
    await chart.hover({ position: { x: (width * 3.5) / 7, y: height / 2 } });
    await expect(chart).toContainText("$28");
    await expect(chart).toContainText("+$19 East Pier");
    await page.getByText("Show each change").click();
    const changes = page.getByRole("table", { name: "Monthly revenue gained and lost" });
    await expect(changes.getByRole("row", { name: /^East Pier .* Plus \+\$19$/ })).toBeVisible();
    await expect(
      changes.getByRole("row", { name: /^Deleted workspace .* Cloud −\$9$/ }),
    ).toBeVisible();
    const plans = page.getByRole("table", { name: "By plan" });
    await expect(plans.getByRole("row", { name: "Cloud $9/month 1 $0" })).toBeVisible();
    await expect(plans.getByRole("row", { name: "Plus $19/month 1 $19" })).toBeVisible();
    await expect(plans.getByRole("row", { name: "Total 2 $19" })).toBeVisible();
    await expect(stat("Money received").getByText("$24", { exact: true })).toBeVisible();
    await expect(stat("Money received")).toContainText("After $4 in refunds");
    await page.reload();
    await expect(plans).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of ["Overview", "Customers", "Growth", "Revenue", "Support", "Service health"]) {
      await page.getByRole("radio", { name: tab }).check();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }

    // Without Stripe there are no amounts, and the customers still show.
    await stripe.stop();
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByRole("radio", { name: "Overview" }).check();
    await expect(stat("Monthly revenue")).toContainText("Stripe did not answer");
    await expect(stat("Monthly revenue")).not.toContainText("$");
    await expect(stat("Paying customers")).toContainText("2");
    expect(loadedPostHog).toBe(false);
    expect(await page.evaluate(() => document.cookie)).toContain("dinghy_analytics=0");
    await page.getByRole("radio", { name: "Revenue" }).check();
    await expect(plans.getByRole("row", { name: "Total 2 —" })).toBeVisible();
  } finally {
    await server.stop();
    await stripe.stop();
  }
});
