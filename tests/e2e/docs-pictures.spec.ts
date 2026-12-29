import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openLink } from "./links.ts";
import { openSettings } from "./settings.ts";

// Takes the pictures in the docs. It is not a test, so it runs only by hand:
//   RECORD_PICTURES=<directory> bun x playwright test docs-pictures --project=chromium
const directory = process.env.RECORD_PICTURES;

// The visitor's page, served by the browser itself under a real-looking address, so the inbox shows
// where the chat started instead of a test port.
const SITE = "https://acme.example";
const hostPage = `<!doctype html><title>Acme pricing</title>
<body style="margin:0;font:16px system-ui;background:#f6f7f9;color:#1d2433">
<header style="display:flex;gap:24px;align-items:center;padding:20px 32px;background:#fff;border-bottom:1px solid #e5e8ee">
<strong style="font-size:20px">Acme</strong><span>Product</span><span>Pricing</span><span>Docs</span></header>
<main style="padding:40px 32px"><h1 style="margin:0 0 8px;font-size:30px">Simple pricing</h1>
<p style="margin:0 0 28px;color:#5b6475">Export your reports in one click.</p>
<div style="display:flex;gap:16px">
<div style="flex:1;background:#fff;border:1px solid #e5e8ee;border-radius:12px;padding:20px"><b>Starter</b><p style="font-size:28px;margin:8px 0">$12</p></div>
<div style="flex:1;background:#fff;border:1px solid #e5e8ee;border-radius:12px;padding:20px"><b>Team</b><p style="font-size:28px;margin:8px 0">$29</p></div>
</div></main>
<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>`;

const VISITOR = { width: 600, height: 760 };
// Wider than the app's 1000 px breakpoint, so the picture shows the sidebar layout.
const OPERATOR = { width: 1100, height: 720 };

function replaceDemoAddress(page: Page, origin: string) {
  return page.locator("pre, code").evaluateAll((blocks, api) => {
    for (const block of blocks) {
      const nodes = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (node.nodeValue?.includes(api)) {
          node.nodeValue = node.nodeValue.replaceAll(api, "https://chat.acme.example");
        }
      }
    }
  }, origin);
}

test("the documentation address keeps the code and its colors", async ({ page }) => {
  await page.setContent(
    '<pre><code><span class="code-string">http://localhost:3000/widget/loader.js</span></code></pre>' +
      '<pre><span class="code-attr">untouched</span></pre>',
  );
  await replaceDemoAddress(page, "http://localhost:3000");
  await expect(page.locator("pre code .code-string")).toHaveText(
    "https://chat.acme.example/widget/loader.js",
  );
  await expect(page.locator("pre .code-attr")).toHaveText("untouched");
});

test("record", async () => {
  if (directory === undefined) return test.skip(true, "Set RECORD_PICTURES to record");
  test.setTimeout(180_000);
  await mkdir(directory, { recursive: true });
  const server = await startE2EServer({ "/": { html: hostPage } });
  await server.createOperator("anna@acme.example");
  // The names a real team would have, instead of the test fixtures'.
  const database = server.owner.$client;
  await database.query("update operator set name = 'Anna' where email = $1", ["anna@acme.example"]);
  await database.query("update workspace set name = 'Acme', allowed_origins = $1 where id = $2", [
    [SITE, server.hostOrigin],
    server.workspace.id,
  ]);
  // A team that has used Dinghy for a while has hidden the Get started steps.
  await database.query("update workspace_member set get_started_dismissed_at = now()");
  const page = await (await fetch(`${server.hostOrigin}/`)).text();
  // The page's address is public and the test server is on 127.0.0.1, which Chrome's private
  // network protection blocks. Only this recording turns it off; a real site never meets it.
  const browser = await chromium.launch({
    args: [
      "--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks",
    ],
  });

  const operatorContext = await browser.newContext({ viewport: OPERATOR, deviceScaleFactor: 2 });
  const operator = await operatorContext.newPage();
  await openLink(operator, await server.signInLink("anna@acme.example"));
  await expect(operator.getByRole("heading", { name: "Acme" })).toBeVisible();

  const visitorContext = await browser.newContext({ viewport: VISITOR, deviceScaleFactor: 2 });
  await visitorContext.route(`${SITE}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: page }),
  );
  const visitor = await visitorContext.newPage();
  await visitor.goto(`${SITE}/pricing`);
  await visitor.getByRole("button", { name: "Open chat" }).waitFor();

  await visitor.getByRole("button", { name: "Open chat" }).click();
  const message = visitor.getByRole("textbox", { name: "Your message" });
  await message.fill("Hi! My export keeps failing.");
  await message.press("Enter");
  await operator.getByText("My export keeps failing.").first().click();
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await reply.fill("Looking now. Which browser do you use?");
  await reply.press("Enter");
  await expect(visitor.getByText("Which browser do you use?")).toBeVisible();
  await message.fill("Firefox, on a Mac.");
  await message.press("Enter");
  await expect(operator.getByText("Firefox, on a Mac.").first()).toBeVisible();

  await visitor.screenshot({ path: join(directory, "widget.png") });
  // A label, as a team would sort this chat.
  await operator.getByRole("button", { name: "Labels", exact: true }).click();
  const labels = operator.getByRole("dialog", { name: "Labels" });
  await labels.getByRole("textbox", { name: "Find or add a label" }).fill("Bug");
  await labels.getByRole("textbox", { name: "Find or add a label" }).press("Enter");
  await expect(labels.getByRole("checkbox", { name: "Bug" })).toBeChecked();
  await operator.keyboard.press("Escape");
  await expect(labels).toBeHidden();
  // No hover state in the pictures.
  await operator.mouse.move(0, 0);
  await operator.screenshot({ path: join(directory, "inbox.png") });
  await openSettings(operator, "Install");
  await operator.getByRole("heading", { name: "Install by hand" }).waitFor();
  // The snippet names the test server's address. A reader should see a real-looking one.
  await replaceDemoAddress(operator, server.apiOrigin);
  await expect(
    operator.locator("pre code .code-string").filter({ hasText: "/widget/loader.js" }),
  ).toContainText("https://chat.acme.example/widget/loader.js");
  await operator.mouse.move(0, 0);
  await operator.screenshot({ path: join(directory, "settings.png"), fullPage: true });

  await visitorContext.close();
  await operatorContext.close();
  await browser.close();
  await server.stop();
});
