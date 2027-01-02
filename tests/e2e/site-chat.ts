import { expect, test } from "@playwright/test";
import { buildWidget } from "../../packages/widget/build.ts";

export function siteChatTests(site: string) {
  test("the homepage opens the real support chat with an empty message", async ({ page }) => {
    const widget = await buildWidget();
    await page.route("https://app.dinghy.chat/widget/*.js*", (route) => {
      const file = new URL(route.request().url()).pathname.slice("/widget/".length);
      return route.fulfill({
        contentType: "application/javascript",
        body: Buffer.from(widget[file] ?? []),
      });
    });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(site);
    const invitation = page.locator(".header-chat");
    await expect(invitation).toBeVisible();
    // Hold the bundle until the visitor moves on to the next link.
    const bundle = Promise.withResolvers<void>();
    await page.route(
      "**/widget/widget.js*",
      async (route) => {
        await bundle.promise;
        await route.fallback();
      },
      { times: 1 },
    );
    await invitation.press("Enter");
    await page.keyboard.press("Tab");
    await expect(page.locator(".header-end").getByRole("link", { name: "Pricing" })).toBeFocused();
    bundle.resolve();
    const message = page.getByRole("textbox", { name: "Your message" });
    await expect(message).toBeVisible();
    await expect(message).toHaveValue("");
    await page.locator("#pricing").scrollIntoViewIfNeeded();
    const scroll = await page.evaluate(() => scrollY);
    await message.press("Escape");
    await expect(invitation).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(scroll);

    await page.setViewportSize({ width: 1280, height: 900 });
    const launcher = page.getByRole("button", { name: "Open chat" });
    await launcher.click();
    await message.press("Escape");
    await expect(launcher).toBeFocused();

    // A failed attempt must not take focus from the launcher when it retries.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await page.route("**/widget/widget.js*", (route) => route.abort(), { times: 1 });
    const failure = page.waitForEvent("requestfailed", (request) =>
      request.url().includes("/widget/widget.js"),
    );
    await invitation.press("Enter");
    await failure;
    await expect(invitation).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await launcher.click();
    await message.press("Escape");
    await expect(launcher).toBeFocused();
  });

  test("the hero rating stays the same on hover", async ({ page }) => {
    await page.goto(site);
    const rating = page.locator(".hero-rating");
    await expect(rating).toHaveText("4.9/5 Trusted by 650+ teams");
    await expect(rating.locator('use[href="#i-star"]')).toHaveCount(5);
    const background = await rating.evaluate((el) => getComputedStyle(el).backgroundColor);
    await rating.hover();
    await expect(rating).toHaveCSS("background-color", background);
  });

  test("the email preview is visible while the visitor types their address", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(site);
    const preview = page.locator(".email-art");
    await preview.scrollIntoViewIfNeeded();
    await expect(preview.locator(".email-box .caret")).toBeAttached();
    await expect(preview.locator(".mail")).toHaveCSS("opacity", "1", { timeout: 1000 });
    await expect(preview.locator(".mail-body")).toHaveCSS("opacity", "1");
  });

  test("the customer quotes appear even in a short window", async ({ page }) => {
    await page.setViewportSize({ width: 1060, height: 300 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(site);
    const quote = page.locator(".quotes figure").first();
    await quote.scrollIntoViewIfNeeded();
    await expect(quote).toBeInViewport();
    await expect(quote).toHaveCSS("opacity", "1");
  });

  test("the footer line reaches the hull and the anchor stays above the sand after resize", async ({
    page,
  }) => {
    await page.goto(`${site}/#footer`);
    const anchor = page.locator(".sea-floor .anchor");
    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: 980 });
      await anchor.scrollIntoViewIfNeeded();
      await expect(anchor).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          page.locator(".chain").evaluate((line: SVGPathElement) => {
            const hull = document.querySelector(".footer-water .boat")?.getBoundingClientRect();
            const matrix = line.getScreenCTM();
            if (!hull || !matrix) return Infinity;
            const tip = line.getPointAtLength(line.getTotalLength()).matrixTransform(matrix);
            return Math.hypot(
              tip.x - (hull.left + hull.width / 2),
              tip.y - (hull.top + hull.height * 0.95),
            );
          }),
        )
        .toBeLessThan(2);
      const bottom = await anchor.evaluate((el) => el.getBoundingClientRect().bottom);
      expect(bottom).toBeLessThan(
        await page.locator(".sand").evaluate((el) => el.getBoundingClientRect().top),
      );
    }
  });

  test.describe("chat on phones", () => {
    test.use({ viewport: { width: 320, height: 800 } });

    test("the import panel fits all the tool names", async ({ page }) => {
      await page.goto(site);
      const overflow = await page
        .locator(".import-tools")
        .evaluate(
          (grid) =>
            Math.max(...Array.from(grid.children, (item) => item.getBoundingClientRect().right)) -
            grid.getBoundingClientRect().right,
        );
      expect(overflow).toBeLessThan(1);
    });

    test("short price bars keep the same scale as the longest bar", async ({ page }) => {
      await page.goto(site);
      const bars = await page.locator(".price-bars i").evaluateAll((items) =>
        items.map((item) => ({
          price: Number(item.textContent?.slice(1)),
          width: item.getBoundingClientRect().width,
        })),
      );
      const longest = bars.reduce((a, b) => (a.price > b.price ? a : b));
      expect(longest.width).toBeGreaterThan(0);
      expect(bars.some((bar) => bar.price < longest.price)).toBe(true);
      for (const bar of bars) {
        expect(bar.width).toBeCloseTo((bar.price / longest.price) * longest.width, 1);
      }
    });

    test("the testimonial row fits each end card and scrolls with the keyboard", async ({
      page,
    }) => {
      await page.goto(site);
      const quotes = page.getByRole("region", { name: "What customers say" });
      const cards = quotes.locator("figure");
      await expect(cards).toHaveCount(9);
      await quotes.focus();
      await expect(quotes).toBeFocused();
      await expect(cards.first()).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => quotes.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      await cards.last().scrollIntoViewIfNeeded();
      await expect(cards.last()).toBeInViewport({ ratio: 1 });
    });

    test("the email reply does not wait for the hidden address form", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto(site);
      const email = page.locator(".email-art");
      await email.scrollIntoViewIfNeeded();
      await expect(email.locator(".widget")).toBeHidden();
      await expect(email.locator(".mail-body")).toHaveCSS("opacity", "1", { timeout: 1500 });
    });

    test("the homepage still offers signup when the chat loader is blocked", async ({ page }) => {
      await page.goto(site);
      await expect(page.locator(".header-chat")).toBeHidden();
      const banner = page.locator("#customers .rating");
      await expect(banner).toContainText("Join 650+ teams");
      await expect(banner.locator("img")).toHaveCount(10);
      const signup = banner.getByRole("link", { name: "Start free trial" });
      await expect(signup).toBeVisible();
      await expect(signup).toHaveAttribute("href", "https://app.dinghy.chat/signup");
    });

    test("the sample chat switches sides and the menu works with a keyboard", async ({ page }) => {
      await page.goto(`${site}/live-chat-widget`);
      const sample = page.locator("#demo");
      await expect(sample.getByText("Flour & Co")).toBeVisible();
      await sample.getByText("Team inbox").click();
      await expect(sample.getByText("Flour & Co")).toBeHidden();
      await expect(sample.getByText("Assigned to Ana")).toBeVisible();
      const menu = page.getByRole("button", { name: "Menu" });
      await menu.click();
      await page.keyboard.press("Tab");
      await expect(page.locator("#main-nav").getByText("Compare")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await expect(page.locator("#main-nav")).toBeHidden();
      await menu.click();
      await page.locator("#main-nav").getByText("Blog").click();
      await expect(page).toHaveURL(`${site}/blog/`);
    });

    for (const path of ["/blog/one-small-server", "/"]) {
      test(`the real chat launcher moves out of the text on phones, on ${path}`, async ({
        page,
      }) => {
        const widget = await buildWidget();
        await page.route("https://app.dinghy.chat/widget/*.js*", (route) => {
          const file = new URL(route.request().url()).pathname.slice("/widget/".length);
          return route.fulfill({
            contentType: "application/javascript",
            body: Buffer.from(widget[file] ?? []),
          });
        });
        await page.goto(site + path);
        const chat = page.locator(".header-chat");
        await expect(chat).toBeVisible();
        await expect(page.locator(".launcher")).toBeHidden();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
        // The launcher is hidden, so the header button takes the keyboard back on close.
        await chat.press("Enter");
        const message = page.getByRole("textbox", { name: "Your message" });
        await expect(message).toBeVisible();
        await message.press("Escape");
        await expect(chat).toBeFocused();
        await page.setViewportSize({ width: 1280, height: 900 });
        await expect(page.locator(".header-chat")).toHaveCount(0);
        await expect(page.locator(".launcher")).toBeVisible();
        // A chat opened from the launcher still returns the keyboard after the screen narrows.
        await page.getByRole("button", { name: "Open chat" }).click();
        await expect(message).toBeVisible();
        await page.setViewportSize({ width: 320, height: 800 });
        await message.press("Escape");
        await expect(chat).toBeFocused();
      });
    }
  });
}
