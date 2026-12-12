import { readFile } from "node:fs/promises";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openInbox, openWidget, say } from "./chat.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';
const PDF = Buffer.from("%PDF-1.7\nOrder 1042\n%%EOF\n");
const pdfFile = { name: "Order 1042.pdf", mimeType: "application/pdf", buffer: PDF };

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

test("a PDF from the visitor downloads in the operator app, and never opens in place @smoke", async ({
  browser,
}) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.getByLabel("Attach an image or a file").first().setInputFiles(pdfFile);
  await widget.getByRole("button", { name: "Send", exact: true }).click();
  await expect(widget.locator(".doc.mine")).toContainText("Order 1042.pdf");
  await expect(widget.locator(".doc.mine")).toContainText("1 kB");

  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  await expect(operator.locator(".row").first()).toContainText("Order 1042.pdf");
  const link = operator.locator(".file-link", { hasText: "Order 1042.pdf" });
  await expect(link).toContainText("1 kB");
  const [download] = await Promise.all([operator.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("Order 1042.pdf");
  expect(await readFile(await download.path())).toEqual(PDF);
  await widgetContext.close();
  await operatorContext.close();
});

test("an operator's file reaches the visitor as a download", async ({ browser }) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.getByRole("textbox", { name: "Your message" }).fill("Can you send the invoice?");
  await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(widget.locator(".state", { hasText: "Sending" })).toHaveCount(0);

  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  await expect(operator.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  await operator.getByLabel("Attach an image or a file").first().setInputFiles(pdfFile);
  await expect(operator.locator(".staged-file")).toContainText("Order 1042.pdf");
  await operator.getByRole("button", { name: "Send", exact: true }).click();
  await expect(operator.locator(".file-link")).toContainText("Order 1042.pdf");

  const line = widget.locator(".doc:not(.mine)", { hasText: "Order 1042.pdf" });
  await expect(line).toBeVisible();
  const [download] = await Promise.all([widget.waitForEvent("download"), line.click()]);
  expect(download.suggestedFilename()).toBe("Order 1042.pdf");
  await widgetContext.close();
  await operatorContext.close();
});

/** A new visitor's message, and an operator on its conversation, with a file waiting to go. */
async function fileWaiting(browser: Browser, question: string) {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await say(widget, question);
  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row", { hasText: question }).click();
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await expect(reply).toBeVisible();
  await operator.getByLabel("Attach an image or a file").first().setInputFiles(pdfFile);
  await expect(operator.locator(".staged-file")).toHaveCount(1);
  const close = async () => {
    await widgetContext.close();
    await operatorContext.close();
  };
  return { widget, operator, reply, close };
}

/** The visitor's file from the team comes before the words, both shown. */
async function expectFileThenText(widget: Page, text: string) {
  const file = widget.locator(".doc:not(.mine)", { hasText: "Order 1042.pdf" });
  const words = widget.getByText(text, { exact: true });
  await expect(file).toHaveCount(1);
  await expect(words).toBeVisible();
  const fileBox = await file.boundingBox();
  const wordsBox = await words.boundingBox();
  expect(fileBox?.y ?? 0).toBeLessThan(wordsBox?.y ?? 0);
}

test("an operator's file waits for Send, and goes before the words typed with it", async ({
  browser,
}) => {
  const { widget, operator, reply, close } = await fileWaiting(browser, "Where is my invoice?");
  const uploads: string[] = [];
  operator.on("request", (request) => {
    if (request.url().includes("/upload")) uploads.push(request.url());
  });
  await operator.getByLabel("Attach an image or a file").first().setInputFiles(pdfFile);
  await operator.getByRole("button", { name: "Remove Order 1042.pdf" }).first().click();
  await expect(operator.locator(".staged-file")).toHaveCount(1);
  await reply.fill("Here it is");
  await operator.waitForTimeout(300);
  expect(uploads).toEqual([]);
  await expect(widget.locator(".doc:not(.mine)")).toHaveCount(0);

  await reply.press("Enter");
  await expect(operator.locator(".staged-file")).toHaveCount(0);
  await expectFileThenText(widget, "Here it is");
  await close();
});

test("a failed upload holds back the words sent with it, and Retry sends them in order", async ({
  browser,
}) => {
  const { widget, operator, reply, close } = await fileWaiting(browser, "Is the invoice ready?");
  let failing = true;
  await operator.route("**/uploads**", (route) => (failing ? route.abort() : route.continue()));
  await reply.fill("Here it is");
  await reply.press("Enter");
  const retry = operator.getByRole("button", { name: "Not sent. Select to try again." });
  await expect(retry).toHaveCount(2);
  await expect(widget.getByText("Here it is", { exact: true })).toHaveCount(0);

  failing = false;
  await retry.first().click();
  await expect(retry).toHaveCount(1);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expectFileThenText(widget, "Here it is");
  await close();
});

test("a failed file and its caption survive a reload in send order", async ({ browser }) => {
  const { widget, operator, reply, close } = await fileWaiting(browser, "Can I get a copy?");
  await operator.route("**/uploads**", (route) => route.abort());
  await reply.fill("Your copy");
  await reply.press("Enter");
  await expect(operator.getByRole("button", { name: "Discard", exact: true })).toHaveCount(2);
  await operator.unroute("**/uploads**");
  await operator.reload();
  const retry = operator.getByRole("button", { name: "Retry send", exact: true });
  await expect(retry).toHaveCount(2);
  await expect(operator.locator(".msg:not(.visitor)")).toHaveText(["Order 1042.pdf", "Your copy"]);
  await retry.first().click();
  await expect(retry).toHaveCount(1);
  await retry.click();
  await expectFileThenText(widget, "Your copy");
  await close();
});

test("a refused upload still explains the failure after a switch", async ({ browser }) => {
  const { operator, close } = await fileWaiting(browser, "Send the receipt");
  const other = await browser.newPage();
  await openWidget(other, server);
  await say(other, "A second order");
  const release = Promise.withResolvers<void>();
  await operator.route("**/uploads**", async (route) => {
    await release.promise;
    await route.fulfill({ status: 413, json: { error: { code: "too_large" } } });
  });
  const uploading = operator.waitForRequest("**/uploads**");
  await operator.getByRole("button", { name: "Send", exact: true }).click();
  await uploading;
  await operator.locator(".row", { hasText: "A second order" }).click();
  await expect(operator.locator(".log")).toContainText("A second order");
  release.resolve();
  const original = operator.locator(".row", { hasText: "Send the receipt" });
  await expect(original).toContainText("Not sent");
  await original.click();
  await expect(operator.locator(".log")).toContainText("This file is larger than 10 MB.");
  await operator.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(original).not.toContainText("Not sent");
  await other.close();
  await close();
});

test("a file sent alone leaves the quote for the words after it", async ({ browser }) => {
  const { widget, operator, reply, close } = await fileWaiting(browser, "Which invoice is it?");
  const question = operator.locator(".bubble-row", { hasText: "Which invoice is it?" });
  await question.hover();
  await question.getByRole("button", { name: "Message actions" }).click();
  await operator.getByRole("menuitem", { name: "Reply" }).click();
  await operator.getByRole("button", { name: "Send", exact: true }).click();
  await expect(widget.locator(".doc:not(.mine)", { hasText: "Order 1042.pdf" })).toBeVisible();
  await expect(operator.locator(".quote-chip")).toContainText("Which invoice is it?");
  await reply.fill("This one");
  await reply.press("Enter");
  await expect(operator.locator(".quote-chip")).toHaveCount(0);
  const words = widget.locator(".msg:not(.mine)", { hasText: "This one" });
  await expect(words.locator(".quote")).toContainText("Which invoice is it?");
  await close();
});

test("a waiting file stays with its conversation while another one is open", async ({
  browser,
}) => {
  const other = await browser.newContext();
  const otherWidget = await other.newPage();
  await openWidget(otherWidget, server);
  await say(otherWidget, "Another question");
  const { operator, close } = await fileWaiting(browser, "Can I have the invoice?");
  await operator.locator(".row", { hasText: "Another question" }).click();
  await expect(operator.locator(".staged-file")).toHaveCount(0);
  await operator.locator(".row", { hasText: "Can I have the invoice?" }).click();
  await expect(operator.locator(".staged-file")).toContainText("Order 1042.pdf");
  await other.close();
  await close();
});

test("a type outside the list is refused in the widget, with the types it takes", async ({
  page,
}) => {
  await openWidget(page, server);
  await page
    .getByLabel("Attach an image or a file")
    .first()
    .setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await expect(page.getByText("PDF, TXT, CSV", { exact: false })).toBeVisible();
  await expect(page.locator(".doc")).toHaveCount(0);
});

test("files turned off during a visit are refused, with the image types", async ({ page }) => {
  await openWidget(page, server);
  // The widget loaded with files on, so only the server can refuse this one.
  await server.setWidgetSettings({ visitorFiles: false });
  try {
    await page.locator("input[type=file]").setInputFiles(pdfFile);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Send a PNG, JPEG or WebP image.")).toBeVisible();
    await expect(page.locator(".doc")).toHaveCount(0);
  } finally {
    await server.setWidgetSettings({ visitorFiles: true });
  }
});

test("a file whose URL expired still downloads in the widget, and the page stays", async ({
  page,
}) => {
  await openWidget(page, server);
  await page.locator("input[type=file]").setInputFiles(pdfFile);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const line = page.locator(".doc.mine", { hasText: "Order 1042.pdf" });
  await expect(line).toBeVisible();
  let requests = 0;
  await page.route("**/v1/files/**", async (route) => {
    requests += 1;
    // The first URL has expired by the time it reaches the server, as in a tab left open.
    if (requests === 1) server.expireUploadUrls();
    return route.continue();
  });
  const [download] = await Promise.all([page.waitForEvent("download"), line.click()]);
  expect(await readFile(await download.path())).toEqual(PDF);
  expect(requests).toBe(2);
  expect(new URL(page.url()).pathname).toBe("/plain");
});

test("a file whose URL expired still downloads in the operator app", async ({ browser }) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.locator("input[type=file]").setInputFiles(pdfFile);
  await widget.getByRole("button", { name: "Send", exact: true }).click();
  await expect(widget.locator(".doc.mine")).toContainText("Order 1042.pdf");

  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  const link = operator.locator(".file-link", { hasText: "Order 1042.pdf" });
  await expect(link).toBeVisible();
  let requests = 0;
  await operator.route("**/v1/files/**", async (route) => {
    requests += 1;
    if (requests === 1) server.expireUploadUrls();
    return route.continue();
  });
  const [download] = await Promise.all([operator.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("Order 1042.pdf");
  expect(await readFile(await download.path())).toEqual(PDF);
  expect(requests).toBe(2);
  await widgetContext.close();
  await operatorContext.close();
});

test("review three files, remove one, then send the remaining files and text in order", async ({
  page,
}) => {
  await openWidget(page, server);
  const sent: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/uploads")) sent.push(url.searchParams.get("filename") ?? "");
    if (url.pathname.endsWith("/messages") && request.method() === "POST")
      sent.push(request.postDataJSON().body);
  });
  await page
    .locator("input[type=file]")
    .setInputFiles(["first.pdf", "wrong.pdf", "last.pdf"].map((name) => ({ ...pdfFile, name })));
  await page.getByRole("button", { name: "Remove wrong.pdf" }).click();
  await page.getByRole("textbox", { name: "Your message" }).fill("Both invoices");
  expect(sent).toEqual([]);
  const release = Promise.withResolvers<void>();
  await page.route("**/uploads?*", async (route) => {
    await release.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Add an emoji" }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  try {
    await expect(page.locator(".emojis button").first()).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(page.locator(".doc.mine")).toHaveCount(2);
  await expect(page.getByText("Both invoices", { exact: true })).toBeVisible();
  await expect.poll(() => sent).toEqual(["first.pdf", "last.pdf", "Both invoices"]);
});
