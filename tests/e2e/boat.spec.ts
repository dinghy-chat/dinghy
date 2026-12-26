import { gzipSync } from "node:zlib";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openLink } from "./links.ts";

const tag = (attributes = "") =>
  `<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" ${attributes} async></script>`;

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    // The boat launcher, since the default is the bubble.
    "/plain": { html: `<!doctype html><title>Host</title>${tag('data-launcher="boat"')}` },
    "/plain2": { html: `<!doctype html><title>Host</title>${tag()}` },
    "/no-mascot": {
      html: `<!doctype html><title>Host</title>${tag('data-mascot="false" data-launcher="boat"')}`,
    },
    "/bubble": { html: `<!doctype html><title>Host</title>${tag('data-launcher="bubble"')}` },
    "/themed": {
      html: `<!doctype html><title>Host</title>${tag('data-primary="#112233" data-accent="#f0e000" data-launcher="boat"')}`,
    },
    "/bad-theme": {
      html: `<!doctype html><title>Host</title>${tag('data-primary="red" data-accent="#12"')}`,
    },
    "/strict": {
      html: `<!doctype html><title>Host</title>${tag()}`,
      csp: "default-src 'none'; script-src {{API}}; style-src 'none'; connect-src {{API}}; img-src {{API}}",
    },
  });
  await server.createOperator("anna@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

async function openWidget(browser: Browser, path = "/plain", options = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}${path}`);
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page.locator(".scene")).toBeVisible();
  return page;
}

const sendMessage = async (page: Page, text: string) => {
  await page.getByRole("textbox", { name: "Your message" }).fill(text);
  await page.getByRole("textbox", { name: "Your message" }).press("Enter");
};

test.describe("chat availability and the empty scene", () => {
  test("no team online", async ({ browser }) => {
    const page = await openWidget(browser);
    const scene = page.locator(".scene.away");
    await expect(scene).toContainText("Away, we reply");
    await expect(scene.locator("canvas")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Play with the gull" })).toBeVisible();
    await page.context().close();
  });

  test("sending", async ({ browser }) => {
    const page = await openWidget(browser);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/messages", async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await sendMessage(page, "Held on its way");
    await expect(page.locator(".state")).toHaveText("Sending...");
    await expect(page.locator(".scene")).toContainText("Away");
    release();
    await expect(page.locator(".state")).toHaveCount(0);
    await page.context().close();
  });

  test("connection lost", async ({ browser }) => {
    const page = await openWidget(browser);
    await sendMessage(page, "Before the outage");
    await expect(page.locator(".state")).toHaveCount(0);
    // Every new stream fails, so the reloaded page cannot connect.
    await page.route("**/stream*", (route) => route.abort());
    await page.reload();
    // The chat was open, so it opens again after the reload.
    await expect(page.locator(".notice")).toContainText("Reconnecting...");
    await expect(page.locator(".scene")).toContainText("Away");
    await page.context().close();
  });

  test("the team stays online when a reply arrives", async ({ browser }) => {
    const operatorContext = await browser.newContext();
    const operator = await operatorContext.newPage();
    await openLink(operator, await server.signInLink("anna@example.com"));
    await expect(operator.getByRole("button", { name: "Your account" })).toBeVisible();

    const page = await openWidget(browser, "/plain2");
    await expect(page.locator(".scene.waiting")).toContainText("Online");
    await sendMessage(page, "Is anyone there?");
    await operator.locator(".row", { hasText: "Is anyone there?" }).click();
    await operator.getByRole("textbox", { name: "Your reply" }).fill("Yes, I am here.");
    await operator.getByRole("textbox", { name: "Your reply" }).press("Enter");
    await expect(page.locator(".msg", { hasText: "Yes, I am here." })).toBeVisible();
    await expect(page.locator(".scene.waiting")).toContainText("Online");
    await page.context().close();
    await operatorContext.close();
    await server.closeConversations();
  });

  test("an empty inbox in the operator app", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openLink(page, await server.signInLink("anna@example.com"));
    // The list's buoy, and the gull in the pane beside it, each with words that say the same.
    const empty = page.locator(".list-empty");
    await expect(empty.locator("canvas")).toBeVisible();
    await expect(empty.locator("b")).not.toBeEmpty();
    const pane = page.locator(".gull-pane");
    await expect(pane.getByRole("img", { name: /^A gull/ })).toBeVisible();
    await expect(pane.getByRole("heading", { level: 3 })).not.toBeEmpty();
    await context.close();
  });
});

test("an empty chat with an unknown team shows the empty state", async ({ browser }) => {
  const page = await openWidget(browser);
  // A failed answer means unknown, which must not show as away.
  await page.route("**/presence", (route) => route.abort());
  await page.reload();
  await page.getByRole("button", { name: "Open chat" }).click();
  const scene = page.locator(".scene.empty-state");
  await expect(scene).toContainText("We will reply here");
  await expect(page.getByText("Send us a message.")).toHaveCount(1);
  await page.context().close();
});

test("the desktop panel can reopen during its exit without losing the draft", async ({
  browser,
}) => {
  const page = await openWidget(browser);
  const panel = page.locator(".panel");
  await expect(panel).toHaveCSS("width", "400px");
  await expect(panel).toHaveCSS("height", "620px");
  const input = page.getByRole("textbox", { name: "Your message" });
  await input.fill("Still writing");
  await page.evaluate(async () => {
    const api = window.Dinghy;
    if (!api || !("close" in api)) throw new Error("Chat did not load");
    api.close();
    await new Promise(requestAnimationFrame);
    api.open();
  });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Still writing");
  await expect(panel).toHaveJSProperty("inert", false);
  await page.context().close();
});

test.describe("animations that rest", () => {
  /** Whether each animation of `selector` ends, after a whole number of swings there and back. */
  const rests = (page: Page, selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((svg) =>
        svg.getAnimations({ subtree: true }).map((animation) => {
          const { iterations = Infinity, direction } = animation.effect?.getTiming() ?? {};
          return iterations % (direction === "alternate" ? 2 : 1) === 0;
        }),
      );

  test("the boat launcher bobs a few times on a customer's page", async ({ browser }) => {
    const page = await browser.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await expect(page.locator(".launcher.boat")).toBeVisible();
    expect(await rests(page, ".launcher.boat svg")).toEqual([true]);
    await page.close();
  });

  test("the sails of the sidebar's logo fill a few times", async ({ browser }) => {
    // A narrower window folds the sidebar, which hides the logo.
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await openLink(page, await server.signInLink("anna@example.com"));
    await expect(page.locator(".gull-pane canvas")).toBeVisible();
    expect(await rests(page, ".side .logo svg")).toEqual([true, true]);
    await page.close();
  });
});

test.describe("reduced motion", () => {
  const widgetFrame = (page: Page) =>
    page
      .locator(".pond canvas")
      .first()
      .evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());

  test("the empty chat gull flies a loop and leaves when a message is sent @smoke", async ({
    browser,
  }) => {
    const page = await openWidget(browser);
    const gull = page.getByRole("button", { name: "Play with the gull" });
    await expect(gull).toBeVisible();
    const first = await widgetFrame(page);
    await expect.poll(() => widgetFrame(page)).not.toBe(first);
    await gull.focus();
    for (let press = 0; press < 3; press++) await gull.press("Enter");
    await expect(page.locator(".pond .gull-flyer")).toBeVisible();
    await sendMessage(page, "Hello!");
    await expect(gull).toHaveCount(0);
    await page.context().close();
  });

  test("the empty chat draws at most 30 frames per second", async ({ browser }) => {
    const page = await openWidget(browser);
    await expect(page.getByRole("button", { name: "Play with the gull" })).toBeVisible();
    const frames = await page
      .locator(".pond canvas")
      .first()
      .evaluate(async (canvas) => {
        const ctx = (canvas as HTMLCanvasElement).getContext("2d");
        if (!ctx) throw new Error("Missing drawing context");
        const clear = ctx.clearRect.bind(ctx);
        let count = 0;
        ctx.clearRect = (...args) => {
          count++;
          clear(...args);
        };
        const start = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        ctx.clearRect = clear;
        return (count * 1000) / (performance.now() - start);
      });
    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThanOrEqual(31);
    await page.context().close();
  });

  test("two taps on the pond send the gull after a fish", async ({ browser }) => {
    const page = await openWidget(browser);
    const pond = page.getByRole("button", { name: "Play with the gull" });
    await pond.click({ position: { x: 120, y: 126 } });
    await expect(pond.locator(".gull-flyer")).toBeHidden();
    await pond.click({ position: { x: 120, y: 126 } });
    await expect(pond.locator(".gull-flyer")).toBeVisible();
    await expect(pond.locator(".gull-flyer")).toBeHidden();
    await page.context().close();
  });

  test("reduced motion keeps the empty chat still", async ({ browser }) => {
    const page = await openWidget(browser, "/plain", { reducedMotion: "reduce" });
    await expect(page.locator(".pond")).toBeVisible();
    await page.waitForTimeout(100);
    const still = await widgetFrame(page);
    await page.waitForTimeout(400);
    expect(await widgetFrame(page)).toBe(still);
    await page.getByRole("button", { name: "Close chat" }).click();
    await expect(page.getByRole("button", { name: "Open chat" })).toBeFocused();
    await expect(page.locator(".panel")).toHaveCount(0);
    await page.context().close();
  });

  test("an unavailable illustration leaves the chat usable", async ({ browser }) => {
    const page = await browser.newPage();
    await page.route("**/gull.js", (route) => route.abort());
    await page.goto(`${server.hostOrigin}/plain`);
    await page.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByText("Send us a message. We will reply here.")).toBeVisible();
    await sendMessage(page, "Still here");
    await expect(page.locator(".msg.mine")).toHaveText("Still here");
    await page.close();
  });

  // The gull's scene is a canvas, so a frame of it is its pixels.
  const gullFrame = (page: Page) =>
    page.getByRole("img", { name: /^A gull/ }).evaluate((canvas) => {
      return (canvas as HTMLCanvasElement).toDataURL();
    });

  const isDrawn = (page: Page) =>
    page.getByRole("img", { name: /^A gull/ }).evaluate((canvas) => {
      const drawn = canvas as HTMLCanvasElement;
      const blank = document.createElement("canvas");
      blank.width = drawn.width;
      blank.height = drawn.height;
      return drawn.toDataURL() !== blank.toDataURL();
    });

  test("the operator app's gull moves by default", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openLink(page, await server.signInLink("anna@example.com"));
    const first = await gullFrame(page);
    await expect.poll(() => gullFrame(page)).not.toBe(first);
    await context.close();
  });

  test("the operator app's gull keeps still too, and still squawks when clicked", async ({
    browser,
  }) => {
    // A pane this wide fits the gull at its first scale, so no resize redraws it.
    const context = await browser.newContext({
      reducedMotion: "reduce",
      viewport: { width: 1600, height: 900 },
    });
    const page = await context.newPage();
    await openLink(page, await server.signInLink("anna@example.com"));
    // The canvas shows before its first frame is drawn.
    await expect.poll(() => isDrawn(page)).toBe(true);
    const still = await gullFrame(page);
    await page.waitForTimeout(400);
    expect(await gullFrame(page)).toBe(still);
    // The gull stands in the middle of its 110 art pixels, its head 32 from the top.
    const gull = page.getByRole("img", { name: /^A gull/ });
    const pixel = ((await gull.boundingBox())?.width ?? 0) / 110;
    await gull.click({ position: { x: 55 * pixel, y: 32 * pixel } });
    await expect.poll(() => gullFrame(page)).not.toBe(still);
    // Once the squawk is over, the gull keeps still again.
    await page.waitForTimeout(800);
    const after = await gullFrame(page);
    await page.waitForTimeout(400);
    expect(await gullFrame(page)).toBe(after);
    await context.close();
  });
});

test.describe("the host's options", () => {
  test("mascot off keeps the greeting and skips the illustration", async ({ browser }) => {
    const page = await openWidget(browser, "/no-mascot");
    await expect(page.locator(".scene")).toContainText(/Away, we reply|Online/);
    await expect(page.locator(".pond")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        performance.getEntriesByType("resource").some((r) => r.name.endsWith("/gull.js")),
      ),
    ).toBe(false);
    // The launcher is a setting of its own.
    await expect(page.locator(".launcher.boat")).toHaveCount(1);
    await page.context().close();
  });

  test("a host's color stays on the visitor's messages in dark mode", async ({ browser }) => {
    const page = await openWidget(browser, "/themed", { colorScheme: "dark" });
    await sendMessage(page, "Dark and themed");
    const mine = page.locator(".msg.mine", { hasText: "Dark and themed" });
    await expect(mine).toHaveCSS("background-color", "rgb(17, 34, 51)");
    await page.context().close();
  });

  test("theme colors reach the header and the launcher", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route("**/presence", (route) => route.abort());
    await page.goto(`${server.hostOrigin}/themed`);
    await page.getByRole("button", { name: "Open chat" }).click();
    await expect(page.locator(".scene.empty-state")).toBeVisible();
    const background = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await background(".head")).toBe("rgb(17, 34, 51)");
    const color = await page
      .locator(".head")
      .evaluate((element) => getComputedStyle(element).color);
    expect(color).toBe("rgb(255, 255, 255)");
    const launcherSail = await page
      .locator(".launcher path.s")
      .evaluate((element) => getComputedStyle(element).fill);
    expect(launcherSail).toBe("rgb(240, 224, 0)");
    await page.context().close();
  });

  test("the bubble launcher has no boat", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/bubble`);
    const launcher = page.getByRole("button", { name: "Open chat" });
    await expect(launcher.locator("svg")).toBeVisible();
    await expect(launcher.locator("path.s")).toHaveCount(0);
    await context.close();
  });

  test("a color in another format is ignored", async ({ browser }) => {
    const page = await openWidget(browser, "/bad-theme");
    const background = await page
      .locator(".head")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(background).toBe("rgb(11, 34, 57)");
    await expect(page.locator(".panel")).toBeVisible();
    await page.context().close();
  });

  test("the optional illustration stays within its gzip budget", async ({ request }) => {
    const asset = await request.get(`${server.apiOrigin}/widget/gull.js`);
    expect(asset.status()).toBe(200);
    expect(asset.headers()["access-control-allow-origin"]).toBe("*");
    expect(gzipSync(await asset.body()).length).toBeLessThanOrEqual(6150);
  });

  test("the interactive gull draws under a strict CSP with no violation", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const violations: string[] = [];
    page.on("console", (message) => {
      if (
        message.text().includes("Content Security Policy") &&
        !message.text().includes("favicon")
      ) {
        violations.push(message.text());
      }
    });
    await page.goto(`${server.hostOrigin}/strict`);
    await page.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByRole("button", { name: "Play with the gull" })).toBeVisible();
    expect(violations).toEqual([]);
    await context.close();
  });
});
