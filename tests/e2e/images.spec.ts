import { expect, type Locator, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { jpeg, noise } from "../../apps/server/test/images.ts";
import { openInbox, openWidget } from "./chat.ts";
import { dropImage, pasteImage, pngFile } from "./images.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` },
    "/hostile": {
      html: `<!doctype html><title>Hostile</title><style>img { display: none !important; max-width: 1px; }</style>${SNIPPET}`,
      csp: "default-src 'none'; script-src {{API}}; style-src 'unsafe-inline'; connect-src {{API}}; img-src {{API}}",
    },
  });
  await server.createOperator("anna@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

/** The image really loaded, with its bytes decoded, and not only an img tag on the page. */
async function expectLoaded(image: Locator) {
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(16);
}

/** Records the size of the page's last upload. WebKit gives Playwright no body for a Blob upload. */
async function recordUploadSize(page: Page) {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    const win = window as Window & { sentBytes?: number };
    window.fetch = (input, init) => {
      if (String(input).includes("/uploads") && init?.body instanceof Blob) {
        win.sentBytes = init.body.size;
      }
      return send(input, init);
    };
  });
  return () => page.evaluate(() => (window as Window & { sentBytes?: number }).sentBytes ?? 0);
}

test.describe("from the visitor", () => {
  const methods: [string, (page: Page) => Promise<void>][] = [
    [
      "the file picker",
      (page) => page.getByLabel("Attach an image").first().setInputFiles(pngFile()),
    ],
    ["paste", (page) => pasteImage(page.getByRole("textbox", { name: "Your message" }))],
    ["drag and drop", (page) => dropImage(page.locator(".panel"))],
  ];

  for (const [name, send] of methods) {
    test(`an image sent by ${name} reaches the operator @smoke`, async ({ browser }) => {
      const widgetContext = await browser.newContext();
      const widget = await widgetContext.newPage();
      await openWidget(widget, server);
      await send(widget);
      await expect(widget.locator(".shot.mine")).toHaveCount(0);
      await widget.getByRole("button", { name: "Send", exact: true }).click();
      await expectLoaded(widget.locator(".shot.mine img").first());

      const operatorContext = await browser.newContext();
      const operator = await operatorContext.newPage();
      await openInbox(operator, server, "anna@example.com");
      await operator.locator(".row").first().click();
      await expectLoaded(operator.locator(".shot.visitor img").first());
      await widgetContext.close();
      await operatorContext.close();
    });
  }
});

test.describe("from the operator", () => {
  const methods: [string, (page: Page) => Promise<void>][] = [
    [
      "the file picker",
      (page) => page.getByLabel("Attach an image").first().setInputFiles(pngFile()),
    ],
    ["paste", (page) => pasteImage(page.getByRole("textbox", { name: "Your reply" }))],
    ["drag and drop", (page) => dropImage(page.locator(".thread"))],
  ];

  for (const [name, send] of methods) {
    test(`an image sent by ${name} reaches the visitor`, async ({ browser }) => {
      const widgetContext = await browser.newContext();
      const widget = await widgetContext.newPage();
      await openWidget(widget, server);
      await widget.getByRole("textbox", { name: "Your message" }).fill("Can you see this?");
      await widget.getByRole("textbox", { name: "Your message" }).press("Enter");
      await expect(widget.locator(".state", { hasText: "Sending" })).toHaveCount(0);

      const operatorContext = await browser.newContext();
      const operator = await operatorContext.newPage();
      await openInbox(operator, server, "anna@example.com");
      await operator.locator(".row").first().click();
      await expect(operator.getByRole("textbox", { name: "Your reply" })).toBeVisible();
      await send(operator);
      // The image waits above the box until Send.
      await expect(operator.locator(".staged-file canvas")).toBeVisible();
      await expect(widget.locator(".shot:not(.mine)")).toHaveCount(0);
      await operator.getByRole("button", { name: "Send", exact: true }).click();
      await expect(operator.locator(".staged-file")).toHaveCount(0);
      await expectLoaded(operator.locator(".shot:not(.visitor) img").first());
      await expectLoaded(widget.locator(".shot:not(.mine) img").first());
      await widgetContext.close();
      await operatorContext.close();
    });
  }
});

test("a reply to an image shows it in the quote, on both sides", async ({ browser }) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await widget.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(widget.locator(".shot.mine img").first());

  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  const shot = operator.locator(".bubble-row", { has: operator.locator(".shot") }).first();
  await shot.hover();
  await shot.getByRole("button", { name: "Message actions" }).click();
  await operator.getByRole("menuitem", { name: "Reply" }).click();
  await expectLoaded(operator.locator(".quote-chip img"));
  await operator.getByRole("textbox", { name: "Your reply" }).fill("This is fixed");
  await operator.getByRole("button", { name: "Send", exact: true }).click();

  await expectLoaded(operator.locator(".msg .quote img"));
  await expectLoaded(widget.locator(".msg .quote img"));
  await widgetContext.close();
  await operatorContext.close();
});

test("the list shows that the last message is an image", async ({ browser }) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await widget.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(widget.locator(".shot.mine img").first());
  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await expect(operator.locator(".row").first()).toContainText("Image");
  await widgetContext.close();
  await operatorContext.close();
});

test("an image keeps its height in a conversation long enough to scroll", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  const field = page.getByRole("textbox", { name: "Your message" });
  await field.fill(Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`).join("\n"));
  await field.press("Enter");
  await expect(page.locator(".msg.mine")).toHaveCount(1);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const image = page.locator(".shot.mine img").first();
  await expectLoaded(image);
  // The button around it keeps the image's height. The scrolling log once squeezed it to nothing,
  // which hid the image.
  const shown = await page.locator(".shot.mine").first().boundingBox();
  expect(shown?.height).toBe(Number(await image.getAttribute("height")));
  await context.close();
});

test("the widget's images work on a hostile page with a strict CSP", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy") && !message.text().includes("favicon")) {
      violations.push(message.text());
    }
  });
  await openWidget(page, server, "/hostile");
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  const box = await page.locator(".shot.mine img").first().boundingBox();
  expect(box?.width).toBe(16);
  expect(violations).toEqual([]);
  await context.close();
});

test("the widget resizes a large photo to the edge the server keeps before it uploads", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const sentBytes = await recordUploadSize(page);
  await openWidget(page, server);
  const photo = await jpeg(4000, 1000);
  await page.getByLabel("Attach an image").first().setInputFiles({
    name: "photo.jpg",
    mimeType: "image/jpeg",
    buffer: photo,
  });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const image = page.locator(".shot.mine img").first();
  await expect(image).toBeVisible();
  const sent = await sentBytes();
  expect(sent).toBeGreaterThan(0);
  expect(sent).toBeLessThan(photo.length / 2);
  const widthOf = (shown: Locator) =>
    shown.evaluate((element: HTMLImageElement) => element.naturalWidth);
  // The chat draws the small copy at the full picture's shape, and the viewer the full picture.
  await expect.poll(() => widthOf(image)).toBe(900);
  await expect(image).toHaveAttribute("width", "2560");
  await page.getByRole("button", { name: "View the image at full size" }).click();
  await expect.poll(() => widthOf(page.locator("dialog img"))).toBe(2560);
  await context.close();

  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  await expect.poll(() => widthOf(operator.locator(".shot.visitor img").first())).toBe(900);
  await operator.getByRole("button", { name: "View the image at full size" }).first().click();
  await expect.poll(() => widthOf(operator.locator("dialog img"))).toBe(2560);
  await operatorContext.close();
});

test("the inbox resizes a large photo before it uploads, and sends a PNG as it is", async ({
  browser,
}) => {
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await openWidget(visitor, server);
  await visitor.getByRole("textbox", { name: "Your message" }).fill("Can you show me?");
  await visitor.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(visitor.locator(".state", { hasText: "Sending" })).toHaveCount(0);

  const context = await browser.newContext();
  const page = await context.newPage();
  const sentBytes = await recordUploadSize(page);
  await openInbox(page, server, "anna@example.com");
  await page.locator(".row").first().click();
  const photo = await jpeg(4000, 1000);
  const screenshot = await noise(2000, 500).png({ compressionLevel: 0 }).toBuffer();
  // Large enough for a resize, if it were a JPEG.
  expect(screenshot.length).toBeGreaterThan(1024 * 1024);
  for (const [index, [name, mimeType, buffer]] of (
    [
      ["photo.jpg", "image/jpeg", photo],
      ["screenshot.png", "image/png", screenshot],
    ] as const
  ).entries()) {
    await page.getByLabel("Attach an image").first().setInputFiles({ name, mimeType, buffer });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    // It shows once the server took the picture.
    const shown = page.locator(".shot:not(.visitor) img").nth(index);
    await expect
      .poll(() => shown.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    if (mimeType === "image/png") expect(await sentBytes()).toBe(buffer.length);
    else expect(await sentBytes()).toBeLessThan(buffer.length / 2);
  }
  await visitorContext.close();
  await context.close();
});

test("a JPEG over 5 MB shrinks and goes, and one that cannot shrink says why", async ({
  browser,
}) => {
  const big = await noise(3000, 2000).jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();
  // Bytes after the picture's end, which a decoder skips.
  const photo = {
    name: "photo.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.concat([big, Buffer.alloc(Math.max(0, 6 * 1024 * 1024 - big.length))]),
  };
  const broken = { ...photo, name: "broken.jpg", buffer: Buffer.alloc(6 * 1024 * 1024) };
  const uploads: string[] = [];
  const countUploads = (page: Page) =>
    page.on("request", (request) => {
      if (request.url().includes("/uploads?")) uploads.push(request.url());
    });

  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  countUploads(visitor);
  await openWidget(visitor, server);
  await visitor.getByLabel("Attach an image").first().setInputFiles(photo);
  await visitor.getByRole("button", { name: "Send", exact: true }).click();
  await expect(visitor.locator(".shot.mine img")).toHaveAttribute("width", "2560");
  await visitor.getByLabel("Attach an image").first().setInputFiles(broken);
  await expect(visitor.getByRole("alert")).toHaveCount(0);
  await visitor.getByRole("button", { name: "Send", exact: true }).click();
  await expect(visitor.getByRole("alert")).toHaveText("This image is over 5 MB.");
  expect(uploads).toHaveLength(1);

  const context = await browser.newContext();
  const page = await context.newPage();
  countUploads(page);
  await openInbox(page, server, "anna@example.com");
  await page.locator(".row").first().click();
  await page.getByLabel("Attach an image").first().setInputFiles(photo);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".shot:not(.visitor) img")).toHaveAttribute("width", "2560");
  await page.getByLabel("Attach an image").first().setInputFiles(broken);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("This image is larger than 5 MB.")).toBeVisible();
  expect(uploads).toHaveLength(2);
  await visitorContext.close();
  await context.close();
});

test("the widget refuses a file it cannot send, with a message", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  const picker = page.getByLabel("Attach an image").first();
  await picker.setInputFiles({
    name: "setup.exe",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("not an image"),
  });
  await expect(page.getByRole("alert")).toContainText("Send an image, or a PDF, TXT");
  await page.getByRole("button", { name: "Remove setup.exe" }).click();
  await picker.setInputFiles({
    name: "huge.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole("alert")).toHaveText("This image is over 5 MB.");
  await expect(page.locator(".shot")).toHaveCount(0);
  await context.close();
});

test("a good image finishing does not hide the warning about a refused one", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page
    .getByLabel("Attach an image")
    .first()
    .setInputFiles([
      pngFile("good.png"),
      { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) },
    ]);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  await expect(page.getByRole("alert")).toHaveText("This image is over 5 MB.");
  await context.close();
});

test("a good image after a refused one in the same selection keeps the warning", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page
    .getByLabel("Attach an image")
    .first()
    .setInputFiles([
      { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) },
      pngFile("good.png"),
    ]);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  await expect(page.getByRole("alert")).toHaveText("This image is over 5 MB.");
  await context.close();
});

test("a failed image can be sent again, and creates one message", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  let attempts = 0;
  await page.route("**/uploads*", async (route) => {
    attempts += 1;
    if (attempts === 1) return route.abort();
    return route.continue();
  });
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Not sent");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  await expect(page.locator(".shot.mine")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
  await context.close();
});

test("an image survives a refresh", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  await page.reload();
  // The chat was open, so it opens again after the reload.
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expectLoaded(page.locator(".shot.mine img").first());
  await context.close();
});

test("selecting an image shows it at full size, and Escape closes it", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  await page.getByRole("button", { name: "View the image at full size" }).click();
  await expectLoaded(page.locator("dialog img"));
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await context.close();
});

test("an operator sees an image at full size", async ({ browser }) => {
  const widgetContext = await browser.newContext();
  const widget = await widgetContext.newPage();
  await openWidget(widget, server);
  await widget.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await widget.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(widget.locator(".shot.mine img").first());
  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  await openInbox(operator, server, "anna@example.com");
  await operator.locator(".row").first().click();
  await operator.getByRole("button", { name: "View the image at full size" }).first().click();
  await expectLoaded(operator.locator("dialog img"));
  await operator.locator("dialog").click();
  await expect(operator.locator("dialog")).toHaveCount(0);
  await widgetContext.close();
  await operatorContext.close();
});

test("an expired image URL is replaced in the widget", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  // The next page load finds its first URL expired, as a tab left open for an hour does.
  let requests = 0;
  await page.route("**/v1/files/**", async (route) => {
    requests += 1;
    // The first URL has expired by the time it reaches the server.
    if (requests === 1) server.expireUploadUrls();
    return route.continue();
  });
  await page.reload();
  // The chat was open, so it opens again after the reload.
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expectLoaded(page.locator(".shot.mine img").first());
  expect(requests).toBeGreaterThan(1);
  await context.close();
});

test("an expired image above the newest page is replaced too", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const image = page.locator(".shot.mine img").first();
  await expectLoaded(image);
  await server.visitorBurst(Array.from({ length: 60 }, (_, index) => `After it ${index + 1}`));
  // An hour later the image has a new URL, so the browser cannot show its cached copy.
  server.expireUploadUrls();
  await page.reload();
  await expect(page.locator(".msg")).toHaveCount(50);
  await expect(image).toHaveCount(0);
  // The older page's URL has expired by the time it reaches the server.
  let requests = 0;
  await page.route("**/v1/files/**", async (route) => {
    requests += 1;
    if (requests === 1) server.expireUploadUrls();
    return route.continue();
  });
  await page.getByRole("log").evaluate((element) => {
    element.scrollTop = 0;
  });
  await expectLoaded(image);
  expect(requests).toBeGreaterThan(1);
  await expect(page.locator(".msg")).toHaveCount(60);
  await context.close();
});

for (const restore of [false, true]) {
  const scenario = restore ? "after a restore" : "in the same history";
  test(`the inbox refreshes an expired image link ${scenario}`, async ({ browser }) => {
    const widgetContext = await browser.newContext();
    const widget = await widgetContext.newPage();
    await openWidget(widget, server);
    await widget.getByLabel("Attach an image").first().setInputFiles(pngFile());
    await widget.getByRole("button", { name: "Send", exact: true }).click();
    await expectLoaded(widget.locator(".shot.mine img").first());
    const later = await server.reply("Sent after the backup");
    const operatorContext = await browser.newContext();
    const operator = await operatorContext.newPage();
    await openInbox(operator, server, "anna@example.com");
    let requests = 0;
    await operator.route("**/v1/files/**", async (route) => {
      requests += 1;
      if (requests === 1) {
        await expect(operator.locator(".log")).toContainText("Sent after the backup");
        if (restore) await server.restoreBeforeReply(later);
        server.expireUploadUrls();
      }
      return route.continue();
    });
    await operator.locator(".row").first().click();
    await expectLoaded(operator.locator(".shot.visitor img").first());
    expect(requests).toBeGreaterThan(1);
    await expect(operator.locator(".log .msg", { hasText: "Sent after the backup" })).toHaveCount(
      restore ? 0 : 1,
    );
    await widgetContext.close();
    await operatorContext.close();
  });
}

test("an image that is broken for good does not reload the thread in a loop", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page.getByLabel("Attach an image").first().setInputFiles(pngFile());
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expectLoaded(page.locator(".shot.mine img").first());
  let requests = 0;
  await page.route("**/v1/files/**", async (route) => {
    requests += 1;
    // The signature covers whole seconds, so each refresh gets a new URL only after this wait.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    return route.fulfill({ status: 404 });
  });
  await page.reload();
  // The chat was open, so it opens again after the reload.
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expect(page.locator(".shot.mine img").first()).toBeAttached();
  await page.waitForTimeout(5000);
  expect(requests).toBeLessThanOrEqual(2);
  await context.close();
});

test("a server refusal shows a message and leaves no line to retry", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  await page
    .getByLabel("Attach an image")
    .first()
    .setInputFiles({
      name: "broken.png",
      mimeType: "image/png",
      buffer: Buffer.from("this is not really a png"),
    });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("could not be sent");
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
  await expect(page.getByText("Sending an image...")).toHaveCount(0);
  await context.close();
});

test("a paste that holds text and a picture of it does not upload the picture", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openWidget(page, server);
  const uploads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/uploads")) uploads.push(request.url());
  });
  await pasteImage(page.getByRole("textbox", { name: "Your message" }), "cell A1");
  await page.waitForTimeout(300);
  expect(uploads).toEqual([]);
  await expect(page.getByText("Sending an image...")).toHaveCount(0);
  await context.close();
});
