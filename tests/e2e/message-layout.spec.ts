import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { visitor } from "./chat.ts";
import { signedIn } from "./links.ts";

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

test("long code blocks wrap in the inbox and widget at desktop and phone widths", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "anna@example.com");
  const widget = await visitor(browser, server, "/plain", "What should I send to support?");
  await operator.locator(".row", { hasText: "What should I send to support?" }).click();
  const text = [
    "Bonjour, mon hébergement se termine bientôt et je souhaite conserver mon nom de domaine.",
    `  ${"x".repeat(120)}`,
  ].join("\n");
  await server.reply(["Send this:", "```", text, "```", "Thank you!"].join("\n"));

  for (const page of [operator, widget]) {
    const code = page.locator(".msg pre code");
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(code).toBeVisible();
      await expect(code).toHaveJSProperty("innerText", text);
      expect(await code.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await page.context().close();
  }
});
