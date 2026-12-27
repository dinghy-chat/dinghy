import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signInOn } from "./links.ts";
import { openSettings } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const owner = "owner@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator(owner);
  await server.seedConversations(2, "pending");
});

test.afterAll(async () => {
  await server.stop();
});

async function hold(page: Page, path: string) {
  const request = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    path,
    async (route) => {
      request.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  return { arrived: request.promise, release: release.resolve };
}

test("a failed refresh leaves one alert and the new key available to copy", async ({ page }) => {
  await signInOn(page, server, owner);
  await openSettings(page, "Bots, API & webhooks");
  await expect(page.getByText("No API keys yet.")).toBeVisible();
  await page.route("**/api-keys", (route) =>
    route.request().method() === "GET" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "New API key" }).click();
  const dialog = page.getByRole("dialog", { name: "New API key" });
  await dialog.getByRole("textbox", { name: "Reply name" }).fill("Pending bot");
  await dialog.getByRole("button", { name: "Create key" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Copy the key Pending bot" })).toBeVisible();

  await page.unroute("**/api-keys");
  await page.reload();
  await page.route("**/api-keys/*", (route) => route.abort());
  const revoke = page.getByRole("button", { name: "Revoke the key Pending bot" });
  await revoke.click();
  const confirmation = page.getByRole("alertdialog", { name: "Revoke Pending bot?" });
  await confirmation.getByRole("button", { name: "Revoke" }).click();
  await expect(confirmation.getByRole("alert")).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await revoke.click();
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("alert")).toHaveCount(0);
});

test("adding a site protects the field and Cancel while the change saves", async ({ page }) => {
  await signInOn(page, server, owner);
  await openSettings(page, "Install");
  await page.getByRole("button", { name: "Add a site" }).click();
  const field = page.getByRole("textbox", { name: "Website address" });
  await expect(field).toBeFocused();
  const save = await hold(page, "**/settings");
  await field.fill("https://pending.example.com");
  await field.press("Enter");
  await save.arrived;
  await expect(field).toBeDisabled();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  save.release();
  await expect(page.locator(".site-card", { hasText: "pending.example.com" })).toBeVisible();
});

test("sending the first test protects the next draft", async ({ page }) => {
  const email = "board@example.com";
  await server.createSecondWorkspace("Board", email);
  await signInOn(page, server, email);
  const field = page.getByRole("textbox", { name: "Write a message as a visitor" });
  await field.fill("Ready?");
  const send = await hold(page, "**/test-visitors/messages");
  await field.press("Enter");
  await send.arrived;
  await expect(field).toBeDisabled();
  send.release();
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue("");
});

test("a long press allows Enter after Escape, and leaving the inbox ends viewing and selection shortcuts", async ({
  page,
}) => {
  await signInOn(page, server, owner);
  const row = page.locator(".rows [data-conversation]").first();
  const bar = page.getByRole("toolbar", { name: "Selected conversations" });
  await row.dispatchEvent("pointerdown", { pointerType: "touch" });
  await expect(bar).toBeVisible();
  await row.dispatchEvent("pointerup", { pointerType: "touch" });
  await row.press("Escape");
  await expect(bar).toHaveCount(0);
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-current", "true");
  const id = await row.getAttribute("data-conversation");
  const left = page.waitForRequest(
    (request) =>
      request.url().endsWith("/presence") &&
      request.method() === "PUT" &&
      request.postDataJSON().left === id,
  );
  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  expect((await left).postDataJSON().viewing).toBeNull();
  await page.keyboard.press("x");
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(row).toBeVisible();
  await expect(bar).toHaveCount(0);
});

test("marking a row read preserves a later selection", async ({ page }) => {
  await signInOn(page, server, owner);
  const rows = page.locator(".list .rows > li");
  await rows.first().hover();
  await rows.first().getByRole("checkbox").click();
  const bar = page.getByRole("toolbar", { name: "Selected conversations" });
  const mark = await hold(page, "**/conversations/bulk");
  await bar.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Mark read" }).click();
  await mark.arrived;
  await rows.nth(1).getByRole("checkbox").click();
  await expect(bar).toContainText("2 selected");
  mark.release();
  await expect(bar).toContainText("1 selected");
  await expect(rows.nth(1).getByRole("checkbox")).toBeChecked();
});

test("contact history and sent messages distinguish load failures from empty lists", async ({
  page,
}) => {
  await signInOn(page, server, owner);
  await page.route("**/contacts/*/imported", (route) => route.abort());
  await page.route("**/outbound-messages?*", (route) => route.abort());
  await page.getByRole("button", { name: "Contacts", exact: true }).click();
  await page.locator("table.contacts tbody tr").first().getByRole("button").press("Enter");
  const main = page.locator(".contact-main");
  await expect(main.getByRole("alert")).toBeVisible();
  await main.getByRole("radio", { name: "Messages sent", exact: true }).check();
  await expect(main.getByRole("alert")).toBeVisible();
  await expect(main.getByText(/Nobody on the team/)).toHaveCount(0);
});

test("blocking a visitor keeps the note saved while the block was pending", async ({ page }) => {
  await signInOn(page, server, owner);
  await page.getByRole("button", { name: "Contacts", exact: true }).click();
  await page.locator("table.contacts tbody tr").first().getByRole("button").press("Enter");
  const block = await hold(page, "**/conversations/*/block");
  const contact = page.locator(".contact-page");
  await contact.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Block visitor" }).click();
  await block.arrived;
  const note = contact.locator(".note-field");
  await note.fill("New address");
  await note.blur();
  await expect(page.locator(".toast")).toHaveText("Saved.");
  block.release();
  await expect(contact.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(note).toHaveValue("New address");
});

const imported = {
  id: crypto.randomUUID(),
  source: "crisp",
  subject: "Order",
  labels: [],
  startedAt: new Date().toISOString(),
  endedAt: null,
  messageCount: 2,
  preview: "Order number",
  contactName: "Rita",
  contactEmail: null,
};

test("closing the last chat skips imported results and a link to it drops wait order", async ({
  page,
}) => {
  await server.seedConversations(1, "archive");
  await signInOn(page, server, owner);
  await page.route("**/conversations/search?*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), imported: [imported] } });
  });
  await page.getByRole("searchbox", { name: "Search conversations" }).fill("archive");
  await expect(page.locator(".list .row", { hasText: "Rita" })).toBeVisible();
  const native = page.locator(".list [data-conversation]");
  await expect(native).toHaveCount(1);
  await native.press("Enter");
  await expect(page).toHaveURL(/conversation=/);
  const link = new URL(page.url());
  await page.locator(".thread-head").getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).not.toHaveURL(/conversation=/);
  link.searchParams.set("sort", "wait");
  await page.goto(link.href);
  await expect(page).toHaveURL(/view=closed/);
  expect(new URL(page.url()).searchParams.has("sort")).toBe(false);
});

test("clearing a failed search resets it and the retry counts imported chats", async ({ page }) => {
  await signInOn(page, server, owner);
  const search = page.getByRole("searchbox", { name: "Search conversations" });
  const path = "**/conversations/search?*";
  const conversation = imported;
  const again = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    await again.promise;
    await route.fulfill({ json: { conversations: [], imported: [conversation] } });
  });
  await page.route(path, (route) => route.abort(), { times: 1 });
  await search.fill("Order");
  const failure = page.getByText(/Dinghy could not search/);
  await expect(failure).toBeVisible();
  await search.clear();
  await expect(failure).toHaveCount(0);
  await search.fill("Order");
  await expect(search).toHaveAttribute("aria-busy", "true");
  await expect(failure).toHaveCount(0);
  again.resolve();
  await expect(page.locator(".list")).toContainText("1 conversation matches.");
  const thread = "**/imported-conversations/*";
  const message = {
    id: crypto.randomUUID(),
    side: "visitor",
    authorName: "Rita",
    operatorId: null,
    body: "Order number",
    note: false,
    createdAt: conversation.startedAt,
    files: [],
  };
  await page.route(thread, (route) =>
    route.fulfill({ json: { conversation, messages: [message], next: "1" } }),
  );
  await page.route("**/imported-conversations/*?after=1", (route) => route.abort());
  await page.locator(".list .row", { hasText: "Rita" }).click();
  const dialog = page.getByRole("dialog", { name: "Order" });
  const more = dialog.getByRole("button", { name: "Load more" });
  await more.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByText("Order number")).toBeVisible();
  await expect(more).toBeEnabled();
});

test("a delivery cannot be replayed twice while the first replay is pending", async ({ page }) => {
  await signInOn(page, server, owner);
  const createdAt = new Date().toISOString();
  const hook = {
    id: crypto.randomUUID(),
    url: "https://hooks.example.com/dinghy",
    events: ["message.created"],
    enabled: true,
    createdBy: null,
    createdAt,
    latestDelivery: null,
  };
  const delivery = {
    id: crypto.randomUUID(),
    eventId: crypto.randomUUID(),
    type: "message.created",
    status: "failed",
    attempts: 8,
    lastStatus: 500,
    lastError: null,
    responseExcerpt: null,
    replayOf: null,
    replayedAt: null,
    createdAt,
    finishedAt: createdAt,
  };
  await page.route("**/webhooks", (route) => route.fulfill({ json: { webhooks: [hook] } }));
  await page.route("**/deliveries", (route) => route.fulfill({ json: { deliveries: [delivery] } }));
  const retry = Promise.withResolvers<void>();
  await page.route("**/deliveries/*/replay", async (route) => {
    await retry.promise;
    await route.abort();
  });
  await openSettings(page, "Bots, API & webhooks");
  await page.getByRole("button", { name: /Edit the webhook/ }).click();
  await page.getByRole("button", { name: "Show deliveries" }).click();
  const replay = page.getByRole("button", { name: /Replay the message\.created delivery/ });
  await replay.click();
  await expect(replay).toBeDisabled();
  retry.resolve();
  await expect(replay).toBeEnabled();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
});
