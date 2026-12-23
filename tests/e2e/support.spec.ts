import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { say, visitor } from "./chat.ts";
import { signedIn } from "./links.ts";
import { picture } from "./screenshots.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';
// A single-page site, which changes its address with the History API and never reloads.
const SPA = `<!doctype html><title>App</title><h1>App</h1>
<button id="go" onclick="history.pushState({}, '', '/app/settings?tab=billing'); setTimeout(() => { document.title = 'Billing settings' }, 50)">Settings</button>
${SNIPPET}`;

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/pricing": { html: `<!doctype html><title>Host</title><h1>Pricing</h1>${SNIPPET}` },
    "/app": { html: SPA },
  });
  await server.createOperator("owner@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async () => {
  await server.closeConversations();
  await server.setWidgetSettings({ title: null, greeting: null, away: null, primary: null });
});

test("the reply email's link opens the conversation on its own page, to read and reply", async ({
  browser,
}) => {
  await visitor(browser, server, "/pricing", "Is there a yearly plan?");
  await server.reply("Yes, two months free.");
  await server.setWidgetSettings({ title: "Talk to E2E", primary: "#1f6bff" });
  const link = await server.chatLink();

  const page = await (await browser.newContext()).newPage();
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const response = await page.goto(link);
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response?.headers()["cache-control"]).toBe("no-store");
  await expect(page.locator(".msg", { hasText: "Yes, two months free." })).toBeVisible();
  await expect(page.locator(".msg.mine", { hasText: "Is there a yearly plan?" })).toBeVisible();
  await expect(page.locator(".head b")).toHaveText("Talk to E2E");
  // The saved colors, as on the site.
  const primary = await page
    .locator("dinghy-chat")
    .evaluate((host) => (host as HTMLElement).style.getPropertyValue("--d-primary"));
  expect(primary).toBe("#1f6bff");
  // Nothing to close on a page of its own.
  await expect(page.getByRole("button", { name: "Close chat" })).toHaveCount(0);
  await say(page, "Great, I'll take it.");
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
  // The operator's next reply arrives live.
  await server.reply("Done!");
  await expect(page.locator(".msg", { hasText: "Done!" })).toBeVisible();
  expect(problems).toEqual([]);

  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Done!" }).click();
  await expect(
    owner.locator(".thread .msg.visitor", { hasText: "Great, I'll take it." }),
  ).toBeVisible();
});

test("an unknown link shows a clear page", async ({ page }) => {
  await page.goto(`${server.apiOrigin}/chat/dcl_nothing`);
  await expect(page.getByText("This link has expired")).toBeVisible();
});

test("the widget uses the workspace's own title and greeting", async ({ page }) => {
  await server.setWidgetSettings({ title: "Ask Acme", greeting: "Ask us anything at all." });
  // A slow answer, so the page is read before the saved settings arrive.
  let answer: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/appearance", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${server.hostOrigin}/pricing`);
  // The launcher waits for them, so it never changes shape, and the default title never shows.
  await page.waitForTimeout(300);
  await expect(page.getByRole("button", { name: "Open chat" })).toHaveCount(0);
  answer();
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page.locator(".head b")).toHaveText("Ask Acme");
  await expect(page.getByText("Ask us anything at all.")).toBeVisible();
  await expect(page.getByText("Chat with us")).toHaveCount(0);
});

test("the operator sees the visitor online, their device and the page they moved to", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/app", "Where is billing?");
  // The widget waits a moment after a change of address, for the new title.
  const reported = customer.waitForRequest(
    (request) =>
      request.url().endsWith("/page") && request.postData()?.includes("settings") === true,
  );
  await customer.locator("#go").click();
  await reported;
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Where is billing?" }).click();
  // The header says only that the chat is open. The device and the page are in the panel.
  await expect(owner.locator(".thread-head .visit")).toHaveText("Visitor has the widget open");
  await expect(owner.locator(".visitor-panel .place-tiles")).toContainText("Chrome");
  // The page they are on now is named by the title it set after the move, and links to its path.
  const page = owner.locator(".visitor-panel .journey li.now .page-name");
  await expect(page).toHaveText("Billing settings");
  await expect(page).toHaveAttribute("title", /\/app\/settings$/);
  await expect(page).toHaveAttribute("target", "_blank");
  await expect(page).toHaveAttribute("rel", "noopener noreferrer");
});

test("search finds a conversation by its text, and Escape returns to the list", async ({
  browser,
}) => {
  await visitor(browser, server, "/pricing", "My invoice number is 4417");
  await visitor(browser, server, "/pricing", "Something unrelated");
  const owner = await signedIn(browser, server, "owner@example.com");
  const field = owner.getByRole("searchbox", { name: "Search conversations" });
  await field.fill("invoice number");
  await expect(owner.locator(".row")).toHaveCount(1);
  await expect(owner.locator(".row .preview")).toHaveText("My invoice number is 4417");
  await expect(owner.locator(".row .preview mark")).toHaveText("invoice number");
  await expect(owner.locator(".row .chip", { hasText: "1 match" })).toBeVisible();
  // The conversation opens with its find bar on the match.
  await owner.locator(".row").click();
  const find = owner.getByRole("textbox", { name: "Find in this conversation" });
  await expect(find).toHaveValue("invoice number");
  await expect(owner.locator(".find-count")).toHaveText("1 of 1");
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  await field.press("Escape");
  await expect(field).toHaveValue("");
  await expect(owner.locator(".row", { hasText: "Something unrelated" })).toBeVisible();
});

test("the find bar steps through the messages that hold the words, newest first", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/pricing", "The refund for order A is late");
  await say(customer, "Nothing about it here");
  await say(customer, "Any news on the REFUND?");
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Any news on the REFUND?" }).click();
  await owner.locator(".log").click();
  await owner.keyboard.press("f");
  const find = owner.getByRole("textbox", { name: "Find in this conversation" });
  await expect(find).toBeFocused();
  await find.fill("refund");
  await expect(owner.locator(".find-count")).toHaveText("2 of 2");
  await find.press("Enter");
  await expect(owner.locator(".find-count")).toHaveText("1 of 2");
  await expect(owner.locator(".bubble-row.flash")).toContainText("The refund for order A");
  await find.press("Shift+Enter");
  await expect(owner.locator(".find-count")).toHaveText("2 of 2");
  // A new opening of the bar starts again at the newest match.
  await find.press("Enter");
  await expect(owner.locator(".find-count")).toHaveText("1 of 2");
  await find.press("Escape");
  await owner.keyboard.press("f");
  await find.fill("refund");
  await expect(owner.locator(".find-count")).toHaveText("2 of 2");
  await find.fill("nowhere");
  await expect(owner.locator(".find-count")).toHaveText("No matches");
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Find in this conversation" }).click();
  await expect(find).toBeFocused();
});

test("scrolled up, the log stays put and an arrow goes back to the newest message", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/pricing", "A long question");
  for (let reply = 1; reply <= 30; reply++) await server.reply(`Answer part ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Answer part 30" }).click();
  const log = owner.locator(".log");
  const newest = owner.locator(".msg", { hasText: "Answer part 30" });
  await expect(newest).toBeInViewport();
  const arrow = owner.getByRole("button", { name: "Go to the newest message" });
  await expect(arrow).toHaveCount(0);
  await log.evaluate((box) => box.scrollTo({ top: 0 }));
  await expect(arrow).toBeVisible();
  await say(customer, "One more thing");
  await expect(owner.getByRole("button", { name: "New messages below" })).toBeVisible();
  await expect(owner.locator(".msg", { hasText: "One more thing" })).not.toBeInViewport();
  await owner.getByRole("button", { name: "New messages below" }).click();
  await expect(owner.locator(".msg", { hasText: "One more thing" })).toBeInViewport();
  await expect(owner.getByRole("button", { name: "New messages below" })).toHaveCount(0);
  // The operator's own replies still go down, the second one too.
  const reply = owner.getByRole("textbox", { name: "Your reply" });
  for (const text of ["First reply", "Second reply"]) {
    await log.evaluate((box) => box.scrollTo({ top: 0 }));
    await expect(arrow).toBeVisible();
    await reply.fill(text);
    await reply.press("Enter");
    await expect(owner.locator(".msg", { hasText: text })).toBeInViewport();
    await expect(owner.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  }
});

test("opening a conversation shows the bottom of the newest message and its receipt", async ({
  browser,
}) => {
  await visitor(browser, server, "/pricing", "A long question");
  for (let reply = 1; reply <= 20; reply++) await server.reply(`Answer part ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Answer part 20" }).click();
  const log = owner.locator(".log");
  const receipt = owner.locator(".log .receipt").last();
  await expect(receipt).toBeVisible();
  const gap = () => log.evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight);
  // The composer mounts after the log's first layout, so the log must still land at the very bottom.
  await expect.poll(gap).toBeLessThanOrEqual(1);
  const receiptBelowLog = await receipt.evaluate((line) => {
    const box = line.closest(".log");
    return box === null
      ? Infinity
      : line.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
  });
  expect(receiptBelowLog).toBeLessThanOrEqual(0);
  // Typing a multi-line reply shrinks the log without cropping the newest message.
  const reply = owner.getByRole("textbox", { name: "Your reply" });
  await reply.click();
  for (const line of ["Line one", "Line two", "Line three", "Line four"]) {
    await owner.keyboard.type(line);
    await owner.keyboard.press("Shift+Enter");
  }
  await expect.poll(gap).toBeLessThanOrEqual(1);
  // Scrolled up, growing the composer keeps the reader's place.
  await log.evaluate((box) => box.scrollTo({ top: 0 }));
  await expect(owner.getByRole("button", { name: "Go to the newest message" })).toBeVisible();
  await owner.keyboard.type("Line five");
  await owner.keyboard.press("Shift+Enter");
  await expect.poll(() => log.evaluate((box) => box.scrollTop)).toBe(0);
});

test("a search result in a long conversation opens on its newest match", async ({ browser }) => {
  const customer = await visitor(browser, server, "/pricing", "Where is my parcel 9921?");
  // More than one page of messages, which the thread loads newest first.
  for (let reply = 1; reply <= 110; reply++) await server.reply(`Checking, step ${reply}`);
  await say(customer, "Still no parcel 9921");
  // Below the newest match, so only the find's jump shows it.
  for (let reply = 1; reply <= 30; reply++) await server.reply(`Still checking, ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.getByRole("searchbox", { name: "Search conversations" }).fill("parcel 9921");
  await expect(owner.locator(".row .chip", { hasText: "2 matches" })).toBeVisible();
  await owner.locator(".row").click();
  await expect(owner.locator(".find-count")).toHaveText("2 of 2");
  await expect(owner.locator(".msg", { hasText: "Still no parcel 9921" })).toBeInViewport();
});

/**
 * Records each frame where the log was painted without `newest` or above its newest line. A long
 * conversation loads its newest page, then the older ones above it, and such a frame is a flicker.
 */
async function watchFlicker(page: Page, newest: string) {
  await page.evaluate((text) => {
    const flickers: string[] = [];
    (globalThis as { flickers?: string[] }).flickers = flickers;
    const watch = () => {
      const log = document.querySelector<HTMLElement>(".log");
      if (log !== null && getComputedStyle(log).visibility === "visible") {
        if (!log.textContent?.includes(text)) flickers.push("older page");
        else if (log.scrollHeight - log.scrollTop - log.clientHeight > 80) flickers.push("above");
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  }, newest);
  return () => page.evaluate(() => (globalThis as { flickers?: string[] }).flickers);
}

test("a long conversation shows only once it is at its newest message", async ({ browser }) => {
  await visitor(browser, server, "/pricing", "Where did order 7741 go?");
  // More than one page of messages, which the thread loads newest first.
  for (let reply = 1; reply <= 110; reply++) await server.reply(`Tracking 7741, step ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  const flickers = await watchFlicker(owner, "Tracking 7741, step 110");
  await owner.locator(".row", { hasText: "Tracking 7741, step 110" }).click();
  const newest = owner.locator(".msg", { hasText: "Tracking 7741, step 110" });
  await expect(newest).toBeVisible();
  await expect(newest).toBeInViewport();
  expect(await flickers()).toEqual([]);
});

test("a long conversation whose first load fails still opens at its newest message", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/pricing", "Where did order 6630 go?");
  for (let reply = 1; reply <= 110; reply++) await server.reply(`Tracking 6630, step ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.route(/\/messages\?before=end$/, (route) => route.abort(), { times: 1 });
  const flickers = await watchFlicker(owner, "Found it, thanks");
  await owner.locator(".row", { hasText: "Tracking 6630, step 110" }).click();
  await expect(owner.locator(".thread .nothing")).toBeVisible();
  // The visitor's message asks the thread to load again.
  await say(customer, "Found it, thanks");
  const newest = owner.locator(".msg", { hasText: "Found it, thanks" });
  await expect(newest).toBeVisible();
  await expect(newest).toBeInViewport();
  expect(await flickers()).toEqual([]);
});

test("a long conversation still shows when an older page fails to load", async ({ browser }) => {
  // More than one page, as in the test above.
  await visitor(browser, server, "/pricing", "Where did order 8852 go?");
  for (let reply = 1; reply <= 110; reply++) await server.reply(`Tracking 8852, step ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.route(/\/messages\?before=\d/, (route) => route.abort(), { times: 1 });
  await owner.locator(".row", { hasText: "Tracking 8852, step 110" }).click();
  await expect(owner.locator(".msg", { hasText: "Tracking 8852, step 110" })).toBeInViewport();
  const first = owner.locator(".msg", { hasText: "Where did order 8852 go?" });
  await owner.locator(".log").evaluate((log) => log.scrollTo(0, 0));
  const retry = owner.getByRole("button", { name: "Retry loading older messages" });
  await expect(retry).toBeVisible();
  await expect(first).toHaveCount(0);
  await retry.click();
  await expect(first).toBeAttached();
});

test("older pages come in above without moving what the operator reads", async ({ browser }) => {
  await visitor(browser, server, "/pricing", "Where did order 5512 go?");
  // The newest page holds steps 11 to 110, and the page before it the rest.
  for (let reply = 1; reply <= 110; reply++) await server.reply(`Tracking 5512, step ${reply}`);
  const owner = await signedIn(browser, server, "owner@example.com");
  const held = Promise.withResolvers<void>();
  let requests = 0;
  await owner.route(/\/messages\?before=\d/, async (route) => {
    requests++;
    await held.promise;
    await route.continue();
  });
  await owner.locator(".row", { hasText: "Tracking 5512, step 110" }).click();
  await expect(owner.locator(".msg", { hasText: "Tracking 5512, step 110" })).toBeInViewport();
  expect(requests).toBe(0);
  const read = owner.locator(".msg", { hasText: /Tracking 5512, step 30$/ });
  await read.scrollIntoViewIfNeeded();
  // The log knows it is scrolled up, so it no longer follows the newest line.
  await expect(owner.getByRole("button", { name: "Go to the newest message" })).toBeVisible();
  await expect.poll(() => requests).toBe(1);
  const top = await read.evaluate((line) => line.getBoundingClientRect().top);
  // A new message must arrive even when the previous page has stalled.
  try {
    await server.visitorBurst(["The parcel just arrived"]);
    await expect(owner.locator(".log .msg").last()).toHaveText("The parcel just arrived");
  } finally {
    held.resolve();
  }
  await expect(owner.locator(".msg", { hasText: "Where did order 5512 go?" })).toBeAttached();
  expect(await read.evaluate((line) => line.getBoundingClientRect().top)).toBeCloseTo(top, 0);
});

test("reopening a recent conversation shows one page before its changes arrive", async ({
  browser,
}) => {
  await server.seedConversations(2, "recent");
  await server.visitorBurst(Array.from({ length: 110 }, (_, n) => `Update ${n}`));
  const owner = await signedIn(browser, server, "owner@example.com");
  const latest = owner.locator(".row", { hasText: "Update 109" });
  await latest.click();
  const messages = owner.locator(".log .msg");
  await expect(messages.last()).toHaveText("Update 109");
  await owner.locator(".log").evaluate((log) => log.scrollTo(0, 0));
  await expect(messages).toHaveCount(111);
  await owner.locator(".row", { hasText: "recent message 0" }).click();
  await expect(messages).toHaveText(["recent message 0"]);

  const held = Promise.withResolvers<void>();
  await owner.route("**/messages?*", async (route) => {
    await held.promise;
    await route.continue();
  });
  const request = owner.waitForRequest("**/messages?*");
  await latest.click();
  try {
    expect((await request).url()).toMatch(/messages\?changesAfter=\d+\.\d+$/);
    await expect(messages).toHaveCount(100);
    await expect(messages.last()).toHaveText("Update 109");
    await server.visitorBurst(["Update 110"]);
  } finally {
    held.resolve();
  }
  await expect(messages.last()).toHaveText("Update 110");
  await owner.locator(".log").evaluate((log) => log.scrollTo(0, 0));
  await expect(messages).toHaveCount(112);
  await expect(messages.first()).toHaveText("recent message 1");
});

test("a find mark never runs across paragraphs", async ({ browser }) => {
  await visitor(browser, server, "/pricing", "Three paragraphs, please");
  await server.reply("Your refund is on its way\n\nre\n\nfund");
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Your refund is on its way" }).click();
  await owner.locator(".log").click();
  await owner.keyboard.press("f");
  await owner.getByRole("textbox", { name: "Find in this conversation" }).fill("refund");
  await expect(owner.locator(".find-count")).toHaveText("1 of 1");
  await expect.poll(() => owner.evaluate(() => CSS.highlights.get("find-now")?.size ?? 0)).toBe(1);
});

test("a visitor who never chatted stores nothing and reports no page", async ({ page }) => {
  const reports: string[] = [];
  page.on("request", (request) => {
    if (/\/v1\/widget\/[^/]+\/(page|visitors)$/.test(request.url())) reports.push(request.url());
  });
  await page.goto(`${server.hostOrigin}/app`);
  await page.locator("#go").click();
  // Opening the chat and closing it is not using it.
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await page.getByRole("button", { name: "Close chat" }).click();
  await page.evaluate(() => {
    const api = (globalThis as { Dinghy?: { reset(): void } }).Dinghy;
    api?.reset();
  });
  await page.waitForTimeout(1000);
  expect(reports).toEqual([]);
  const stored = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    cookies: document.cookie,
  }));
  expect(stored).toEqual({ local: [], session: [], cookies: "" });
});

test("the operator sees the pages the visitor went through, newest first", async ({ browser }) => {
  const customer = await visitor(browser, server, "/app", "Which plan do I have?");
  // The widget waits a moment after a change of address, for the new title.
  const reported = customer.waitForRequest(
    (request) =>
      request.url().endsWith("/page") && request.postData()?.includes("Billing") === true,
  );
  await customer.locator("#go").click();
  await reported;
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.locator(".row", { hasText: "Which plan do I have?" }).click();
  const journey = owner.getByRole("region", { name: "Pages visited" });
  await expect(journey.getByRole("link")).toHaveText(["Billing settings", "App"]);
  const newest = journey.getByRole("link").first();
  await expect(newest).toHaveAttribute("href", `${server.hostOrigin}/app/settings`);
  await expect(newest).toHaveAttribute("target", "_blank");
  await expect(newest).toHaveAttribute("rel", "noopener noreferrer");
  await expect(journey.locator("time").first()).toHaveText(/now|sec|min|0/);
});

test("the Analytics page shows the workspace's numbers for the chosen period", async ({
  browser,
}) => {
  await visitor(browser, server, "/pricing", "Counting this one");
  await server.reply("Answered.");
  const guide = `${server.hostOrigin}/guides/how-to-answer-every-question-before-a-visitor-leaves-the-page`;
  await server.seedSiteHours([
    { hoursAgo: 3, visits: 12, pages: { [guide]: 9, [`${server.hostOrigin}/pricing`]: 4 } },
    // In the 7 days before the last 7, to compare with.
    { hoursAgo: 10 * 24, visits: 2 },
    // In the 30 days before the last 30, to compare with.
    { hoursAgo: 40 * 24, visits: 6 },
    // Counted before those 30 days began, so they have numbers.
    { hoursAgo: 65 * 24, visits: 1 },
  ]);
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.getByRole("button", { name: "Analytics" }).click();
  const page = owner.getByRole("region", { name: "Analytics" });
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
  const zone = await owner.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await expect(page.getByText(`in ${zone} time`)).toBeVisible();
  const stats = page.getByRole("region", { name: "Key numbers" });
  const started = stats.locator(".stat", { hasText: "Conversations" }).locator(".stat-value");
  await expect(started).toHaveText(/^[1-9]\d*$/);
  await expect(stats.getByRole("heading", { name: "Median first reply" })).toBeVisible();
  await expect(stats.getByText(/^\d+ of \d+ got a reply$/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "What happened to them" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Who replies first" })).toBeVisible();
  await expect(page.locator(".day-bar")).toHaveCount(30);
  // The plot fills the row even when the outcome breakdown is taller.
  const dailyCard = page.locator(".chart-card").filter({ has: owner.locator(".day-bars") });
  const spaceBelow = await dailyCard.evaluate((card) => {
    const counts = card.querySelector("summary");
    if (!counts) throw new Error("Missing daily counts");
    return card.getBoundingClientRect().bottom - counts.getBoundingClientRect().bottom;
  });
  expect(spaceBelow).toBeLessThan(32);
  await expect(page.locator(".heat-cell")).toHaveCount(7 * 24);
  await expect(page.locator(".heat-cell.peak")).toHaveCount(1);

  // An explanation shows on focus, and Escape hides it.
  const help = stats.getByRole("button", { name: /^Half of answered conversations/ });
  await help.focus();
  await expect(page.locator(".chart-tip")).toContainText("Half of answered conversations");
  await owner.keyboard.press("Escape");
  await expect(page.locator(".chart-tip")).toHaveCount(0);
  // The pointer on a day of the small line shows its count and date.
  await stats.locator(".spark-point").last().hover();
  await expect(page.locator(".chart-tip")).toContainText(/\d+ conversations?/);
  await picture(owner, "analytics");

  // Your site, in its own tab: its numbers against the 30 days before, then the top pages and
  // sources.
  await page.getByRole("radio", { name: "Your site" }).check();
  const site = page;
  await expect(page.locator(".day-bar")).toHaveCount(0);
  const visits = site.locator(".stat").first();
  await expect(visits.locator(".stat-value")).toHaveText(/^1[4-9]$/);
  await expect(visits.locator(".stat-change")).toContainText("vs previous 30 days");
  await expect(site.locator(".stat", { hasText: "Chat rate" })).toContainText(/chats? from/);
  // The seeded hour's 4, unless a live tab of another test made a busier minute.
  await expect(
    site.locator(".stat", { hasText: "Busiest moment" }).locator(".stat-value"),
  ).toHaveText(/^\d+$/);
  await expect(site.locator(".chart-card", { hasText: "Top pages" })).toContainText("/guides/");
  await expect(site.locator(".chart-card", { hasText: "Top sources" })).toContainText(
    "news.example.org",
  );
  await picture(owner, "analytics-site");

  await page.getByRole("radio", { name: "7 days" }).check();
  await expect(page.getByRole("radio", { name: "7 days" })).toBeChecked();
  await expect(visits.locator(".stat-change")).toContainText("vs previous 7 days");

  // On a phone, a long page ends in an ellipsis and nothing scrolls sideways.
  await owner.setViewportSize({ width: 390, height: 844 });
  const name = site
    .locator(".chart-card", { hasText: "Top pages" })
    .locator(".replier-name")
    .first();
  expect(await name.evaluate((label) => label.scrollWidth > label.clientWidth)).toBe(true);
  const overflow = await owner.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll<HTMLElement>(".page, .page-body")]
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => element.className || element.tagName),
  );
  expect(overflow).toEqual([]);
  await picture(owner, "analytics-phone-site");
  await page.getByRole("radio", { name: "Conversations" }).check();
  await expect(page.locator(".day-bar")).toHaveCount(7);
  await picture(owner, "analytics-phone");
});

test("Analytics compares the period with the one just before", async ({ browser }) => {
  // Before the last 7 days, and slower than 5 minutes: 10 minutes.
  await visitor(browser, server, "/pricing", "A question last week");
  await server.reply("Sorry for the wait.");
  await server.backdateLatest(10 * 24, 600);
  await visitor(browser, server, "/pricing", "A question today");
  await server.reply("Right away.");
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.getByRole("button", { name: "Analytics" }).click();
  const page = owner.getByRole("region", { name: "Analytics" });
  const stats = page.getByRole("region", { name: "Key numbers" });
  // The 30 days before the last 30 had no conversations, so nothing compares.
  await expect(stats.locator(".stat-value").first()).toBeVisible();
  await expect(stats.locator(".stat-change")).toHaveCount(0);

  await page.getByRole("radio", { name: "7 days" }).check();
  await expect(page.locator(".day-bar")).toHaveCount(7);
  const median = stats.locator(".stat", { hasText: "Median first reply" }).locator(".stat-change");
  await expect(median).toHaveText(/^↓ .+ faster vs previous 7 days$/);
  await expect(median).toHaveClass(/better/);
  const fast = stats.locator(".stat", { hasText: "Replied within 5 min" }).locator(".stat-change");
  await expect(fast).toHaveText(/^↑ \d+ pts vs previous 7 days$/);
  await expect(fast).toHaveClass(/better/);
  await expect(
    stats.locator(".stat", { hasText: "Conversations" }).locator(".stat-change"),
  ).toContainText("vs previous 7 days");
});

test("a message in the open conversation chimes while another page hides it", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/pricing", "First question");
  const owner = await signedIn(browser, server, "owner@example.com");
  // Counts each chime, which starts its notes with an oscillator.
  await owner.evaluate(() => {
    const counted = globalThis as { chimes?: number };
    counted.chimes = 0;
    const original = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      counted.chimes = (counted.chimes ?? 0) + 1;
      return original.call(this);
    };
  });
  await owner.locator(".row", { hasText: "First question" }).click();
  await expect(owner.locator(".thread .msg.visitor", { hasText: "First question" })).toBeVisible();
  await owner.getByRole("button", { name: "Analytics" }).click();
  await expect(owner.getByRole("heading", { name: "Analytics" })).toBeVisible();
  await say(customer, "Are you there?");
  await expect
    .poll(() => owner.evaluate(() => (globalThis as { chimes?: number }).chimes ?? 0))
    .toBeGreaterThan(0);
});
