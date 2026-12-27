import { expect, test } from "@playwright/test";

export function siteInteractionTests(site: string) {
  test("modified section clicks keep the current tab on its original URL", async ({ page }) => {
    const url = `${site}/docs/self-hosting`;
    await page.goto(url);
    const link = page.locator('.docs-toc a[href="#settings"]');
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey"]) {
      await link.evaluate((element, key) => {
        // Suppress the browser's second tab, but let both click handlers run.
        element.addEventListener("click", (event) => event.preventDefault(), { once: true });
        element.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, [key]: true }),
        );
      }, modifier);
      expect(page.url()).toBe(url);
    }
    await link.click();
    await expect(page).toHaveURL(`${url}#settings`);
  });

  test("step badges follow the start of a continued list", async ({ page }) => {
    await page.goto(`${site}/docs/replies-by-email`);
    const step = page.locator('article ol[start="5"] > li').first();
    expect(await step.evaluate((li) => getComputedStyle(li, "::before").content)).toBe(
      "counter(list-item)",
    );
  });

  test("each privacy row names its columns on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${site}/privacy`);
    const rows = page.locator(".doc-table tbody tr");
    expect(await rows.count()).toBeGreaterThan(0);
    for (const row of await rows.all()) {
      const labels = await row
        .locator("td + td")
        .evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell, "::before").content));
      expect(labels).toEqual(['"What for"', '"Where"']);
    }
  });

  test("customer details appear when the panel is taller than three screens", async ({ page }) => {
    await page.setViewportSize({ width: 427, height: 240 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(site);
    const details = page.locator(".customer-chips");
    await details.scrollIntoViewIfNeeded();
    await expect(details).toHaveCSS("opacity", "1");
  });

  test("the SLA ladder distinguishes a met target from a miss", async ({ page }) => {
    await page.goto(`${site}/tools/uptime-calculator?mode=downtime`);
    const passed = page.locator(".viz-rung.is-met .viz-rung-icon").first();
    const missed = page.locator(".viz-rung:not(.is-met) .viz-rung-icon").first();
    await expect(passed).toHaveCSS("color", "rgb(61, 220, 151)");
    await expect(missed).toHaveCSS("color", "rgb(255, 107, 95)");
  });

  test("copying again restarts the button's feedback time", async ({ page }) => {
    await page.goto(`${site}/tools/nps-calculator`);
    await page.clock.install();
    const button = page.locator('[data-share="link"]');
    await button.click();
    await expect(button).toHaveText("Copied");
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.clock.fastForward(1200);
    await button.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    await page.clock.fastForward(800);
    await expect(button).toHaveText("Copied");
    await page.clock.fastForward(1200);
    await expect(button).toHaveText("Copy link");
  });

  test("only a positive handle time links to the staffing calculator", async ({ page }) => {
    await page.goto(`${site}/tools/aht-calculator?chat=0&wrapUp=0&conversations=300`);
    const link = page.locator("a[data-link]");
    await expect(link).not.toHaveAttribute("href");
    await page.locator("#aht-chat").fill("1");
    await link.click();
    await expect(page.locator("#staff-handle")).toHaveValue(String(1 / 300));
    await expect(page.locator("[data-error]")).toBeHidden();
  });
}
