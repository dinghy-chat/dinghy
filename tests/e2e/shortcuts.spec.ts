import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { SNIPPET, visitor } from "./chat.ts";
import { signedIn, signInOn } from "./links.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/": { html: `<!doctype html><title>Host</title><h1>Home</h1>${SNIPPET}` },
  });
  await server.createOperator("alice@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

const current = (page: Page) => page.locator('.row[aria-current="true"]');

test("the keyboard moves through the Inbox, replies, and closes a chat to open the next", async ({
  browser,
}) => {
  await server.closeConversations();
  await visitor(browser, server, "/", "First question");
  await visitor(browser, server, "/", "Second question");
  const operator = await signedIn(browser, server, "alice@example.com");
  const rows = operator.locator(".row");
  await expect(rows).toHaveCount(2);

  await operator.keyboard.press("j");
  await expect(current(operator)).toHaveCount(1);
  const id = "data-conversation";
  const first = (await current(operator).getAttribute(id)) ?? "";
  expect(first).not.toBe("");
  const other = operator.locator(`.row:not([${id}="${first}"])`);
  const second = (await other.getAttribute(id)) ?? "";
  expect(second).not.toBe("");
  await operator.keyboard.press("j");
  await expect(current(operator)).toHaveAttribute(id, second);
  await operator.keyboard.press("k");
  await expect(current(operator)).toHaveAttribute(id, first);
  // J and K leave the caret out of the reply, so the next key moves on.
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await expect(reply).toBeVisible();
  await expect(reply).not.toBeFocused();

  await other.click();
  await expect(current(operator)).toHaveAttribute(id, second);
  await expect(reply).toBeFocused();
  await operator.keyboard.press("Escape");
  await expect(reply).not.toBeFocused();
  await current(operator).click();
  await expect(reply).toBeFocused();
  await operator.keyboard.press("Escape");
  await expect(reply).not.toBeFocused();
  await operator.keyboard.press("k");
  await expect(current(operator)).toHaveAttribute(id, first);

  // The conversation K opened has loaded.
  await expect(reply).toBeVisible();
  await operator.keyboard.press("r");
  await expect(reply).toBeFocused();
  await operator.keyboard.type("On it");
  await operator.keyboard.press("Enter");
  await expect(operator.locator(".thread .msg", { hasText: "On it" })).toBeVisible();
  await expect(operator.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(operator.locator(".thread .retry")).toHaveCount(0);
  await operator.keyboard.press("Escape");
  await expect(reply).not.toBeFocused();

  const box = operator.locator(".compose .ProseMirror");
  await operator.getByRole("radio", { name: "Note" }).check();
  await expect(box).toBeFocused();
  await operator.getByRole("radio", { name: "Reply" }).check();
  await expect(reply).toBeFocused();
  // The option already chosen too.
  await operator.keyboard.press("Escape");
  await expect(reply).not.toBeFocused();
  await operator.getByText("Reply", { exact: true }).click();
  await expect(reply).toBeFocused();
  await operator.keyboard.press("Escape");
  await expect(reply).not.toBeFocused();

  await operator.keyboard.press("Shift+E");
  await expect(rows).toHaveCount(1);
  await expect(current(operator)).toHaveCount(1);
  await expect(current(operator)).toHaveAttribute(id, second);

  // A second Shift+E while the first saves does not skip past the chat the first opened.
  await visitor(browser, server, "/", "Third question");
  await expect(rows).toHaveCount(2);
  const third = (await rows.filter({ hasText: "Third question" }).getAttribute(id)) ?? "";
  expect(third).not.toBe("");
  const close = `**/conversations/${second}`;
  const release = Promise.withResolvers<void>();
  await operator.route(close, async (route) => {
    if (route.request().method() === "PATCH") await release.promise;
    await route.continue();
  });
  const closing = operator.waitForRequest(
    (request) => request.method() === "PATCH" && request.url().endsWith(`/conversations/${second}`),
  );
  await operator.keyboard.press("Shift+E");
  const request = await closing;
  await operator.keyboard.press("Shift+E");
  release.resolve();
  expect((await request.response())?.ok()).toBe(true);
  await expect(rows).toHaveCount(1);
  await expect(current(operator)).toHaveAttribute(id, third);

  await operator.keyboard.press("g");
  await operator.keyboard.press("s");
  await expect(operator.getByRole("button", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await operator.keyboard.press("g");
  await operator.keyboard.press("i");
  await expect(operator.getByRole("button", { name: "Inbox" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a draft save keeps the space and letter typed while the inbox updates", async ({
  browser,
}) => {
  await server.closeConversations();
  const customer = await visitor(browser, server, "/", "When will it arrive?");
  const operator = await signedIn(browser, server, "alice@example.com");
  await operator.locator(".row", { hasText: "When will it arrive?" }).click();
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await reply.click();
  await operator.evaluate(async () => {
    document.execCommand("insertText", false, "On");
    // Let the editor observe the input, then flush and type again in the same task.
    // Neither the save timer nor React can run between the two edits.
    await Promise.resolve();
    window.dispatchEvent(new Event("pagehide"));
    document.execCommand("insertText", false, " M");
  });
  await expect
    .poll(() =>
      operator.evaluate(() => {
        const key = Object.keys(sessionStorage).find((key) => key.startsWith("dinghy:drafts:"));
        return key && sessionStorage.getItem(key);
      }),
    )
    .toContain("On M");
  await reply.pressSequentially("onday");
  await reply.press("Enter");
  await expect(customer.locator(".msg:not(.mine)")).toHaveText("On Monday");
  for (const page of [customer, operator]) await page.context().close();
});

test("Help opens the shortcuts, which the operator can turn off", async ({ browser }) => {
  await server.closeConversations();
  await visitor(browser, server, "/", "Any question");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(operator.locator(".row")).toHaveCount(1);

  await operator.getByRole("button", { name: "Help" }).click();
  await expect(operator.getByRole("menuitem", { name: "Documentation" })).toBeVisible();
  await operator.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  const sheet = operator.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("checkbox", { name: /Single-key shortcuts/ }).uncheck();
  await expect(sheet.getByRole("heading", { name: /Off$/ })).toHaveCount(3);
  await expect(sheet.getByRole("heading", { name: "While you write", exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);

  await operator.keyboard.press("j");
  await expect(current(operator)).toHaveCount(0);
  await operator.reload();
  await expect(operator.locator(".row")).toHaveCount(1);
  await operator.keyboard.press("j");
  await expect(current(operator)).toHaveCount(0);

  await operator.getByRole("button", { name: "Help" }).click();
  await operator.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  await sheet.getByRole("checkbox", { name: /Single-key shortcuts/ }).check();
  await operator.keyboard.press("Escape");
  await operator.keyboard.press("j");
  await expect(current(operator)).toHaveCount(1);
  await operator.keyboard.press("?");
  await expect(sheet).toBeVisible();
});

test("shortcut search finds actions, key sequences and chords without running them", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "alice@example.com");
  await operator.keyboard.press("?");
  const sheet = operator.getByRole("dialog", { name: "Keyboard shortcuts" });
  const search = sheet.getByRole("searchbox", { name: "Find an action or key" });
  await expect(search).toBeFocused();
  await search.fill("assign");
  await expect(sheet.locator("dt")).toHaveText(["Assign conversation", "Assign to me"]);
  await search.fill("G then I");
  await expect(sheet.locator("dt")).toHaveText(["Go to Inbox"]);
  await expect(sheet.locator("kbd")).toHaveText(["G", "I"]);
  await search.fill("Shift+E");
  await expect(sheet.locator("kbd")).toHaveText(["Shift", "E"]);
  await search.fill("shift + e");
  await expect(sheet.locator("kbd")).toHaveText(["Shift", "E"]);
  await search.fill("/");
  await expect(sheet.locator("dt")).toHaveText(["Search", "Insert a saved reply"]);
  await search.fill("zzzz");
  await expect(sheet.getByRole("status")).toContainText("No shortcuts found");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveCount(4);
  await operator.setViewportSize({ width: 360, height: 640 });
  await sheet.getByText("Leave the message box").scrollIntoViewIfNeeded();
  await expect(sheet.getByRole("button", { name: "Close" })).toBeInViewport();
  await expect(sheet.getByRole("checkbox")).toBeInViewport();
  await expect(sheet.getByText("Leave the message box")).toBeInViewport();
  await operator.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("the shortcut list reflects how Enter works with a touch keyboard", async ({ browser }) => {
  const page = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 360, height: 720 },
  });
  await signInOn(page, server, "alice@example.com");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(
    sheet.locator("dl > div").filter({ hasText: "Start a new line" }).locator("kbd"),
  ).toHaveText(["Enter"]);
  await expect(sheet.getByText("Send message")).toHaveCount(0);
  await page.close();
});

test("a view's keys never cover its label in the sidebar", async ({ browser }) => {
  await server.closeConversations();
  await visitor(browser, server, "/", "Waiting in the Inbox");
  const operator = await signedIn(browser, server, "alice@example.com");
  await operator.setViewportSize({ width: 1280, height: 800 });
  await operator.getByRole("button", { name: "Expand sidebar" }).click();
  await operator.reload();
  await expect(operator.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
  const nav = operator.getByRole("navigation", { name: "Main menu" });
  // A clickable waiting count takes the place of the Inbox shortcut.
  const inbox = nav.getByRole("button", { name: "Inbox", exact: true });
  const count = nav.getByRole("button", { name: "1 waiting for you" });
  await expect(count).toBeVisible();
  await inbox.hover();
  await expect(inbox.locator(".keys")).toBeHidden();
  await expect(count).toBeVisible();
  await server.closeConversations();
  await operator.reload();
  await expect(inbox).toBeVisible();
  await expect(count).toHaveCount(0);
  for (const item of await nav.getByRole("button").all()) {
    await item.hover();
    const keys = item.locator(".keys");
    await expect(keys).toHaveCSS("opacity", "1");
    const label = await item.locator(".nav-label").evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return {
        right: range.getBoundingClientRect().right,
        cut: node.scrollWidth > node.clientWidth,
      };
    });
    const keysBox = await keys.boundingBox();
    const name = (await item.textContent()) ?? "";
    expect(label.cut, name).toBe(false);
    expect(label.right, name).toBeLessThanOrEqual(keysBox?.x ?? 0);
  }
});

test("a return to a clicked chat by another way leaves the caret out of the reply", async ({
  browser,
}) => {
  await server.closeConversations();
  await visitor(browser, server, "/", "Clicked question");
  await visitor(browser, server, "/", "Linked question");
  const operator = await signedIn(browser, server, "alice@example.com");
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await operator.locator(".row", { hasText: "Linked question" }).press("Enter");
  await expect(reply).toBeVisible();
  const linked = operator.url();

  await operator.locator(".row", { hasText: "Clicked question" }).click();
  await expect(reply).toBeFocused();
  await operator.keyboard.press("Escape");
  // A notification opens the other chat, and Back returns to the clicked one.
  await operator.evaluate((address) => {
    history.pushState(null, "", address);
    dispatchEvent(new Event("dinghy:navigate"));
  }, linked);
  await expect(current(operator)).toContainText("Linked question");
  await operator.goBack();
  await expect(current(operator)).toContainText("Clicked question");
  await expect(reply).toBeVisible();
  await expect(reply).not.toBeFocused();
});
