import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, SNIPPET, visitor } from "./chat.ts";
import { signInOn } from "./links.ts";
import { openSettings } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const email = "owner@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({ "/plain": { html: SNIPPET } });
  await server.createOperator(email);
  await server.seedConversations(1, "controls");
});

test.afterAll(async () => {
  await server.stop();
});

test("confirming composed text leaves the label in the field until Enter", async ({ page }) => {
  await signInOn(page, server, email);
  await page.locator(".row", { hasText: "controls message 0" }).click();
  await page.getByRole("button", { name: "Labels", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Find or add a label" });
  await field.fill("配送");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(field).toHaveValue("配送");
  await field.press("Enter");
  await expect(page.getByRole("checkbox", { name: "配送" })).toBeChecked();
});

test("a failed refresh leaves an error beside the previous settings list", async ({ page }) => {
  await signInOn(page, server, email);
  await openSettings(page, "Labels");
  await page.getByRole("button", { name: "New label" }).click();
  await page.route("**/labels/usage", (route) => route.abort());
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Renewals");
  await dialog.getByRole("button", { name: "Add label" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".settings-page").getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "New label" })).toBeVisible();
});

test("a saved reply stays in view under the search box and a new slash starts over", async ({
  page,
}) => {
  const savedReplies = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    shortcut: `choice${i}`,
    body: `Choice number ${i}`,
    updatedAt: new Date().toISOString(),
  }));
  await page.route("**/saved-replies", (route) => route.fulfill({ json: { savedReplies } }));
  await signInOn(page, server, email);
  await page.locator(".row", { hasText: "controls message 0" }).click();
  await page.getByRole("button", { name: "Insert a saved reply" }).click();
  const search = page.getByRole("combobox", { name: "Search saved replies and help articles" });
  const selected = page.getByRole("option", { selected: true });
  await expect(
    page.getByRole("listbox", { name: "Saved replies" }).getByRole("option"),
  ).toHaveCount(8);
  await search.press("ArrowUp");
  await expect(selected).toContainText("/choice7");
  await expect(selected).toBeInViewport({ ratio: 1 });
  await search.press("ArrowDown");
  await expect(selected).toContainText("/choice0");
  expect(
    await selected.evaluate((row) => {
      const field = row.closest(".picker")?.querySelector("input");
      return field && row.getBoundingClientRect().top >= field.getBoundingClientRect().bottom;
    }),
  ).toBe(true);
  await search.press("Escape");
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.press("/");
  await reply.press("ArrowDown");
  await expect(selected).toContainText("/choice1");
  await reply.press("Escape");
  await reply.press("Backspace");
  await reply.press("/");
  await expect(selected).toContainText("/choice0");
});

test("campaign text and the date picker take their own keys", async ({ page }) => {
  await signInOn(page, server, email);
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  await page.getByRole("button", { name: "New campaign" }).click();
  const text = page.getByLabel("Text", { exact: true });
  await text.pressSequentially("?/");
  await expect(text).toHaveText("?/");
  await page.getByRole("radio", { name: "On a schedule" }).check();
  await page.getByLabel("Starts on", { exact: true }).fill("2028-04-01");
  await page.getByLabel("Ends on", { exact: true }).fill("2028-04-01");
  await page.getByRole("button", { name: "Ends on · Open picker" }).click();
  const popup = page.getByRole("dialog");
  await page.keyboard.press("ArrowLeft");
  const next = popup.getByRole("button", { name: "Next month" });
  await next.click();
  await expect(next).toBeFocused();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
});

test("Workspace shows a blocked visitor error even without an initial list", async ({ page }) => {
  await signInOn(page, server, email);
  await page.route("**/blocked-visitors?offset=0", (route) => route.abort());
  await openSettings(page, "Workspace");
  const row = page.locator(".page-row", { hasText: "Blocked visitors" });
  await expect(row.getByRole("alert")).toBeVisible();
});

test("an obsolete blocked page cannot interrupt a full refresh", async ({ page }) => {
  await signInOn(page, server, email);
  const oldPage = Promise.withResolvers<void>();
  const freshPage = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  let first = true;
  await page.route("**/blocked-visitors**", async (route) => {
    const request = route.request();
    if (request.method() === "DELETE") return route.fulfill({ json: { ok: true } });
    if (new URL(request.url()).searchParams.get("offset") !== "0") {
      await oldPage.promise;
      return route.abort();
    }
    const name = first ? "Before" : "After";
    if (!first) {
      refreshing.resolve();
      await freshPage.promise;
    }
    first = false;
    return route.fulfill({
      json: {
        hasMore: true,
        visitors: [
          {
            id: name,
            name,
            email: null,
            userId: null,
            blockedAt: new Date().toISOString(),
          },
        ],
      },
    });
  });
  await openSettings(page, "Workspace");
  const row = page.locator(".page-row", { hasText: "Blocked visitors" });
  const more = row.getByRole("button", { name: "Load more" });
  const pending = page.waitForRequest("**/blocked-visitors?offset=1");
  await more.click();
  await pending;
  await row.getByRole("button", { name: "Unblock" }).click();
  await refreshing.promise;
  await expect(more).toHaveCount(0);
  oldPage.resolve();
  freshPage.resolve();
  await expect(row).toContainText("After");
  await expect(row.getByRole("alert")).toHaveCount(0);
  await expect(more).toBeVisible();
});

test("each opening starts a new search and a saved view stays visible in its submenu", async ({
  page,
}) => {
  await signInOn(page, server, email);
  await page.evaluate(async () => {
    const me = await (await fetch("/v1/operator/me")).json();
    const views = Array.from({ length: 12 }, (_, i) => ({
      name: `View ${i}`,
      query: "?view=closed",
    }));
    localStorage.setItem(
      `dinghy.views.${me.id}.${me.workspaces[0].workspaceId}`,
      JSON.stringify(views),
    );
  });
  await page.reload();
  const views = page.getByRole("button", { name: "Views", exact: true });
  await views.click();
  const menu = page.getByRole("menu", { name: "Views", exact: true });
  await page.clock.setFixedTime(new Date());
  await menu.press("s");
  await expect(menu.locator(".item.active")).toHaveText("Snoozed");
  await menu.press("Escape");
  await views.click();
  await menu.press("t");
  await expect(menu.locator(".item.active")).toHaveText("Team waiting");
  await menu.press("End");
  await menu.press("ArrowRight");
  const submenu = page.getByRole("menu", { name: "Remove saved view" });
  await expect(submenu).toBeVisible();
  await menu.press("End");
  const last = submenu.getByRole("menuitem", { name: "View 11" });
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(menu).toHaveAttribute("aria-owns", (await submenu.getAttribute("id")) ?? "");
  await expect(menu).toHaveAttribute(
    "aria-activedescendant",
    (await last.getAttribute("id")) ?? "",
  );
  await menu.press("ArrowLeft");
  await expect(submenu).toHaveCount(0);
  await expect(menu).toBeFocused();
});

test("Email failed opens the reason and delivery ID, and sends the email again", async ({
  page,
}) => {
  await server.seedConversations(1, "failed email");
  await signInOn(page, server, email);
  await page.locator(".row", { hasText: "failed email message 0" }).click();
  await answer(page, "Here is your answer");
  await expect(page.locator(".log .receipt.sent")).toBeVisible();
  await page.route("**/conversations/*/messages?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.receipts.emails = [{ fromSeq: "1", toSeq: "999999", sent: false }];
    await route.fulfill({ response, json: body });
  });
  const deliveryId = "c50a11ae-d424-4439-b153-5ca9506a5224";
  let isRetrying = false;
  await page.route("**/messages/*/receipt", (route) =>
    route.fulfill({
      json: {
        readAt: null,
        emailedAt: null,
        emailFailure: {
          reason: "temporary",
          attempts: 6,
          failedAt: new Date().toISOString(),
          deliveryId,
          isRetrying,
        },
      },
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Email failed" }).click();
  const info = page.getByRole("dialog", { name: "Message info" });
  await expect(info).toContainText("after 6 attempts");
  await expect(info).toContainText("The mail server reported a temporary problem.");
  await expect(info).toContainText("Dinghy has stopped trying to send this email.");
  await expect(info).toContainText(deliveryId);
  await expect(info).not.toContainText("Not seen yet");
  // The server has no failed email here, so it refuses, and the dialog says why.
  const retry = info.getByRole("button", { name: "Retry email" });
  await retry.click();
  await expect(info.getByRole("alert")).toBeVisible();
  await page.route("**/messages/*/email-retry", (route) => {
    isRetrying = true;
    return route.fulfill({ json: { ok: true } });
  });
  await retry.click();
  await expect(info).toContainText("Dinghy is sending this email again.");
  await expect(retry).toHaveCount(0);
  await expect(info.getByRole("alert")).toHaveCount(0);
});

test("a late receipt cannot undo a read while Message info is open", async ({ page, browser }) => {
  const customer = await visitor(browser, server, "/plain", "When will it arrive?");
  await customer.getByRole("button", { name: "Close chat" }).click();
  await signInOn(page, server, email);
  await page.locator(".row", { hasText: "When will it arrive?" }).click();
  await answer(page, "Tomorrow morning");
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/messages/*/receipt",
    async (route) => {
      await release.promise;
      await route.fulfill({ json: { readAt: null, emailedAt: null } });
    },
    { times: 1 },
  );
  const first = page.waitForRequest("**/messages/*/receipt");
  const bubble = page.locator(".bubble-row", { hasText: "Tomorrow morning" });
  await bubble.hover();
  await bubble.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: "Info", exact: true }).click();
  const request = await first;
  await customer.getByRole("button", { name: "Open chat" }).click();
  const info = page.getByRole("dialog", { name: "Message info" });
  await expect(info).toContainText("Read in chat at");
  release.resolve();
  await (await request.response())?.finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(info).toContainText("Read in chat at");
  await customer.context().close();
});

test("Team counts a removal without leaving the page", async ({ page }) => {
  await signInOn(page, server, email);
  await page.route("**/workspaces/*/settings", async (route) => {
    const response = await route.fetch();
    const settings = await response.json();
    settings.usage = { operators: { used: 2, limit: 2 }, uploadBytes: { used: 0, limit: 100 } };
    await route.fulfill({ response, json: settings });
  });
  await openSettings(page, "Team");
  await expect(page.getByText(/2 of 2 team members/)).toBeVisible();
  await page.getByRole("button", { name: "Remove Seed", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText(/1 of 2 team members/)).toBeVisible();
});

test("the still water after resizing matches a fresh mobile sign-in screen", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(server.apiOrigin);
  await expect(page.locator(".sun")).toBeVisible();
  const water = page.locator(".shore .sea-back");
  const picture = () => water.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(water).toHaveAttribute("width", "600");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const resized = await picture();
  await page.reload();
  await expect(water).toHaveAttribute("width", "600");
  await expect.poll(async () => (await picture()) === resized).toBe(true);
});
