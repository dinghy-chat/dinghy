// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { cloudDay, operator, session, subscription } from "../../apps/server/src/db/schema.ts";
import { DAY_MS } from "../../apps/server/src/time.ts";
import { createWorkspace } from "../../apps/server/src/workspaces.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { addOperator } from "../../apps/server/test/operators.ts";
import { signInOn } from "../../tests/e2e/links.ts";

test("the designated operator can filter the Cloud dashboard after the second step", async ({
  page,
}) => {
  const email = "founder@example.com";
  let adminId = "";
  let customerId = "";
  const server = await startE2EServer(
    {},
    {
      async cloud({ db, owner }) {
        const team = await createWorkspace(db, "Dinghy", []);
        adminId = (await addOperator({ owner, email, workspaceId: team.id })).id;
        const customer = await createWorkspace(db, `East Pier ${"x".repeat(90)}`, []);
        customerId = customer.id;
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
    await signInOn(page, server, email);
    await page.getByRole("button", { name: "Your account" }).click();
    const dashboard = page.getByRole("menuitem", { name: "Cloud dashboard" });
    await expect(dashboard).toHaveCount(0);
    await server.owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, adminId));
    await server.owner
      .update(session)
      .set({ twoFactorAt: new Date() })
      .where(eq(session.userId, adminId));
    await page.reload();
    await page.getByRole("button", { name: "Your account" }).click();
    await dashboard.click();
    await expect(page.getByRole("heading", { name: "Dinghy Cloud" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Dashboard" });
    const checkWidth = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    };
    await checkWidth();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkWidth();
    const price = page.getByRole("slider", { name: "Monthly list price by day" });
    await expect(price).toHaveAttribute("aria-valuetext", "Now: $19");
    await page.getByText("Daily values", { exact: true }).click();
    const samples = page.getByRole("table").getByRole("rowheader");
    await expect(samples).toHaveCount(2);
    await price.press("Home");
    await expect(price).toHaveAttribute("aria-valuetext", /: \$19$/);
    await price.press("ArrowRight");
    await expect(price).toHaveAttribute("aria-valuetext", /No sample/);
    await price.press("Escape");
    await page.getByRole("radio", { name: "7 days" }).check();
    await expect(page.getByRole("radio", { name: "7 days" })).toBeChecked();
    await expect(price.locator('[data-value="$19"]')).toHaveCount(2);
    await expect(samples).toHaveCount(1);
    const eastPier = page.getByRole("link", { name: /East Pier/ });
    await expect(eastPier).toHaveAttribute("href", `#workspace-${customerId}`);
    await eastPier.click();
    await expect(nav.getByRole("link", { name: /Customers/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("link", { name: /Stripe customer/ })).toHaveAttribute(
      "href",
      "https://dashboard.stripe.com/customers/cus_pier",
    );
    await checkWidth();
    const customers = page.locator("#customers");
    await expect(customers.getByText("Harbor Coffee")).toBeVisible();
    await page.getByRole("button", { name: /Needs attention/ }).click();
    await expect(customers.getByText("Harbor Coffee")).toBeHidden();
    const status = customers.locator("summary").getByText("Setup incomplete");
    await expect(status).toBeVisible();
    expect(await status.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("searchbox").fill("absent");
    await expect(customers.getByText("East Pier")).toBeHidden();
    await page.goBack();
    await expect(price).toBeVisible();
    await page.getByRole("link", { name: /East Pier/ }).click();
    await expect(page.getByRole("searchbox")).toHaveValue("");
    await expect(customers.getByText("East Pier")).toBeVisible();
    for (const section of ["Growth", "Support", "Service", "Revenue"]) {
      await nav.getByRole("link", { name: new RegExp(section) }).click();
      await expect(page.getByRole("heading", { name: section, exact: true })).toBeVisible();
      await checkWidth();
    }
    await page.getByLabel("Net payout").fill("87.50");
    await page.getByLabel("Hosting and other expenses").fill("15");
    await expect(page.getByText("Net cash flow · $72.50")).toBeVisible();
    await checkWidth();
  } finally {
    await server.stop();
  }
});
