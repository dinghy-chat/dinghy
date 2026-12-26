import { expect, type Page, test } from "@playwright/test";
import { WEBHOOK_EVENTS } from "../../apps/operator/src/api.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { say, visitor } from "./chat.ts";
import { inboxFilter, showStatus } from "./filters.ts";
import { openLink, signedIn, signOut } from "./links.ts";
import { openSettings } from "./settings.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` },
  });
  await server.createOperator("anna@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

const row = (page: Page, text: string) => page.locator(".row", { hasText: text });
const reply = (page: Page) => page.getByRole("textbox", { name: "Your reply" });

/** Runs an action from the conversation's "…" menu. */
async function moreAction(page: Page, name: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

function setVisibility(page: Page, state: "hidden" | "visible") {
  return page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { get: () => value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

test("a full conversation between the widget and the operator app @smoke", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const errors: string[] = [];
  operator.on("pageerror", (error) => errors.push(error.message));
  operator.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("favicon")) {
      errors.push(message.text());
    }
  });

  // The new conversation appears with no reload.
  const widget = await visitor(browser, server, "/plain", "The import stops at 40%.");
  await row(operator, "The import stops at 40%.").click();
  await expect(operator.locator(".msg.visitor", { hasText: "40%" })).toBeVisible();

  // The reply reaches the visitor at once.
  await reply(operator).fill("Thanks, I am looking.");
  await reply(operator).press("Enter");
  await expect(
    widget.locator(".msg:not(.mine)", { hasText: "Thanks, I am looking." }),
  ).toBeVisible();

  // A later message from the visitor reaches the open thread.
  await widget.getByRole("textbox", { name: "Your message" }).fill("It also fails on Tuesday.");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(operator.locator(".msg.visitor", { hasText: "Tuesday" })).toBeVisible();

  // Closing the last open conversation leaves no conversation on screen. Then reopen it.
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await expect(row(operator, "Tuesday")).toHaveCount(0);
  await expect(operator.locator(".thread .msg")).toHaveCount(0);
  await showStatus(operator, "Closed");
  await row(operator, "Tuesday").click();
  await expect(operator.getByText("This conversation is closed.")).toBeVisible();
  await operator.getByRole("button", { name: "Reopen" }).click();
  await expect(reply(operator)).toBeVisible();

  expect(errors).toEqual([]);
});

test("the inbox can retry a failed list and keeps its rows during a failed refresh", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "anna@example.com");
  const customer = await visitor(browser, server, "/plain", "Which delivery date?");
  await expect(row(page, "Which delivery date?")).toBeVisible();
  let offline = true;
  await page.route("**/conversations?status=*", (route) =>
    offline ? route.fulfill({ status: 503 }) : route.continue(),
  );
  // Keep the stream's initial refresh from racing the first manual retry.
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  });
  await page.reload();
  const retry = page.getByRole("button", { name: "Retry inbox" });
  await expect(page.getByText("Could not load conversations.")).toBeVisible();
  offline = false;
  await retry.click();
  await expect(row(page, "Which delivery date?")).toBeVisible();
  await expect(retry).toHaveCount(0);

  offline = true;
  await say(customer, "Friday works for me.");
  await setVisibility(page, "visible");
  await expect(page.getByText("Conversations may be out of date.")).toBeVisible();
  await expect(row(page, "Which delivery date?")).toBeVisible();
  offline = false;
  await retry.click();
  await expect(row(page, "Friday works for me.")).toBeVisible();
  await expect(retry).toHaveCount(0);
  await customer.context().close();
  await page.context().close();
});

test("a message in another conversation does not reload the open thread", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const open = await visitor(browser, server, "/plain", "The open one");
  await row(operator, "The open one").click();
  await expect(operator.locator(".msg.visitor", { hasText: "The open one" })).toBeVisible();
  const threadLoads: string[] = [];
  operator.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && /\/conversations\/[0-9a-f-]{36}\/messages$/.test(path)) {
      threadLoads.push(path);
    }
  });
  const other = await visitor(browser, server, "/plain", "Somebody else");
  await expect(row(operator, "Somebody else")).toBeVisible();
  expect(threadLoads).toEqual([]);

  // Its own conversation's message still loads it once.
  await open.getByRole("textbox", { name: "Your message" }).fill("Still here");
  await open.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(operator.locator(".msg.visitor", { hasText: "Still here" })).toBeVisible();
  expect(threadLoads.length).toBeGreaterThan(0);
  for (const page of [operator, open, other]) await page.context().close();
});

test("a key and a new message render only the lines that changed", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const customer = await visitor(browser, server, "/plain", "The first line stays");
  await row(operator, "The first line stays").click();
  const line = operator.locator(".bubble-row", { hasText: "The first line stays" });
  await expect(line).toBeVisible();
  await say(customer, "A line in between");
  await expect(operator.locator(".msg.visitor", { hasText: "A line in between" })).toBeVisible();
  // React gives an element new props on each render, also when nothing in the page changes.
  const props = await line.evaluateHandle((element) =>
    Object.entries(element).find(([key]) => key.startsWith("__reactProps$")),
  );
  expect(await props.evaluate((found) => found?.length)).toBe(2);
  const isSame = () =>
    line.evaluate(
      (element, found) =>
        found !== undefined && Object.entries(element).some(([, value]) => value === found[1]),
      props,
    );
  expect(await isSame()).toBe(true);

  await reply(operator).pressSequentially("Typing an answer");
  // The thread renders when the draft saves, a moment after the last key.
  await expect
    .poll(() => operator.evaluate(() => JSON.stringify(Object.values(sessionStorage))))
    .toContain("Typing an answer");
  expect(await isSame()).toBe(true);
  await say(customer, "The newest line");
  await expect(operator.locator(".msg.visitor", { hasText: "The newest line" })).toBeVisible();
  expect(await isSame()).toBe(true);
  for (const page of [operator, customer]) await page.context().close();
});

test("the reply shows its formatting, typed or pasted as Markdown, and sends Markdown", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Format my answer");
  const page = await signedIn(browser, server, "anna@example.com");
  await row(page, "Format my answer").click();
  const field = reply(page);
  await field.pressSequentially("Click **Send transfer** now");
  await expect(field.locator("strong")).toHaveText("Send transfer");
  await expect(field).toHaveText("Click Send transfer now");
  await field.press("Enter");
  await expect(customer.locator(".msg:not(.mine) strong")).toHaveText("Send transfer");
  await expect(field).toHaveText("");

  await field.evaluate((element) => {
    const data = new DataTransfer();
    data.setData("text/plain", "1. Pay the **open** invoice\n2. Download your *past* invoices");
    // A plain event, because Firefox ignores clipboardData in the ClipboardEvent constructor.
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    element.dispatchEvent(event);
  });
  await expect(field.locator("ol li")).toHaveCount(2);
  await expect(field.locator("ol strong")).toHaveText("open");
  await field.press("Enter");
  await expect(customer.locator(".msg:not(.mine) ol em", { hasText: "past" })).toBeVisible();

  // The link field links the selected words, Shift+Enter starts a line, and Code formats it.
  await field.pressSequentially("Read the docs");
  for (const _ of "docs") await field.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: /^Link/ }).click();
  await page.getByRole("textbox", { name: "Link address" }).fill("dinghy.chat/docs");
  await page.locator(".link-field").getByRole("button", { name: "Save" }).click();
  await expect(field.locator('a[href="https://dinghy.chat/docs"]')).toHaveText("docs");
  // Save puts the caret after the link, in the text again, and words typed there stay out of it.
  await expect(field).toBeFocused();
  await field.pressSequentially(" now");
  await expect(field.locator("a")).toHaveText("docs");
  await field.press("Shift+Enter");
  await field.pressSequentially("npm i");
  for (const _ of "npm i") await field.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: /^Code/ }).click();
  await expect(field.locator("p code")).toHaveText("npm i");
  await field.press("Enter");
  const sent = customer.locator(".msg:not(.mine)", { hasText: "Read the docs now" });
  await expect(sent.locator('a[href="https://dinghy.chat/docs"]')).toHaveText("docs");
  await expect(sent.locator("code")).toHaveText("npm i");
  await customer.context().close();
  await page.context().close();
});

test("a draft survives closing and reopening the conversation", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Keep my draft");
  const page = await signedIn(browser, server, "anna@example.com");
  await page.locator(".row", { hasText: "Keep my draft" }).click();
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.fill("Half a sentence");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await showStatus(page, "Closed");
  await row(page, "Half a sentence").click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(reply).toHaveText("Half a sentence");
  await customer.context().close();
  await page.context().close();
});

test("a failed reply stays with its conversation and retries with the same ID", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "anna@example.com");
  const first = await visitor(browser, server, "/plain", "Which parcel?");
  const other = await visitor(browser, server, "/plain", "Another parcel");
  await row(page, "Which parcel?").click();
  const ids: string[] = [];
  await page.route("**/conversations/*/messages", (route) => {
    ids.push(route.request().postDataJSON().clientId);
    return ids.length === 1 ? route.abort() : route.continue();
  });
  await reply(page).fill("It is parcel 575.");
  await reply(page).press("Enter");
  const retry = page.getByRole("button", { name: "Not sent. Select to try again." });
  await expect(retry).toBeVisible();
  await row(page, "Another parcel").click();
  await expect(page.locator(".log")).toContainText("Another parcel");
  await expect(page.locator(".log")).not.toContainText("parcel 575");
  await expect(row(page, "Which parcel?")).toContainText("Not sent");
  await row(page, "Which parcel?").click();
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(first.locator(".msg:not(.mine)")).toHaveText(["It is parcel 575."]);
  await expect(retry).toHaveCount(0);
  expect(ids).toEqual([expect.any(String), ids[0]]);
  for (const tab of [first, other, page]) await tab.context().close();
});

test("messages that arrive together all reach the open thread", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Start of a burst");
  await row(operator, "Start of a burst").click();
  await expect(reply(operator)).toBeVisible();
  await server.visitorBurst(["Burst one", "Burst two", "Burst three"]);
  await expect(operator.locator(".msg.visitor")).toHaveText([
    "Start of a burst",
    "Burst one",
    "Burst two",
    "Burst three",
  ]);
});

test("a refused stream waits for Retry-After before it tries again", async ({ browser }) => {
  const context = await browser.newContext();
  const tries: number[] = [];
  await context.route("**/stream*", async (route) => {
    tries.push(Date.now());
    if (tries.length > 1) return route.continue().catch(() => {});
    // As the server answers when it holds too many streams. The backoff would try again in 1 second.
    return route.fulfill({
      status: 429,
      headers: { "retry-after": "3" },
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "too_many_requests", message: "Busy." } }),
    });
  });
  const page = await context.newPage();
  await openLink(page, await server.signInLink("anna@example.com"));
  await expect.poll(() => tries.length, { timeout: 8000 }).toBe(2);
  expect((tries[1] ?? 0) - (tries[0] ?? 0)).toBeGreaterThanOrEqual(2900);
  await context.close();
});

test("a steady stream of events does not keep a thread from loading", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Busy workspace");
  // The list must show this conversation first, or the click below could pick an older one.
  await expect(operator.locator(".row").first()).toContainText("Busy workspace");
  // Every load takes longer than the gap between events.
  await operator.route("**/messages?changesAfter=*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue().catch(() => {});
  });
  let running = true;
  const traffic = (async () => {
    while (running) {
      await server.visitorBurst(["More traffic"]);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  })();
  try {
    // The newest activity is first. The traffic changes this row's text, so it has no fixed name.
    await operator.locator(".row").first().click();
    await expect(operator.locator(".msg.visitor", { hasText: "Busy workspace" })).toBeVisible();
  } finally {
    running = false;
    await traffic;
  }
});

test("a slow response cannot fill the wrong tab", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "An open conversation");
  await expect(row(operator, "An open conversation")).toBeVisible();
  let releaseOpen = () => {};
  const heldOpen = new Promise<void>((resolve) => {
    releaseOpen = resolve;
  });
  let releaseClosed = () => {};
  const heldClosed = new Promise<void>((resolve) => {
    releaseClosed = resolve;
  });
  await operator.route("**/conversations?status=open*", async (route) => {
    const response = await route.fetch();
    await heldOpen;
    await route.fulfill({ response }).catch(() => {});
  });
  await operator.route("**/conversations?status=closed*", async (route) => {
    const response = await route.fetch();
    await heldClosed;
    await route.fulfill({ response }).catch(() => {});
  });
  await operator.reload();
  await (await inboxFilter(operator, "Closed")).click();
  // The open response arrives while the Closed tab is showing, and its own is still on its way.
  releaseOpen();
  await operator.waitForTimeout(200);
  await expect(row(operator, "An open conversation")).toHaveCount(0);
  releaseClosed();
  await expect(operator.getByText("No closed conversations.")).toBeVisible();
});

test("Load more reads just the next page and a reply moves across the boundary once", async ({
  browser,
}) => {
  await server.closeConversations();
  const older = await visitor(browser, server, "/plain", "Oldest on page two");
  await server.seedConversations(70, "paged");
  const operator = await signedIn(browser, server, "anna@example.com");
  await expect(row(operator, "paged message 69")).toBeVisible();
  await expect(row(operator, "paged message 12")).toHaveCount(0);
  const lists: URLSearchParams[] = [];
  operator.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/conversations")) lists.push(url.searchParams);
  });
  const last = await operator.locator(".row").last().getAttribute("data-conversation");
  await operator.getByRole("button", { name: "Load more" }).click();
  await expect(row(operator, "Oldest on page two")).toBeVisible();
  expect(lists.at(-1)?.get("beforeId")).toBe(last);
  expect(lists.at(-1)?.get("beforeUpdatedAt")).toBeTruthy();
  await row(operator, "paged message 12").click();
  await expect(reply(operator)).toBeVisible();
  const anchor = row(operator, "paged message 12");
  const top = await anchor.evaluate((el) => el.getBoundingClientRect().top);
  lists.length = 0;
  await say(older, "Moved to page one");
  await expect(operator.locator(".row").first()).toContainText("Moved to page one");
  await expect(operator.locator(".row")).toHaveCount(71);
  await expect(anchor).toHaveAttribute("aria-current", "true");
  await expect(operator.locator(`[data-conversation="${last}"]`)).toHaveCount(1);
  expect(
    Math.abs((await anchor.evaluate((el) => el.getBoundingClientRect().top)) - top),
  ).toBeLessThan(3);
  expect(lists.every((query) => query.get("limit") === "50" && !query.has("beforeId"))).toBe(true);
  await operator.context().close();
  await older.context().close();
  await server.closeConversations();
});

test("a refresh keeps the session and the conversations", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Still here after a refresh");
  await expect(row(operator, "Still here after a refresh")).toBeVisible();
  await operator.reload();
  await expect(row(operator, "Still here after a refresh")).toBeVisible();
});

test("an operator who was disconnected catches up", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Before the disconnect");
  await row(operator, "Before the disconnect").click();
  await expect(reply(operator)).toBeVisible();

  const dropped = operator.waitForEvent("requestfailed", (r) => r.url().includes("/stream"));
  await setVisibility(operator, "hidden");
  await dropped;
  await visitor(browser, server, "/plain", "Sent during the disconnect");
  await server.closeConversations();
  await operator.waitForTimeout(200);
  await expect(row(operator, "Sent during the disconnect")).toHaveCount(0);

  await setVisibility(operator, "visible");
  // The close arrives too: the open thread now refuses a reply.
  await expect(operator.getByText("This conversation is closed.")).toBeVisible();
});

test("an operator whose network comes back catches up at once", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const customer = await visitor(browser, server, "/plain", "Before the outage");
  await expect(row(operator, "Before the outage")).toBeVisible();

  let failedTries = 0;
  operator.on("requestfailed", (request) => {
    if (request.url().includes("/stream")) failedTries++;
  });
  await operator.clock.install();
  // Going offline leaves an open stream alone here, so a hidden tab drops it first.
  await setVisibility(operator, "hidden");
  await operator.context().setOffline(true);
  await setVisibility(operator, "visible");
  // Each failed try doubles the wait. After these, the next one is at least 15 s away.
  await expect(async () => {
    await operator.clock.fastForward(30_000);
    expect(failedTries).toBeGreaterThan(6);
  }).toPass();
  await say(customer, "Sent during the outage");
  await expect(row(operator, "Sent during the outage")).toHaveCount(0);

  await operator.context().setOffline(false);
  await expect(row(operator, "Sent during the outage")).toBeVisible();
});

test("a try that hangs when the network comes back does not hold up the inbox", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const customer = await visitor(browser, server, "/plain", "Before the bad network");
  await expect(row(operator, "Before the bad network")).toBeVisible();

  let network: "fails" | "hangs" | "works" = "fails";
  let tries = 0;
  await operator.route("**/stream*", async (route) => {
    tries++;
    if (network === "fails") await route.abort();
    if (network === "works") await route.continue();
  });
  const comeBack = () => operator.evaluate(() => void dispatchEvent(new Event("online")));
  /** Moves the clock until this many tries have started. */
  const reach = (count: number) =>
    expect(async () => {
      await operator.clock.fastForward(30_000);
      expect(tries).toBeGreaterThanOrEqual(count);
    }).toPass();
  await operator.clock.install();
  await setVisibility(operator, "hidden");
  await setVisibility(operator, "visible");
  await reach(6);
  network = "hangs";
  await reach(tries + 1);
  await say(customer, "Sent on the bad network");
  await expect(row(operator, "Sent on the bad network")).toHaveCount(0);

  network = "works";
  await comeBack();
  await expect(row(operator, "Sent on the bad network")).toBeVisible();

  // The stream is live now, so another `online` leaves it open.
  const before = tries;
  await comeBack();
  await comeBack();
  await operator.clock.fastForward(5000);
  await say(customer, "Sent after the bad network");
  await expect(row(operator, "Sent after the bad network")).toBeVisible();
  expect(tries).toBe(before);
});

test("a revoked session returns to the sign-in page", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Before the revoke");
  await server.revokeSessions();
  // The next wake checks the session again.
  await visitor(browser, server, "/plain", "After the revoke");
  await expect(operator.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
});

test("signing out returns to the sign-in page, and a reload stays there", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await signOut(operator);
  await expect(operator.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
  await operator.reload();
  await expect(operator.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
});

test("the sign-in page sends a link, and the answer is the same for an unknown email", async ({
  browser,
}) => {
  // New addresses each run, because the link limit lives in Valkey and outlasts the database.
  const known = `known-${crypto.randomUUID()}@example.com`;
  const unknown = `unknown-${crypto.randomUUID()}@example.com`;
  await server.createOperator(known);
  const answers: string[] = [];
  for (const email of [known, unknown]) {
    const page = await (await browser.newContext()).newPage();
    await page.goto(server.apiOrigin);
    await expect(page.getByLabel(/password/i)).toHaveCount(0);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    answers.push(((await page.getByRole("status").textContent()) ?? "").replace(email, "{email}"));
    await page.context().close();
  }
  expect(answers[0]).toBe(answers[1]);
  expect(answers[0]).toContain("If {email} has an account, we'll send a sign-in link.");

  const page = await (await browser.newContext()).newPage();
  await openLink(page, await server.linkTo(known));
  await expect(page.getByRole("heading", { name: "E2E", exact: true })).toBeVisible();
  expect(server.mail.filter((one) => one.to === unknown)).toEqual([]);
  await page.context().close();
});

test("opening a link uses nothing: only its page's button signs in", async ({ browser }) => {
  const link = await server.signInLink("anna@example.com");
  // A mail scanner fetches the link, and a person may open it twice. Neither uses it up.
  const scanner = await (await browser.newContext()).newPage();
  await scanner.goto(link);
  await expect(scanner.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await scanner.reload();
  await expect(scanner.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  const page = await (await browser.newContext()).newPage();
  await openLink(page, link);
  await expect(page.getByRole("heading", { name: "E2E", exact: true })).toBeVisible();
  for (const one of [scanner, page]) await one.context().close();
});

test("a used link says so, with a way to ask for a new one", async ({ browser }) => {
  const link = await server.signInLink("anna@example.com");
  const first = await (await browser.newContext()).newPage();
  await openLink(first, link);
  await expect(first.getByRole("heading", { name: "E2E", exact: true })).toBeVisible();
  const page = await (await browser.newContext()).newPage();
  await openLink(page, link);
  await expect(page.getByRole("alert")).toHaveText(
    "That link has expired or was already used. Ask for a new one.",
  );
  await page.getByRole("link", { name: "Get a new link" }).click();
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  for (const one of [first, page]) await one.context().close();
});

test("with no mail server, the sign-in page says to ask the admin for a link", async ({
  browser,
}) => {
  const quiet = await startE2EServer({}, { mail: false });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(quiet.apiOrigin);
    await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
    await expect(
      page.getByText("Ask the server administrator to create a sign-in link", { exact: false }),
    ).toBeVisible();
    // The command is for the server's admin, so the docs name it, and the page links there.
    await expect(page.getByRole("link", { name: "If no sign-in link arrives" })).toHaveAttribute(
      "href",
      "https://dinghy.chat/docs/operator-guide#if-no-sign-in-link-arrives",
    );
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await page.context().close();
  } finally {
    await quiet.stop();
  }
});

test("on a phone, the list and the thread take turns", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await operator.setViewportSize({ width: 390, height: 780 });
  await visitor(browser, server, "/plain", "From a phone test");
  await row(operator, "From a phone test").click();
  await expect(reply(operator)).toBeVisible();
  await expect(row(operator, "From a phone test")).toBeHidden();
  // With no room beside the menu, Snooze opens its choices in its place, under a row back.
  await operator.getByRole("button", { name: "More actions" }).click();
  const menu = operator.getByRole("menu", { name: "More actions" });
  await menu.getByRole("menuitem", { name: "Snooze" }).click();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Snooze",
    "Until they reply",
    "Until tomorrow",
    "Until next week",
  ]);
  await menu.getByRole("menuitem", { name: "Back" }).click();
  await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await operator.keyboard.press("Escape");
  await operator.getByRole("button", { name: "Back" }).click();
  await expect(row(operator, "From a phone test")).toBeVisible();
  const overflow = await operator.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
});

test("on a phone, the sections sit in a tab bar and the reply text takes the full width", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await operator.setViewportSize({ width: 390, height: 844 });
  await visitor(browser, server, "/plain", "Tab bar test");
  const tabs = operator.getByRole("navigation", { name: "Main menu" });
  const box = await tabs.boundingBox();
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(844);
  // Every section fits in one row.
  const tops = await tabs
    .locator(".nav-row > button:first-child")
    .evaluateAll((buttons) => buttons.map((one) => one.getBoundingClientRect().top));
  expect(tops).toHaveLength(6);
  expect(new Set(tops).size).toBe(1);
  await tabs.getByRole("button", { name: "Contacts" }).click();
  await expect(operator.getByRole("heading", { name: "Contacts" })).toBeVisible();
  await tabs.getByRole("button", { name: "Inbox" }).click();

  // A thread has its own Back, so the tab bar goes. The text has the full width, with the tools
  // and send under it.
  await row(operator, "Tab bar test").click();
  await expect(tabs).toBeHidden();
  const send = await operator.getByRole("button", { name: "Send" }).boundingBox();
  const field = await reply(operator).boundingBox();
  expect(field?.x ?? 0).toBeLessThan(40);
  expect(send?.y ?? 0).toBeGreaterThan((field?.y ?? 0) + (field?.height ?? 0) - 1);
  const bold = operator.getByRole("button", { name: /^Bold/ });
  await expect(bold).toBeHidden();
  const formats = operator.getByRole("button", { name: "Formatting" });
  await formats.click();
  await expect(formats).toHaveAttribute("aria-pressed", "true");
  await reply(operator).fill("Phone");
  await reply(operator).selectText();
  await bold.click();
  await expect(reply(operator).locator("strong")).toHaveText("Phone");
  const overflow = await operator.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
});

test("a site that is not allowed shows Not sent, never the text for a block", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const widget = await visitor(browser, server, "/plain", "Before the change");
  await openSettings(operator, "Install");
  const original = (await operator.locator(".site-card").textContent()) ?? "";
  const swap = async (from: string, to: string) => {
    await operator.getByRole("button", { name: "Add a site" }).click();
    await operator.getByRole("textbox", { name: "Website address" }).fill(to);
    await operator.getByRole("button", { name: "Add", exact: true }).click();
    await expect(operator.locator(".toast")).toHaveText("Site added.");
    await operator.getByRole("button", { name: `Remove ${from}` }).click();
    await expect(operator.locator(".toast")).toHaveText("Site removed.");
    await expect(operator.locator(".site-card")).toHaveText([to]);
  };
  await swap(original, "https://elsewhere.example.com");

  // The refusal carries no CORS headers, so the browser hides it, and the send reads as failed.
  await widget.getByRole("textbox", { name: "Your message" }).fill("After the change");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(
    widget.getByRole("button", { name: "Not sent. Select to try again." }),
  ).toBeVisible();
  await expect(widget.getByRole("alert")).toHaveCount(0);

  await swap("https://elsewhere.example.com", original);
});

test("an operator blocks a visitor, who then sees why they cannot send", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const widget = await visitor(browser, server, "/plain", "Please block me");
  await row(operator, "Please block me").click();
  await moreAction(operator, "Block visitor");
  await expect(operator.getByText("This visitor is blocked")).toBeVisible();

  await widget.getByRole("textbox", { name: "Your message" }).fill("Still here");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(widget.getByRole("alert")).toHaveText("You cannot send messages in this chat.");

  // Clearing the browser does not help.
  await widget.evaluate(() => localStorage.clear());
  await widget.reload();
  await widget.getByRole("button", { name: "Open chat" }).click();
  await widget.getByRole("textbox", { name: "Your message" }).fill("A new start");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(widget.getByRole("alert")).toHaveText("You cannot send messages in this chat.");

  // The settings list the block too, for a visitor whose conversation is gone.
  await openSettings(operator, "Workspace");
  await expect(operator.getByText("Blocked visitors")).toBeVisible();
  await operator.getByRole("button", { name: "Inbox", exact: true }).click();

  await moreAction(operator, "Unblock");
  await expect(operator.getByText("This visitor is blocked")).toHaveCount(0);

  // A send that works ends the warning.
  await widget.getByRole("textbox", { name: "Your message" }).fill("Thanks for unblocking");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(widget.locator(".msg.mine", { hasText: "Thanks for unblocking" })).toBeVisible();
  await expect(widget.getByRole("alert")).toHaveCount(0);
});

test("a block shows in another open thread of the same visitor", async ({ browser }) => {
  const first = await signedIn(browser, server, "anna@example.com");
  const widget = await visitor(browser, server, "/plain", "My first visit");
  await row(first, "My first visit").click();
  await first.getByRole("button", { name: "Close", exact: true }).click();
  await showStatus(first, "Closed");
  await row(first, "My first visit").click();
  await expect(first.getByText("This conversation is closed.")).toBeVisible();
  // The visitor writes again, which starts a second conversation.
  await widget.getByRole("textbox", { name: "Your message" }).fill("My second visit");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");

  const second = await signedIn(browser, server, "anna@example.com");
  await row(second, "My second visit").click();
  await moreAction(second, "Block visitor");
  await expect(second.getByText("This visitor is blocked")).toBeVisible();
  // The first operator still has the closed conversation open, and sees the block there too.
  await expect(first.getByText("This visitor is blocked")).toBeVisible();
  await moreAction(first, "Unblock");
  await expect(second.getByText("This visitor is blocked")).toHaveCount(0);
});

test("clicking Load more twice in the blocked list still reaches every visitor", async ({
  browser,
}) => {
  await server.blockVisitors(120);
  const operator = await signedIn(browser, server, "anna@example.com");
  await openSettings(operator, "Workspace");
  const rows = operator.locator(".page .item-list li", { hasText: "Blocked " });
  await expect(rows).toHaveCount(50);
  const more = operator.locator(".page").getByRole("button", { name: "Load more" });
  await more.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(rows).toHaveCount(100);
  await more.click();
  await expect(rows).toHaveCount(120);
  await expect(more).toHaveCount(0);
  await server.unblockVisitors();
});

test("an owner deletes a conversation, and the list and the thread go too", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Please delete this");
  await row(operator, "Please delete this").click();
  await moreAction(operator, "Delete");
  await expect(operator.getByRole("alertdialog")).toContainText("for good");
  // Canceling changes nothing.
  await operator.getByRole("button", { name: "Cancel" }).click();
  await expect(operator.getByRole("alertdialog")).toHaveCount(0);
  await expect(row(operator, "Please delete this")).toBeVisible();

  await moreAction(operator, "Delete");
  await operator.getByRole("button", { name: "Delete it" }).click();
  await expect(row(operator, "Please delete this")).toHaveCount(0);
  await expect(reply(operator)).toHaveCount(0);
});

test("each emailed link's page says what it is for", async ({ page }) => {
  const pages: [string, string, string][] = [
    ["sign-in", "Welcome back", "Sign in"],
    ["signup", "Welcome to Dinghy", "Get started"],
    ["join", "Join your team", "Join the team"],
  ];
  for (const [purpose, heading, button] of pages) {
    await page.goto(`${server.apiOrigin}/link?for=${purpose}&token=unused`);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await expect(page.getByText("Continue to sign in with this browser.")).toBeVisible();
    await expect(page.getByRole("button", { name: button, exact: true })).toBeVisible();
    // The link page is midday in the account screens' day.
    await expect(page.locator(".scene")).toHaveClass(/\bnoon\b/);
  }
  await expect(page.getByText("One more step")).toHaveCount(0);
});

test("the account screens move from morning to mid-morning, with text for the scene", async ({
  browser,
}) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(server.apiOrigin);
  const scene = page.locator(".scene");
  await expect(scene).toHaveClass(/\bmorning\b/);
  await expect(page.getByText("Early morning. The boat sets out on a calm sea.")).toBeAttached();
  await page.getByLabel("Email").fill("anna@example.com");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(scene).toHaveClass(/\bforenoon\b/);
  await expect(page.getByText("Mid-morning. The boat sails on.")).toBeAttached();
  await page.context().close();
});

test("a sign-in link opens the inbox in place, with no page load", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(await server.signInLink("anna@example.com"));
  // A full page load would lose this.
  await page.evaluate(() => {
    Object.assign(window, { stayed: true });
  });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "E2E", exact: true })).toBeVisible();
  expect(await page.evaluate(() => "stayed" in window)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/");
  await page.context().close();
});

test("the assignee dropdown works with the keyboard", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Keyboard assignment");
  await row(operator, "Keyboard assignment").click();
  const button = operator.getByRole("button", { name: /^Who answers/ });
  await expect(button).toHaveAttribute("aria-haspopup", "listbox");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.focus();
  await operator.keyboard.press("ArrowDown");
  const list = operator.getByRole("listbox", { name: "Who answers" });
  await expect(list).toBeFocused();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(list.getByRole("option", { name: /^Unassigned/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Escape closes it, and the focus goes back to the button.
  await operator.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(button).toBeFocused();

  // End moves to the last choice, Home back to the first, and typing jumps to a name.
  await operator.keyboard.press("Enter");
  await operator.keyboard.press("End");
  const last = list.getByRole("option").last();
  await expect(list).toHaveAttribute(
    "aria-activedescendant",
    (await last.getAttribute("id")) ?? "",
  );
  await operator.keyboard.press("Home");
  // A capital letter jumps too.
  await operator.keyboard.press("Shift+A");
  const anna = list.getByRole("option", { name: "anna@example.com" });
  await expect(list).toHaveAttribute(
    "aria-activedescendant",
    (await anna.getAttribute("id")) ?? "",
  );
  await operator.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toContainText("anna@example.com");
  await expect(
    row(operator, "Keyboard assignment").getByRole("img", { name: "anna@example.com" }),
  ).toBeVisible();

  // A click outside closes it with no change.
  await button.click();
  await expect(list).toBeVisible();
  await operator.locator(".log").click();
  await expect(list).toHaveCount(0);
  await expect(button).toContainText("anna@example.com");
});

test("the … menu blocks with the keyboard too", async ({ browser }) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  await visitor(browser, server, "/plain", "Menu by keyboard");
  await row(operator, "Menu by keyboard").click();
  const more = operator.getByRole("button", { name: "More actions" });
  await more.focus();
  await operator.keyboard.press("Enter");
  const menu = operator.getByRole("menu", { name: "More actions" });
  await expect(menu).toBeFocused();
  // Email transcript says why it is unavailable: this visitor gave no email.
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Find in this conversation",
    "Email transcriptThe visitor gave no email",
    "Snooze",
    "Block visitor",
    "Delete",
  ]);
  // With a mouse, Snooze opens its choices beside the menu, on hover or with the right arrow,
  // and the left arrow closes them.
  const snooze = operator.getByRole("menu", { name: "Snooze" });
  await menu.getByRole("menuitem", { name: "Snooze" }).hover();
  await expect(snooze.getByRole("menuitem")).toHaveText([
    "Until they reply",
    "Until tomorrow",
    "Until next week",
  ]);
  const block = menu.getByRole("menuitem", { name: "Block" });
  const box = await block.boundingBox();
  const x = Math.round((box?.x ?? 0) + (box?.width ?? 0) / 2);
  const y = Math.round((box?.y ?? 0) + (box?.height ?? 0) / 2);
  await operator.mouse.move(x, y);
  // Chromium sends the move with the next frame: wait until it has chosen Block.
  await expect(menu).toHaveAttribute("aria-activedescendant", /-3$/);
  await expect(snooze).toHaveCount(0);
  await operator.keyboard.press("End");
  await operator.keyboard.press("ArrowUp");
  await operator.keyboard.press("ArrowUp");
  // A layout change under the still mouse sends a pointermove, which must not undo the keys.
  await block.dispatchEvent("pointermove", { clientX: x, clientY: y });
  // The move's update renders in a later task, so wait two frames before reading the active item.
  await operator.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await menu.getAttribute("aria-activedescendant")).toMatch(/-2$/);
  await operator.keyboard.press("ArrowRight");
  await expect(menu).toHaveAttribute("aria-activedescendant", /-sub-0$/);
  await operator.keyboard.press("ArrowLeft");
  await expect(snooze).toHaveCount(0);
  await expect(menu.getByRole("menuitem")).toHaveCount(5);
  // A mouse that leaves the closed menu and comes back to the same spot moves, and chooses again.
  await operator.keyboard.press("Escape");
  await operator.mouse.move(0, 0);
  await operator.keyboard.press("Enter");
  await expect(menu).toHaveAttribute("aria-activedescendant", /-0$/);
  await operator.mouse.move(x, y);
  await expect(menu).toHaveAttribute("aria-activedescendant", /-3$/);
  await operator.keyboard.press("End");
  await operator.keyboard.press("ArrowUp");
  await operator.keyboard.press("Enter");
  await expect(operator.getByText("This visitor is blocked")).toBeVisible();
  await expect(more).toBeFocused();
  await moreAction(operator, "Unblock");
  await expect(operator.getByText("This visitor is blocked")).toHaveCount(0);
});

test("the install code is one colored line, and a webhook's events are checkboxes", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "anna@example.com");
  await openSettings(page, "Install");
  // The install code's row: the agent prompt above it has code blocks of its own.
  const code = page
    .locator(".page-row", { has: page.getByRole("heading", { name: "Install by hand" }) })
    .locator(".code-block code");
  await expect(code).toHaveText(
    /^<script src="[^"]+\/widget\/loader\.js" data-key="wk_[^"]+" async><\/script>$/,
  );
  await expect(code.locator(".code-attr")).toHaveText(["src", "data-key", "async"]);

  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Bots, API & webhooks" })
    .click();
  const dialog = page.getByRole("dialog", { name: "New webhook" });
  const add = dialog.getByRole("button", { name: "Add webhook" });
  const events = dialog.getByRole("group", { name: "Events", exact: true });
  // The form shows only once asked for, and Cancel puts it away.
  await expect(events).toHaveCount(0);
  const open = page.getByRole("button", { name: "New webhook" });
  await open.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(open).toBeFocused();
  await expect(events).toHaveCount(0);
  await open.click();
  await expect(dialog.getByRole("textbox", { name: "Webhook URL" })).toBeFocused();
  const groups = ["Conversations", "Messages", "Bots and drafts", "Outbound messages"];
  await expect(events.getByRole("checkbox")).toHaveCount(groups.length);
  for (const group of groups) {
    await expect(events.getByRole("checkbox", { name: group, exact: true })).toBeChecked();
    await events.getByRole("button", { name: new RegExp(`^${group} `) }).click();
  }
  await expect(events.getByRole("checkbox")).toHaveCount(WEBHOOK_EVENTS.length + groups.length);
  for (const kind of WEBHOOK_EVENTS) {
    await expect(events.getByRole("checkbox", { name: new RegExp(`${kind}$`) })).toBeChecked();
  }
  await expect(add).toBeDisabled();
  const url = "https://hooks.example.com/dinghy/with/a/rather/long/path/for/the/row";
  const address = dialog.getByRole("textbox", { name: "Webhook URL" });
  await address.fill("ftp://example.com/events");
  await add.click();
  await expect(dialog.getByRole("alert")).toBeInViewport();
  await address.fill(url);
  await events.getByRole("button", { name: "Clear all" }).click();
  await expect(add).toBeDisabled();
  await expect(add).toBeInViewport({ ratio: 1 });
  const messages = events.getByRole("checkbox", { name: "Messages", exact: true });
  const sent = events.getByRole("checkbox", { name: /A message is sent\s*message\.created/ });
  await messages.check();
  await expect(sent).toBeChecked();
  await sent.uncheck();
  await expect(messages).toBeChecked({ indeterminate: true });
  await events.getByRole("button", { name: "Messages 2 / 3" }).click();
  await messages.click();
  await expect(events.getByRole("button", { name: "Messages 3 / 3" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(events.getByRole("checkbox", { name: "Conversations" })).not.toBeChecked();
  await add.click();
  const hook = page.locator(".hook", { hasText: url });
  await expect(hook.locator(".item-name")).toHaveAttribute("title", url);
  await expect(hook).toContainText("3 events");
  await expect(page.getByRole("checkbox", { name: `Send events to ${url}` })).toBeChecked();
  // Once added, the form closes. Editing restores the saved selection.
  await expect(events).toHaveCount(0);
  await hook.getByRole("button", { name: /Edit the webhook/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit webhook" });
  await expect(edit.getByRole("button", { name: "Messages 3 / 3" })).toBeVisible();
  await expect(edit.getByRole("button", { name: "Conversations 0 / 5" })).toBeVisible();
  await edit.getByRole("button", { name: "Select all" }).click();
  await expect(edit.getByRole("button", { name: "Outbound messages 8 / 8" })).toBeVisible();
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(hook).toContainText("3 events");
});
