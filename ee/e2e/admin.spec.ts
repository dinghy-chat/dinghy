// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { cloudDay, operator, session, subscription } from "../../apps/server/src/db/schema.ts";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { createWorkspace } from "../../apps/server/src/workspaces.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { addOperator } from "../../apps/server/test/operators.ts";
import { signInOn } from "../../tests/e2e/links.ts";

test("the operator who runs Dinghy Cloud lands on its page, inside the app", async ({ page }) => {
  const email = "founder@example.com";
  let adminId = "";
  const server = await startE2EServer(
    {},
    {
      async cloud({ db, owner }) {
        const team = await createWorkspace(db, "Dinghy", []);
        adminId = (await addOperator({ owner, email, workspaceId: team.id })).id;
        const customer = await createWorkspace(db, `East Pier ${"x".repeat(90)}`, []);
        await createWorkspace(db, "Harbor Coffee", [], { active: false });
        await owner.insert(subscription).values({
          workspaceId: customer.id,
          plan: "plus",
          paidAt: new Date(Date.now() - 3 * DAY_MS),
          stripeCustomerId: "cus_pier",
          status: "active",
        });
        await owner.insert(cloudDay).values(
          [1, 10, 95].map((days) => {
            const sampledAt = new Date(Date.now() - days * DAY_MS);
            return {
              sampledAt,
              day: sampledAt.toISOString().slice(0, 10),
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
            };
          }),
        );
        return { signup: "early", adminId };
      },
    },
  );
  try {
    const menu = page.getByRole("navigation", { name: "Main menu" });
    const cloud = menu.getByRole("button", { name: "Cloud", exact: true });
    const inbox = menu.getByRole("button", { name: "Inbox", exact: true });
    // Before the second step there is no page, and its address opens the Inbox.
    await signInOn(page, server, email);
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await expect(cloud).toHaveCount(0);
    await page.goto(`${server.apiOrigin}/cloud`);
    await expect(inbox).toHaveAttribute("aria-current", "page");

    await server.owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, adminId));
    await server.owner
      .update(session)
      .set({ twoFactorAt: new Date() })
      .where(eq(session.userId, adminId));
    await page.goto(server.apiOrigin);
    await expect(page.getByRole("heading", { name: "Dinghy Cloud" })).toBeVisible();
    await expect(cloud).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(/\/cloud\?workspace=/);

    // The other pages are one click away, and the Inbox keeps its own address on a reload.
    await inbox.click();
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await page.reload();
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await cloud.click();

    const stat = (name: string) =>
      page.getByRole("article").filter({ has: page.getByRole("heading", { name }) });
    await expect(stat("Monthly revenue")).toContainText("$19");
    await expect(stat("Monthly revenue")).toContainText("No change since");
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

    await page.getByRole("button", { name: "1 signup has not paid" }).click();
    await expect(page).toHaveURL(/\/cloud\/customers\?/);
    await expect(page.getByText("Harbor Coffee")).toBeVisible();
    await expect(page.getByText("East Pier")).toBeHidden();
    await page.getByRole("radio", { name: /^All/ }).check();
    await expect(page.getByText("East Pier")).toBeVisible();
    await page.getByRole("searchbox", { name: "Find a customer" }).fill("harbor");
    await expect(page.getByText("East Pier")).toBeHidden();

    await page.getByRole("radio", { name: "Revenue" }).check();
    const chart = page.getByRole("slider", { name: "Monthly revenue" });
    await chart.press("Home");
    await expect(chart).toHaveAttribute("aria-valuetext", /: \$0, Plus \$0$/);
    await chart.press("End");
    await expect(chart).toHaveAttribute("aria-valuetext", /: \$19, Plus \$19$/);
    // Over the 7 days chosen before, the customer started on the middle one.
    const { width, height } = (await chart.boundingBox()) ?? { width: 0, height: 0 };
    await chart.hover({ position: { x: (width * 3.5) / 7, y: height / 2 } });
    await expect(chart).toContainText("+$19 East Pier");
    await page.getByText("Show each change").click();
    const started = page.getByRole("table", { name: "Started and stopped paying" });
    await expect(started.getByRole("row", { name: /^East Pier .* Plus \+\$19$/ })).toBeVisible();
    const plans = page.getByRole("table", { name: "By plan" });
    await expect(plans.getByRole("row", { name: "Plus $19/month 1 $19" })).toBeVisible();
    await expect(plans.getByRole("row", { name: "Total 1 $19" })).toBeVisible();
    await page.reload();
    await expect(plans).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of ["Overview", "Customers", "Growth", "Revenue", "Support", "Service health"]) {
      await page.getByRole("radio", { name: tab }).check();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  } finally {
    await server.stop();
  }
});
