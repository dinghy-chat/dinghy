import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openWidget, say, visitor } from "./chat.ts";
import { picture } from "./screenshots.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` },
  });
});

test.afterAll(async () => {
  await server.stop();
});

test("a visitor finds a help article, reads it, and goes back to the chat for a reply", async ({
  browser,
}) => {
  const early = await (await browser.newContext()).newPage();
  await openWidget(early, server);
  await expect(early.getByRole("button", { name: "Help articles" })).toHaveCount(0);

  await server.publishArticle(
    "How to get a refund",
    "Open **Billing** within 30 days:\n\n1. Choose the invoice.\n2. Choose **Refund**.",
  );
  await server.publishArticle("Invite your team", "Open Settings, then Team.");
  // A new visitor, as a browser keeps the widget's settings for some minutes.
  const page = await visitor(browser, server, "/plain", "Hello");
  await page.locator(".head").getByRole("button", { name: "Help articles" }).click();
  const help = page.getByRole("region", { name: "Help articles" });
  const search = help.getByRole("searchbox", { name: "Search articles" });
  await expect(search).toBeFocused();
  await expect(help.locator(".topic")).toHaveText(["How to get a refund", "Invite your team"]);
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeHidden();
  await picture(page, "help-list");

  await search.fill("nothing like it");
  await expect(help.getByText("No articles found.")).toBeVisible();
  await search.fill("team");
  await expect(help.locator(".topic")).toHaveText(["Invite your team"]);
  await search.fill("refunds");
  await help.getByRole("button", { name: "How to get a refund" }).click();
  await expect(help.getByRole("heading", { name: "How to get a refund" })).toBeVisible();
  await expect(help.getByRole("listitem")).toHaveCount(2);

  // A reply under the article is not read until the visitor goes back to it.
  await server.reply("How can we help?");
  await picture(page, "help-article");
  await help.getByRole("button", { name: "New reply" }).click();
  await expect(page.getByText("How can we help?")).toBeVisible();
  await expect(help).toHaveCount(0);

  await page.locator(".head").getByRole("button", { name: "Help articles" }).click();
  await help.getByRole("button", { name: "Invite your team" }).click();
  await page.keyboard.press("Escape");
  await expect(help.locator(".topic")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
});

test("a visitor rates a closed chat once, and the answer stays after a reload", async ({
  browser,
}) => {
  await server.setWidgetSettings({ rating: true });
  const page = await visitor(browser, server, "/plain", "Do you ship to Spain?");
  await server.setLatestStatus("closed");
  // Nobody answered, so there is nothing to rate.
  await expect(page.getByText("This conversation is closed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Good" })).toHaveCount(0);

  await say(page, "Hello?");
  await server.reply("Yes, in two days.");
  await server.setLatestStatus("closed");
  await expect(page.getByRole("group", { name: "How was this conversation?" })).toBeVisible();
  await picture(page, "rate-chat");
  await page.getByRole("button", { name: "Good" }).click();
  await expect(page.getByText("Thanks for your rating.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Good" })).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page.getByText("Thanks for your rating.")).toBeVisible();

  // The answer in the chat before does not count for a new question that nobody answered.
  await say(page, "And to Portugal?");
  await server.setLatestStatus("closed");
  await expect(page.getByText("This conversation is closed.")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Good" })).toHaveCount(0);
});
