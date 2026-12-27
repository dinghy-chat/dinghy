import { expect, type Page, type Route, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { es } from "../../packages/widget/src/texts/es.ts";
import { SNIPPET, visitor } from "./chat.ts";
import { pngFile } from "./images.ts";
import { signInOn } from "./links.ts";
import { openSettings } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const email = "operator@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({ "/": { html: `<!doctype html><title>Host</title>${SNIPPET}` } });
  await server.createOperator(email);
});

test.beforeEach(async ({ page }) => {
  await server.closeConversations();
  await signInOn(page, server, email);
});

test.afterAll(async () => {
  await server.stop();
});

async function openChat(page: Page, body: string) {
  const base = `${server.apiOrigin}/v1/operator/workspaces/${server.workspace.id}`;
  const headers = { origin: server.apiOrigin };
  const sent = await page.request.post(`${base}/test-visitors/messages`, {
    headers,
    data: { body, name: "tess@example.com" },
  });
  expect(sent.ok()).toBe(true);
  const { conversationId } = await sent.json();
  await page.locator(".row", { hasText: body.split(" ")[0] ?? body }).click();
  await expect(page.locator(".msg.visitor")).toBeVisible();
  return { base, headers, conversationId };
}

async function suggest(page: Page) {
  const { base, headers, conversationId } = await openChat(page, "Where is my order?");
  const key = await page.request.post(`${base}/api-keys`, {
    headers,
    data: { name: "Order bot", level: "conversations" },
  });
  expect(key.ok()).toBe(true);
  const { token } = await key.json();
  const suggestReply = async (clientId: string, body: string) => {
    const draft = await page.request.post(`${base}/conversations/${conversationId}/messages`, {
      headers: { authorization: `Bearer ${token}` },
      data: { clientId, body },
    });
    expect(draft.ok()).toBe(true);
  };
  await suggestReply("first", "It ships tomorrow.");
  return { base, headers, conversationId, suggestReply };
}

async function editSuggestion(page: Page) {
  await suggest(page);
  const card = page.locator(".sugg");
  await card.getByRole("button", { name: "Edit" }).click();
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await expect(reply).toHaveText("It ships tomorrow.");
  await expect(card.getByRole("button", { name: "Send" })).toHaveCount(0);
  await reply.fill("It ships today.");
  return reply;
}

// Hold a single request until the operator has made the next change.
async function hold(page: Page, path: string, method: string) {
  const request = Promise.withResolvers<Route>();
  let held = false;
  await page.route(path, (route) => {
    if (held || route.request().method() !== method) return route.continue();
    held = true;
    request.resolve(route);
  });
  return request;
}

for (const mode of ["reply", "note"]) {
  test(`a failed suggestion leaves a new ${mode} in the composer`, async ({ page }) => {
    const reply = await editSuggestion(page);
    const send = await hold(page, "**/drafts/*/send", "POST");
    await reply.press("Enter");
    const route = await send.promise;
    if (mode === "note") await page.getByRole("radio", { name: "Note" }).check();
    const next = page.getByRole("textbox", { name: `Your ${mode}` });
    await next.fill("New words");
    await route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
    await expect(page.getByText("Something went wrong. Try again.")).toBeVisible();
    await expect(next).toHaveText("New words");
    await expect(page.locator(".quote-chip")).toHaveCount(0);
  });
}

test("Reply turns an edited suggestion into a quoted reply", async ({ page }) => {
  const reply = await editSuggestion(page);
  const question = page.locator(".bubble-row.visitor");
  await question.hover();
  await question.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  await expect(page.locator(".quote-chip")).toContainText("Where is my order?");
  await reply.press("Enter");
  await expect(
    page.locator(".bubble-row", { hasText: "It ships today." }).locator(".quote"),
  ).toContainText("Where is my order?");
  await expect(page.locator(".quote-chip")).toHaveCount(0);
});

test("a contact note keeps edits made during a save", async ({ browser, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const customer = await visitor(browser, server, "/", "Contact note test");
  await page.locator(".row", { hasText: "Contact note test" }).click();
  const field = page.getByRole("textbox", { name: "Contact note" });
  const save = await hold(page, "**/contacts/*", "PATCH");
  await field.fill("First edit");
  await field.blur();
  const route = await save.promise;
  await field.fill("Still typing");
  await route.continue();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(field).toHaveValue("Still typing");
  await customer.context().close();
});

test("find counts the words it can highlight and ignores hidden destinations", async ({ page }) => {
  await openChat(page, "Hello **world** [here](https://hidden.example)");
  await page.locator(".log").click();
  await page.keyboard.press("f");
  const find = page.getByRole("textbox", { name: "Find in this conversation" });
  await find.fill("hello world");
  await expect(page.locator(".find-count")).toHaveText("1 of 1");
  await find.fill("hidden.example");
  await expect(page.locator(".find-count")).toHaveText("No matches");
});

test("the keyboard can close the emoji grid without leaving the trigger", async ({ page }) => {
  await openSettings(page, "Appearance");
  const button = page.getByRole("button", { name: "Add an emoji" }).first();
  await button.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await button.press("Escape");
  await expect(button).toHaveAttribute("aria-expanded", "false");
});

async function profile(page: Page) {
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
}

test("a delayed profile save preserves newer typing", async ({ page }) => {
  await profile(page);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const save = await hold(page, "**/v1/auth/update-user", "POST");
  await name.fill("First");
  await name.press("Enter");
  const route = await save.promise;
  await name.fill("Second");
  await route.continue();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("Second");
});

test("the picture picker and two-step setup stay disabled during their requests", async ({
  page,
}) => {
  await profile(page);
  const setup = await hold(page, "**/v1/operator/two-factor/setup", "POST");
  const start = page.getByRole("button", { name: "Turn on", exact: true });
  await start.click();
  const route = await setup.promise;
  await expect(start).toBeDisabled();
  await route.abort();
  await expect(start).toBeEnabled();
  const picture = await hold(page, "**/v1/operator/me/picture", "PUT");
  const picker = page.locator(".image-upload input[type=file]");
  await picker.setInputFiles(pngFile());
  const upload = await picture.promise;
  await expect(picker).toBeDisabled();
  await upload.abort();
  await expect(picker).toBeEnabled();
});

async function openVisitors(page: Page) {
  await page
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: /^Visitors/ })
    .click();
}
test("map zoom and drag ignore sideways scrolling and other pointers", async ({ page }) => {
  await openVisitors(page);
  const map = page.locator(".live-map");
  await map.getByRole("button", { name: "Zoom in" }).click();
  await expect(map).toHaveClass(/zoomed/);
  const scrolled = await map.evaluate((element) =>
    element.dispatchEvent(new WheelEvent("wheel", { deltaX: 30, deltaY: 0, cancelable: true })),
  );
  expect(scrolled).toBe(true);
  await map.hover();
  await page.mouse.down();
  await expect(map).toHaveClass(/dragging/);
  const zoom = map.locator(".live-zoom");
  const original = await zoom.getAttribute("style");
  await map.dispatchEvent("pointermove", { pointerId: 45, clientX: 5, clientY: 5 });
  await map.dispatchEvent("pointerup", { pointerId: 45 });
  await expect(map).toHaveClass(/dragging/);
  expect(await zoom.getAttribute("style")).toBe(original);
  await page.mouse.up();
  await expect(map).not.toHaveClass(/dragging/);
});

test("a failed live list load replaces the loading indicator", async ({ page }) => {
  await page.route("**/visitors/live", (route) => route.abort());
  await openVisitors(page);
  await expect(page.getByText(/Dinghy can't tell who is on your site/)).toBeVisible();
});

test("appearance placeholders follow the preview language without another edit", async ({
  page,
}) => {
  await openSettings(page, "Appearance");
  await page.getByRole("button", { name: "Language Visitor's language" }).click();
  await page.getByRole("option", { name: "Spanish" }).click();
  await expect(page.getByRole("textbox", { name: "Chat title" })).toHaveAttribute(
    "placeholder",
    es.title,
  );
  await expect(
    page.getByRole("textbox", { name: "Greeting before the first message" }),
  ).toHaveAttribute("placeholder", es.empty);
  await expect(page.getByRole("textbox", { name: /Message when nobody/ })).toHaveAttribute(
    "placeholder",
    /^Ahora no estamos/,
  );
});

test("an email tooltip stays open when the pointer crosses the @", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChat(page, "Tooltip test");
  const parts = page.locator(".panel-email .email-part");
  await parts.first().hover();
  const tip = page.locator(".tooltip");
  await expect(tip).toBeVisible();
  await parts.last().hover();
  await expect(tip).toBeVisible();
  await expect(page.locator(".panel-email button")).not.toHaveAttribute("title");
});

test("a new visitor message appears above a failed send while scrolled up", async ({ page }) => {
  const { base, headers, conversationId } = await openChat(
    page,
    `History ${"Another line\n".repeat(55)}`,
  );
  await page.route("**/conversations/*/messages", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.fill("Unsent");
  await reply.press("Enter");
  await expect(page.locator(".retry")).toBeVisible();
  await page.locator(".log").evaluate((log) => (log.scrollTop = 0));
  await expect(page.getByRole("button", { name: "Go to the newest message" })).toBeVisible();
  const sent = await page.request.post(`${base}/test-visitors/messages`, {
    headers,
    data: { conversationId, body: "More information" },
  });
  expect(sent.ok()).toBe(true);
  await expect(page.getByRole("button", { name: "New messages below" })).toBeVisible();
});

test("a compact suggestion responds to width and a stale send follows conversation status", async ({
  page,
}) => {
  const { base, headers, conversationId, suggestReply } = await suggest(page);
  await suggestReply("second", "We have your order and the team will ship it soon.");
  const card = page.locator(".sugg").last();
  await expect(page.locator(".sugg")).toHaveCount(2);
  const expand = card.getByRole("button", { name: "Show the whole suggestion" });
  await expect(expand).toHaveCount(0);
  await card.locator(".draft-body").evaluate((body) => (body.style.width = "6em"));
  await expect(expand).toBeVisible();
  const sent = await page.request.post(`${base}/test-visitors/messages`, {
    headers,
    data: { conversationId, body: "More information" },
  });
  expect(sent.ok()).toBe(true);
  await page.locator(".sugg-stack").click();
  await card.getByRole("button", { name: "Send", exact: true }).click();
  const confirm = card.getByRole("button", { name: "Send anyway" });
  await expect(confirm).toBeVisible();
  const closed = await page.request.patch(`${base}/conversations/${conversationId}`, {
    headers,
    data: { status: "closed" },
  });
  expect(closed.ok()).toBe(true);
  await expect(page.getByText(/This conversation is closed. Reopen it/)).toBeVisible();
  await expect(confirm).toHaveCount(0);
});
