import { expect, type Page, test } from "@playwright/test";
import type { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { say, visitor } from "./chat.ts";
import { signedIn } from "./links.ts";

export function conversationLogTests(getServer: () => Awaited<ReturnType<typeof startE2EServer>>) {
  test("search finds a conversation by its text, and Escape returns to the list", async ({
    browser,
  }) => {
    const server = getServer();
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
    const server = getServer();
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
    const server = getServer();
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
    const server = getServer();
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
    // A photo above can load before the browser reports the log's own scroll to the bottom.
    await log.evaluate((box) => {
      box.querySelector<HTMLElement>(".msg")?.style.setProperty("margin-top", "400px");
      box.dispatchEvent(new Event("scroll"));
    });
    await expect.poll(gap).toBeLessThanOrEqual(1);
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
    const server = getServer();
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
    const server = getServer();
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
    const server = getServer();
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
    const server = getServer();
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

  test("an older page can be retried when only one server ignores before", async ({ browser }) => {
    const server = getServer();
    await server.seedConversations(1, "rollout");
    await server.visitorBurst(Array.from({ length: 105 }, (_, index) => `Part ${index}`));
    const owner = await signedIn(browser, server, "owner@example.com");
    await owner.locator(".row", { hasText: "Part 104" }).click();
    const messages = owner.locator(".log .msg");
    await expect(messages).toHaveCount(100);
    await owner.route(
      /\/messages\?before=\d/,
      (route) => {
        const url = new URL(route.request().url());
        url.search = "?after=0";
        return route.continue({ url: url.href });
      },
      { times: 1 },
    );
    const refresh = owner.waitForResponse("**/messages?changesAfter=*");
    await owner.locator(".log").evaluate((box) => box.scrollTo(0, 0));
    await refresh;
    await owner.getByRole("button", { name: "Retry loading older messages" }).click();
    await expect(messages).toHaveCount(106);
    await expect(messages.first()).toHaveText("rollout message 0");
    await expect(messages.last()).toHaveText("Part 104");
    await owner.context().close();
  });

  test("older pages come in above without moving what the operator reads", async ({ browser }) => {
    const server = getServer();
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
    const server = getServer();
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
    // Follow a copied message link in this tab, then switch before the address loses its fragment.
    await owner.locator(".log .bubble-row").evaluate((row) => {
      location.hash = row.id;
    });

    const held = Promise.withResolvers<void>();
    const older: string[] = [];
    await owner.route("**/messages?*", async (route) => {
      const before = new URL(route.request().url()).searchParams.get("before");
      if (before !== null) older.push(before);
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
    expect(older).toEqual([]);
    await expect(owner.getByText("The original message is not available.")).toHaveCount(0);
    await owner.locator(".log").evaluate((log) => log.scrollTo(0, 0));
    await expect(messages).toHaveCount(112);
    await expect(messages.first()).toHaveText("recent message 1");
  });

  test("a find mark never runs across paragraphs", async ({ browser }) => {
    const server = getServer();
    await visitor(browser, server, "/pricing", "Three paragraphs, please");
    await server.reply("Your refund is on its way\n\nre\n\nfund");
    const owner = await signedIn(browser, server, "owner@example.com");
    await owner.locator(".row", { hasText: "Your refund is on its way" }).click();
    await owner.locator(".log").click();
    await owner.keyboard.press("f");
    await owner.getByRole("textbox", { name: "Find in this conversation" }).fill("refund");
    await expect(owner.locator(".find-count")).toHaveText("1 of 1");
    await expect
      .poll(() => owner.evaluate(() => CSS.highlights.get("find-now")?.size ?? 0))
      .toBe(1);
  });
}
