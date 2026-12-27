import { expect, type Locator, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signInOn } from "./links.ts";
import { openSettings, settingsList } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const email = "layout@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator(email);
  await server.seedConversations(1, "layout");
});

test.afterAll(async () => {
  await server.stop();
});

async function checkRadioBounds(radios: Locator) {
  await expect(radios.first()).toBeAttached();
  const outside = await radios.evaluateAll((inputs) =>
    inputs
      .filter((input) => {
        const label = input.closest("label")?.getBoundingClientRect();
        const rect = input.getBoundingClientRect();
        return (
          !label ||
          rect.top < label.top ||
          rect.bottom > label.bottom ||
          rect.left < label.left ||
          rect.right > label.right
        );
      })
      .map((input) => input.closest("label")?.textContent),
  );
  expect(outside).toEqual([]);
}

test("phone reports keep the weekday headings aligned and notices clear of the tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInOn(page, server, email);
  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  await page.getByText("Show hourly counts", { exact: true }).click();
  const report = page.getByRole("table", { name: "Busiest hours" });
  const headings = report.getByRole("columnheader");
  await expect(headings).toHaveCount(8);
  await expect(headings.nth(2)).toBeVisible();
  expect(await headings.nth(2).evaluate((el) => getComputedStyle(el).paddingLeft)).toBe(
    await headings.nth(1).evaluate((el) => getComputedStyle(el).paddingLeft),
  );
  await checkRadioBounds(page.locator(".choices input"));
  const tabs = page.getByRole("navigation", { name: "Main menu" });
  const top = await tabs.evaluate((nav) => nav.getBoundingClientRect().top);
  // The live region stays mounted even between notices.
  expect(
    await page.locator(".toasts").evaluate((region) => region.getBoundingClientRect().bottom),
  ).toBeLessThan(top);
  await page.locator(".outcome-inspect").first().click();
  const close = page.getByRole("dialog").getByRole("button", { name: "Close", exact: true });
  const rest = await close.evaluate((el) => getComputedStyle(el).backgroundColor);
  await close.hover();
  await expect(close).not.toHaveCSS("background-color", rest);
});

test("tablet campaign actions follow the name and key", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await signInOn(page, server, email);
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  await page.getByRole("button", { name: "New campaign" }).click();
  const header = page.locator(".campaign-head");
  await expect(header).toBeVisible();
  for (const width of [900, 700, 500]) {
    await page.setViewportSize({ width, height: 800 });
    const context = await header.locator("p").evaluate((el) => el.getBoundingClientRect().bottom);
    expect(
      await header.locator(".page-actions").evaluate((el) => el.getBoundingClientRect().top),
    ).toBeGreaterThanOrEqual(context);
  }
});

test("narrow settings keep the delete row inside the column and color radios inside their swatches", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await signInOn(page, server, email);
  await openSettings(page, "Workspace");
  await expect(page.locator(".danger-zone")).toHaveCSS("margin-left", "0px");
  await settingsList(page).getByRole("link", { name: "Labels", exact: true }).click();
  await page.getByRole("button", { name: "New label" }).click();
  const colors = page.getByRole("dialog").getByRole("radio");
  await checkRadioBounds(colors);
  await colors.first().press("ArrowRight");
  await expect(colors.nth(1)).toBeChecked();
});

test("compact navigation keeps the focused visitor count and a phone map opens the full country list", async ({
  page,
}) => {
  await server.openTabs(
    Array.from({ length: 8 }, (_, index) => ({
      page: server.hostOrigin,
      title: "Home",
      name: `Visitor ${index}`,
      country: "FR",
      referrer: null,
      device: "Mobile",
      timeZone: "Europe/Paris",
    })),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInOn(page, server, email);
  const visitors = page
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: "Visitors", exact: true });
  const count = visitors.locator(".count.live");
  await expect(count).toBeVisible();
  await page.keyboard.press("Tab");
  await visitors.focus();
  expect(await visitors.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  // Finish the delayed shortcut transition before checking the count.
  await count.evaluate((el) => {
    for (const animation of el.getAnimations()) animation.finish();
  });
  await expect(count).toHaveCSS("opacity", "1");
  await visitors.click();
  await page.setViewportSize({ width: 390, height: 844 });
  const map = page.locator(".live-map");
  const france = map.getByRole("button", { name: "France: 8 active tabs" });
  await expect(france).toBeVisible();
  // The land reaches both ends of the marker layer. Ignore the edges with the zoom tools.
  const land = await map.locator(".live-land").screenshot();
  const ends = await page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing canvas context");
    context.drawImage(image, 0, 0);
    return [0, image.height - 8].map((y) => {
      const strip = context.getImageData(image.width / 4, y, image.width / 2, 8);
      // A letterboxed mask leaves a solid strip of sea above and below the land.
      const colors = new Uint32Array(strip.data.buffer);
      return colors.some((color) => color !== colors[0]);
    });
  }, land.toString("base64"));
  expect(ends).toEqual([true, true]);
  await france.hover();
  const card = map.locator(".live-card");
  await expect(card).toContainText("France: 8 active tabs");
  expect(
    await card.evaluate((el) => {
      const bounds = el.closest("figure")?.getBoundingClientRect();
      const preview = el.getBoundingClientRect();
      return bounds && preview.top >= bounds.top && preview.bottom <= bounds.bottom;
    }),
  ).toBe(true);
  await france.click();
  await expect(page.getByRole("heading", { name: "In France" })).toBeVisible();
  await expect(page.locator(".live-row")).toHaveCount(8);
});

test("the note under a dialog's fields lines up with them", async ({ page }) => {
  await signInOn(page, server, email);
  // The demo refuses a save this way.
  await page.route("**/labels", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 403, json: { error: { code: "off_in_demo" } } })
      : route.fallback(),
  );
  await openSettings(page, "Labels");
  await page.getByRole("button", { name: "New label" }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill("Refund");
  await name.press("Enter");
  const note = dialog.getByText("This is turned off in the demo.");
  await expect(note).toBeVisible();
  expect((await note.boundingBox())?.x).toBe((await name.boundingBox())?.x);
});
