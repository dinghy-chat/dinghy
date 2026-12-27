import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, SNIPPET, say, visitor } from "./chat.ts";
import { showStatus } from "./filters.ts";
import { signedIn } from "./links.ts";

// Motion shows what changed. It must never move what the operator reads, or play for a device that
// asks for less of it.

declare global {
  interface Window {
    /** Each element the app moved, by its words, and how. */
    moves: { text: string; frames: string }[];
  }
}

const PATH = "/pricing";
let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    [PATH]: { html: `<!doctype html><title>Host</title><h1>Pricing</h1>${SNIPPET}` },
  });
  await server.createOperator("alice@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async () => {
  await server.closeConversations();
});

const rows = (page: Page) => page.locator(".list .rows .row[data-conversation]");

/** Notes each motion the app starts from now on. */
const watchMoves = (page: Page) =>
  page.evaluate(() => {
    window.moves = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      window.moves.push({ text: this.textContent ?? "", frames: JSON.stringify(frames) });
      return animate.call(this, frames, options);
    };
  });

const movesOf = (page: Page, text: string) =>
  page.evaluate(
    (words) => window.moves.filter((one) => one.text.includes(words)).map((one) => one.frames),
    text,
  );

/** Keeps each fading copy for `holdMs`, so a test can look at it. */
const holdCopies = (page: Page, holdMs: number) =>
  page.evaluate((hold) => {
    window.setTimeout = new Proxy(window.setTimeout, {
      apply: (target, self, [run, ms, ...rest]) =>
        Reflect.apply(target, self, [run, ms === 120 ? hold : ms, ...rest]),
    });
  }, holdMs);

/** The places an element shows at, frame by frame, while `act` runs and for half a second after. */
async function placesDuring(page: Page, selector: string, act: () => Promise<void>) {
  const stop = await page.evaluateHandle((query) => {
    const seen: number[] = [];
    const element = document.querySelector(query);
    let isOn = true;
    const look = () => {
      const top = element ? Math.round(element.getBoundingClientRect().top) : undefined;
      if (top !== undefined && top !== seen.at(-1)) seen.push(top);
      if (isOn) requestAnimationFrame(look);
    };
    look();
    return () => {
      isOn = false;
      return seen;
    };
  }, selector);
  await act();
  await page.waitForTimeout(500);
  return stop.evaluate((end) => end());
}

test("a chat glides up when its visitor writes, and another filter shows its rows at once", async ({
  browser,
}) => {
  const first = await visitor(browser, server, PATH, "First to ask");
  const second = await visitor(browser, server, PATH, "Second to ask");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(rows(operator)).toHaveText([/Second to ask/, /First to ask/]);
  await watchMoves(operator);
  await say(first, "First again");
  await expect(rows(operator)).toHaveText([/First again/, /Second to ask/]);
  expect((await movesOf(operator, "First again")).join()).toContain("translateY(");
  expect((await movesOf(operator, "Second to ask")).join()).toContain("translateY(-");

  await watchMoves(operator);
  await showStatus(operator, "Closed");
  await showStatus(operator, "Open");
  await expect(rows(operator)).toHaveCount(2);
  expect((await movesOf(operator, "ask")).join()).not.toContain("translateY(");
  for (const page of [first, second, operator]) await page.context().close();
});

test("a chat that has to turn back in the middle of its glide does not jump", async ({
  browser,
}) => {
  const first = await visitor(browser, server, PATH, "First to ask");
  const second = await visitor(browser, server, PATH, "Second to ask");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(rows(operator)).toHaveText([/Second to ask/, /First to ask/]);
  const id = await rows(operator).last().getAttribute("data-conversation");
  const row = operator.locator(`[data-conversation="${id}"]`);
  const topOf = () => row.evaluate((element) => element.getBoundingClientRect().top);
  const start = await topOf();
  await operator.evaluate(() => {
    // Slow and even, so the next message comes in the middle.
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const timing = typeof options === "object" ? options : {};
      return animate.call(this, frames, { ...timing, duration: 3000, easing: "linear" });
    };
  });
  const places = await placesDuring(operator, `[data-conversation="${id}"]`, async () => {
    await say(first, "First again");
    await expect(rows(operator)).toHaveText([/First again/, /Second to ask/]);
    await expect.poll(async () => start - (await topOf())).toBeGreaterThan(20);
    await say(second, "Second again");
    await expect(rows(operator)).toHaveText([/Second again/, /First again/]);
  });
  const jumps = places.slice(1).map((place, index) => Math.abs(place - (places[index] ?? place)));
  expect(Math.max(...jumps)).toBeLessThan(15);
  for (const page of [first, second, operator]) await page.context().close();
});

test("a chat that just closed shows once in the Closed list", async ({ browser }) => {
  const other = await visitor(browser, server, PATH, "Still open");
  const customer = await visitor(browser, server, PATH, "All done");
  const operator = await signedIn(browser, server, "alice@example.com");
  await rows(operator).filter({ hasText: "All done" }).click();
  await holdCopies(operator, 20_000);
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await expect(operator.locator(".rows .leaving")).toHaveText(/All done/);
  await showStatus(operator, "Closed");
  await expect(rows(operator).filter({ hasText: "All done" })).toBeVisible();
  expect(await operator.locator(".rows .row", { hasText: "All done" }).count()).toBe(1);
  for (const page of [other, customer, operator]) await page.context().close();
});

test("a row in view stays still when a chat below it moves to the top, twice in a row", async ({
  browser,
}) => {
  const early = await visitor(browser, server, PATH, "Early bird");
  const next = await visitor(browser, server, PATH, "Next bird");
  await server.seedConversations(20, "Crowd");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(rows(operator)).toHaveCount(22);
  const id = await operator.locator(".list").evaluate((list) => {
    list.scrollTop = 600;
    const { top } = list.getBoundingClientRect();
    const seen = [...list.querySelectorAll<HTMLElement>("[data-conversation]")].find(
      (row) => row.getBoundingClientRect().top > top,
    );
    return seen?.dataset.conversation;
  });
  const places = await placesDuring(operator, `[data-conversation="${id}"]`, async () => {
    await Promise.all([say(early, "Early again"), say(next, "Next again")]);
    await expect(rows(operator).first()).toContainText("again");
    await expect(rows(operator).nth(1)).toContainText("again");
  });
  expect(places.length).toBeGreaterThan(0);
  expect(Math.max(...places) - Math.min(...places)).toBeLessThanOrEqual(1);
  for (const page of [early, next, operator]) await page.context().close();
});

test("a reply comes up into its place once, and a message below leaves the reader's place", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, PATH, "Hello there");
  await server.visitorBurst(Array.from({ length: 40 }, (_, index) => `Line ${index}`));
  const operator = await signedIn(browser, server, "alice@example.com");
  await rows(operator).first().click();
  await expect(operator.locator(".log")).toContainText("Line 39");
  await watchMoves(operator);
  await answer(operator, "One moment please");
  const rises = (await movesOf(operator, "One moment please")).filter((one) =>
    one.includes("translateY(10px)"),
  );
  expect(rises).toHaveLength(1);

  const id = await operator.locator(".log").evaluate((log) => {
    log.scrollTop -= 900;
    const { top } = log.getBoundingClientRect();
    return [...log.querySelectorAll("[id^='message-']")].find(
      (line) => line.getBoundingClientRect().top > top,
    )?.id;
  });
  const places = await placesDuring(operator, `[id="${id}"]`, async () => {
    await say(customer, "Are you there?");
    await expect(operator.locator(".log")).toContainText("Are you there?");
  });
  expect(places).toHaveLength(1);
  for (const page of [customer, operator]) await page.context().close();
});

test("a dialog and a menu are gone at once for the keyboard while their copies fade", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, PATH, "Menu please");
  const operator = await signedIn(browser, server, "alice@example.com");
  await rows(operator).first().click();
  await operator.keyboard.press("Escape");
  await operator.getByRole("button", { name: "More actions" }).click();
  await expect(operator.getByRole("menu")).toBeVisible();
  // Read in the same task as the key, before the copy can end.
  const afterEscape = (selector: string) =>
    operator.evaluate((query) => {
      const copy = document.querySelector<HTMLElement>(".leaving");
      return {
        real: document.querySelectorAll(`${query}:not(.leaving)`).length,
        isInert: copy?.inert,
        ids: copy?.querySelectorAll("[id]").length,
      };
    }, selector);
  await holdCopies(operator, 1500);
  await operator.keyboard.press("Escape");
  expect(await afterEscape("[role=menu]")).toEqual({ real: 0, isInert: true, ids: 0 });
  await expect(operator.getByRole("button", { name: "More actions" })).toBeFocused();
  await expect(operator.locator(".leaving")).toHaveCount(0);

  await operator.getByRole("button", { name: "Help", exact: true }).click();
  await operator.getByRole("menuitem", { name: /shortcuts/i }).click();
  await expect(operator.getByRole("dialog")).toBeVisible();
  await expect(operator.locator(".leaving")).toHaveCount(0);
  await operator.keyboard.press("Escape");
  await expect(operator.getByRole("dialog")).toHaveCount(0);
  expect(await afterEscape("dialog")).toEqual({ real: 0, isInert: true, ids: 0 });
  // The page under the copy takes a click.
  await operator.getByRole("button", { name: "More actions" }).click();
  await expect(operator.getByRole("menu")).toBeVisible();
  for (const page of [customer, operator]) await page.context().close();
});

test("a device that asks for less motion gets none", async ({ browser }) => {
  const customer = await visitor(browser, server, PATH, "Keep still");
  const other = await visitor(browser, server, PATH, "Other chat");
  const operator = await signedIn(browser, server, "alice@example.com");
  await operator.emulateMedia({ reducedMotion: "reduce" });
  await watchMoves(operator);
  await say(customer, "Still here");
  await expect(rows(operator)).toHaveText([/Still here/, /Other chat/]);
  await rows(operator).first().click();
  await answer(operator, "On it");
  await operator.getByRole("button", { name: "More actions" }).click();
  await operator.keyboard.press("Escape");
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await expect(rows(operator)).toHaveCount(1);
  expect(await operator.evaluate(() => window.moves)).toEqual([]);
  for (const page of [customer, other, operator]) await page.context().close();
});
