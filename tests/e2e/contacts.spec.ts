import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signedIn } from "./links.ts";

test("Contacts keeps the list on return and downloads only the search results", async ({
  browser,
}) => {
  const server = await startE2EServer({});
  try {
    await server.createOperator("owner@example.com");
    await server.seedConversations(51, "Maya");
    await server.seedConversations(1, "Other");
    const page = await signedIn(browser, server, "owner@example.com");
    await page
      .getByRole("navigation", { name: "Main menu" })
      .getByRole("button", { name: "Contacts", exact: true })
      .click();
    const search = page.getByRole("searchbox", { name: "Search contacts" });
    await expect(page.getByRole("link", { name: "Export 52 matches" })).toBeVisible();
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 800 });
    const directory = page.locator(".contacts-home .page");
    expect(await directory.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const company = page.getByRole("textbox", { name: "Company contains" });
    await company.fill("Brightline");
    await company.press("Escape");
    await expect(page.getByText("0 matches", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove filter, Company contains Brightline" }).click();
    await expect(page.getByRole("link", { name: "Export 52 matches" })).toBeVisible();
    if (desktop) await page.setViewportSize(desktop);
    await search.fill("maya");
    await page.getByRole("button", { name: /^Sort contacts/ }).click();
    await page.getByRole("option", { name: "First seen" }).click();
    await expect(page.getByRole("link", { name: "Export 51 matches" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Export all 52 who chatted" })).toBeVisible();
    await page.getByRole("button", { name: "Load more" }).click();
    const rows = page.locator("table.contacts tbody tr");
    await expect(rows).toHaveCount(51);
    // The empty company cell opens the same contact as the name.
    const empty = rows.last().getByRole("cell").nth(1);
    await empty.scrollIntoViewIfNeeded();
    const cell = await empty.boundingBox();
    if (!cell) throw new Error("Missing company cell");
    await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);
    await expect(page.getByRole("button", { name: "Send a message" })).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue("maya");
    await expect(page.getByRole("button", { name: /^Sort contacts First seen/ })).toBeVisible();
    await expect(rows).toHaveCount(51);
    await expect(rows.last()).toBeInViewport();

    await search.fill("maya-50");
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole("button").press("Enter");
    await page
      .locator(".contact-page")
      .getByRole("button", { name: "Contacts", exact: true })
      .click();
    await expect(search).toHaveValue("maya-50");
    await expect(rows).toHaveCount(1);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export 1 match", exact: true }).click();
    const csv = await readFile(await (await download).path(), "utf8");
    expect(csv.trim().split("\r\n")).toEqual([
      expect.stringContaining("user_id"),
      expect.stringContaining("Maya-50"),
    ]);
    await page.context().close();
  } finally {
    await server.stop();
  }
});
