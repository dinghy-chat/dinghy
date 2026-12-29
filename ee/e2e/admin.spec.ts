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
          [1, 10].map((days) => {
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
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".chart").first().locator("i:not([hidden])")).toHaveCount(2);
    await page.getByLabel("Trend period").selectOption("7");
    await expect(page.locator(".chart").first().locator("i:not([hidden])")).toHaveCount(1);
    await expect(page.getByText("Harbor Coffee")).toBeVisible();
    await page.getByRole("button", { name: /Needs attention/ }).click();
    await expect(page.getByText("Harbor Coffee")).toBeHidden();
    const status = page.locator(".reason").filter({ hasText: "Setup incomplete" });
    expect(await status.evaluate((el) => el.clientWidth)).toBeGreaterThan(100);
    await page.getByText("East Pier").click();
    await expect(page.getByRole("link", { name: /Stripe customer/ })).toHaveAttribute(
      "href",
      "https://dashboard.stripe.com/customers/cus_pier",
    );
    await page.getByRole("searchbox").fill("absent");
    await expect(page.getByText("East Pier")).toBeHidden();
    await page.getByLabel("Net payout").fill("87.50");
    await page.getByLabel("Hosting and other expenses").fill("15");
    await expect(page.getByText("Net cash flow · $72.50")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await server.stop();
  }
});
