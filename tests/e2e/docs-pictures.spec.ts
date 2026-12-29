import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DRAFT, openHarborCoffee, parcelPhoto, QUESTION, THANKS } from "./harbor-coffee.ts";
import { conversationId } from "./links.ts";
import { openSettings } from "./settings.ts";
import { input, launcher } from "./widget.ts";

// Takes the pictures in the docs. It is not a test, so it runs only by hand:
//   RECORD_PICTURES=<directory> bun x playwright test docs-pictures --project=chromium
const directory = process.env.RECORD_PICTURES;

const FRAME_WIDTH = 2400;
const CHAT_ADDRESS = "https://chat.harborcoffee.example";

/** Saves what the page's window shows as a WebP, because the photos make a PNG 10 times as large. */
async function takePicture(page: Page, name: string, into: string) {
  const size = page.viewportSize();
  if (size === null) throw new Error("The page has no window size");
  const screen = await page.context().newCDPSession(page);
  const { data } = await screen.send("Page.captureScreenshot", {
    format: "webp",
    quality: 90,
    // Without a clip, Chrome ignores the page's pixel density.
    clip: { x: 0, y: 0, ...size, scale: FRAME_WIDTH / size.width },
  });
  await writeFile(join(into, `${name}.webp`), Buffer.from(data, "base64"));
}

function replaceDemoAddress(page: Page, origin: string) {
  return page.locator("pre, code").evaluateAll(
    (blocks, [api, address]) => {
      for (const block of blocks) {
        const nodes = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
          if (node.nodeValue?.includes(api)) {
            node.nodeValue = node.nodeValue.replaceAll(api, address);
          }
        }
      }
    },
    [origin, CHAT_ADDRESS] as const,
  );
}

test("the documentation address keeps the code and its colors", async ({ page }) => {
  await page.setContent(
    '<pre><code><span class="code-string">http://localhost:3000/widget/loader.js</span></code></pre>' +
      '<pre><span class="code-attr">untouched</span></pre>',
  );
  await replaceDemoAddress(page, "http://localhost:3000");
  await expect(page.locator("pre code .code-string")).toHaveText(
    `${CHAT_ADDRESS}/widget/loader.js`,
  );
  await expect(page.locator("pre .code-attr")).toHaveText("untouched");
});

test("record", async () => {
  if (directory === undefined) return test.skip(true, "Set RECORD_PICTURES to record");
  test.setTimeout(180_000);
  await mkdir(directory, { recursive: true });
  const { server, operator, visitor, suggest, close } = await openHarborCoffee({
    frameWidth: FRAME_WIDTH,
  });

  // A laptop's window, so the chat has its usual size beside the shop's page.
  await visitor.setViewportSize({ width: 1440, height: 900 });
  await operator.setViewportSize({ width: 1200, height: 850 });
  await launcher(visitor).click();
  await visitor
    .getByLabel("Attach an image")
    .first()
    .setInputFiles(await parcelPhoto());
  await input(visitor).fill(QUESTION);
  await input(visitor).press("Enter");
  const row = operator.locator("[data-conversation]", { hasText: QUESTION });
  await row.click();
  await suggest(await conversationId(row), DRAFT);
  await operator.locator(".sugg").getByRole("button", { name: "Send" }).click();
  await expect(visitor.getByText("A new bag ships today")).toBeVisible();
  await input(visitor).fill(THANKS);
  await input(visitor).press("Enter");
  await expect(operator.locator(".bubble-row", { hasText: THANKS })).toBeVisible();
  await expect(visitor.getByText("Sending")).toHaveCount(0);
  await takePicture(visitor, "widget", directory);

  // No hover state in the pictures.
  await operator.mouse.move(0, 0);
  await takePicture(operator, "inbox", directory);

  await openSettings(operator, "Install");
  await operator.getByRole("heading", { name: "Install by hand" }).waitFor();
  // The snippet names the test server's address. A reader should see a real-looking one.
  await replaceDemoAddress(operator, server.apiOrigin);
  await expect(
    operator.locator("pre code .code-string").filter({ hasText: "/widget/loader.js" }),
  ).toContainText(`${CHAT_ADDRESS}/widget/loader.js`);
  await operator.mouse.move(0, 0);
  await takePicture(operator, "settings", directory);
  await close();
});
