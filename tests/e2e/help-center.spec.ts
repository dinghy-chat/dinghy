import { expect, type Page, test } from "@playwright/test";
import { helpCenter, helpOldPage } from "../../apps/server/src/db/schema.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, messageAction, openInbox, SNIPPET, visitor } from "./chat.ts";
import { pngFile } from "./images.ts";
import { signedIn } from "./links.ts";
import { picture } from "./screenshots.ts";
import { openSettings } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const OWNER = "owner@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": { html: `<!doctype html><title>Host</title>${SNIPPET}` },
  });
  await server.createOperator(OWNER);
});

test.afterAll(async () => {
  await server.stop();
});

const tab = (page: Page, name: string) =>
  page.locator(".choices.tabs label").filter({ hasText: name });

test("@smoke an owner writes and publishes a help center, and learns what is missing", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  await owner.getByRole("button", { name: "New category" }).click();
  await owner.getByRole("textbox", { name: "Name", exact: true }).fill("Billing");
  await owner.getByRole("button", { name: "Save" }).click();
  await owner.getByRole("button", { name: "Actions for Billing" }).click();
  await owner.getByRole("menuitem", { name: "New article" }).click();

  await owner.getByRole("textbox", { name: "Title", exact: true }).fill("How to get a refund");
  const text = owner.getByRole("textbox", { name: "Text", exact: true });
  await text.fill("Before you start");
  await owner.getByRole("button", { name: "Heading" }).click();
  await expect(text).toHaveValue("## Before you start");
  await text.press("End");
  await text.pressSequentially("\n\nOpen Billing.\n\n");
  await owner.locator("input[type=file]").setInputFiles(pngFile("The refund button.png"));
  const preview = owner.getByRole("region", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Before you start" })).toBeVisible();
  const image = preview.getByRole("img", { name: "The refund button" });
  await expect(image).toHaveJSProperty("naturalWidth", 16);
  await picture(owner, "help-editor");
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("button", { name: "Edit How to get a refund" })).toBeVisible();
  await picture(owner, "help-articles");

  await tab(owner, "Settings").click();
  await picture(owner, "help-settings", true);
  await owner.getByRole("checkbox", { name: "Public help center" }).click();
  await expect(owner.getByText("Saved.")).toBeVisible();
  // The address shows where the owner turned it on, to open or to copy.
  const address = await owner.locator(".help-address a").getAttribute("href");
  await expect(
    owner.getByRole("button", { name: "Copy the address of your help center" }),
  ).toBeVisible();
  await picture(owner, "help-settings-public", true);
  await tab(owner, "Articles").click();
  await expect(owner.locator(".help-address a")).toHaveAttribute("href", address ?? "");
  await picture(owner, "help-articles-public");
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(address ?? "");
  await reader.getByRole("link", { name: "Billing" }).click();
  await reader.getByRole("link", { name: "How to get a refund" }).click();
  await expect(reader).toHaveURL(/\/en\/article\/how-to-get-a-refund-\w+\/$/);
  await expect(reader.getByRole("img", { name: "The refund button" })).toHaveJSProperty(
    "naturalWidth",
    16,
  );
  await picture(reader, "help-site-article");
  await reader.getByRole("button", { name: "Yes" }).click();
  await reader.goto(`${address}/en/search/?q=gift+card`);
  await picture(reader, "help-site-search");

  await tab(owner, "Failed searches").click();
  await owner.getByRole("button", { name: "Write an article about gift card" }).click();
  await expect(owner.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("gift card");
  await owner.getByRole("button", { name: "Cancel" }).click();
  await tab(owner, "Articles").click();
  await expect(owner.getByText("1 of 1 readers say it helped")).toBeVisible();
});

test("a team sees how to move from its old tool with no lost link", async ({ browser }) => {
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  await tab(owner, "Settings").click();
  await owner.getByRole("textbox", { name: "Domain", exact: true }).fill("help.acme.test");
  await owner.getByRole("button", { name: "Add domain" }).click();
  await expect(owner.getByText("_dinghy.help.acme.test")).toBeVisible();
  // The record that moves readers waits for the one that proves the domain.
  await expect(owner.getByText("CNAME record")).toHaveCount(0);
  await picture(owner, "help-domain", true);
  await server.owner.update(helpCenter).set({ hostnameVerifiedAt: new Date() });
  await owner.reload();
  await tab(owner, "Settings").click();
  await expect(owner.getByText("CNAME record")).toBeVisible();
  await expect(owner.getByText("On Cloudflare, set this record to DNS only.")).toBeVisible();

  const workspaceId = server.workspace.id;
  await server.owner.update(helpCenter).set({ formerOrigin: "https://acme.crisp.help" });
  await server.owner.insert(helpOldPage).values([
    { workspaceId, path: "/en/", title: "Acme help", problems: [], checkedAt: new Date() },
    {
      workspaceId,
      path: "/en/article/get-a-refund-1fkjw73/",
      title: "Get a refund",
      problems: ["not_forwarded", "images"],
      checkedAt: new Date(),
    },
  ]);
  await owner.reload();
  await tab(owner, "Move from your old tool").click();
  await expect(owner.getByText("Move to your own domain before you leave Crisp")).toBeVisible();
  await expect(owner.getByText("1 of 2 addresses need a look.")).toBeVisible();
  await expect(
    owner.getByText("1 of 2 old addresses forward to the same page on help.acme.test."),
  ).toBeVisible();
  await expect(owner.getByText("An image is missing or still on the old tool.")).toBeVisible();
  await picture(owner, "help-move", true);

  const point = owner.getByRole("listitem").filter({ hasText: "Point help.acme.test to Dinghy" });
  await expect(point.getByText("CNAME record")).toBeVisible();
  await expect(point.getByText("1 of 2 old addresses don't forward")).toBeVisible();
  // With no address that forwards, the switch would end every old link.
  await server.owner
    .update(helpOldPage)
    .set({ problems: ["not_forwarded"], checkedAt: new Date() });
  await owner.reload();
  await tab(owner, "Move from your old tool").click();
  await expect(point.getByText("Finish the steps above first.")).toBeVisible();
  await expect(point.getByText("CNAME record")).toHaveCount(0);
  // The same for a domain that was the team's all along, while Dinghy still compares its pages.
  await server.owner.update(helpCenter).set({ formerOrigin: null });
  await server.owner.update(helpOldPage).set({ problems: null, checkedAt: new Date() });
  await owner.reload();
  await tab(owner, "Move from your old tool").click();
  await expect(owner.getByText("Your addresses stay the same")).toBeVisible();
  await expect(point.getByText("CNAME record")).toHaveCount(0);
  await server.owner.update(helpOldPage).set({ problems: [] });
  await expect(point.getByText("CNAME record")).toBeVisible();
  await server.owner.update(helpCenter).set({ formerOrigin: "https://acme.crisp.help" });
  await server.owner.update(helpOldPage).set({ problems: ["not_forwarded"] });
  await owner.reload();

  await tab(owner, "Settings").click();
  await expect(owner.getByText("CNAME record")).toHaveCount(0);
  await owner.getByRole("button", { name: "Remove domain" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Remove domain" }).click();
  await expect(owner.getByRole("button", { name: "Add domain" })).toBeVisible();
  // Without a domain of its own, a publish asks first.
  await owner.getByRole("checkbox", { name: "Public help center" }).click();
  await expect(owner.getByRole("checkbox", { name: "Public help center" })).not.toBeChecked();
  await owner.getByRole("checkbox", { name: "Public help center" }).click();
  await expect(
    owner.getByRole("alertdialog", { name: "Publish without your own domain?" }),
  ).toBeVisible();
  await owner.getByRole("button", { name: "Publish anyway" }).click();
  await expect(owner.getByRole("checkbox", { name: "Public help center" })).toBeChecked();
});

test("a team whose help center is in a folder of its site switches without DNS", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, OWNER);
  await server.owner
    .update(helpCenter)
    .set({ formerOrigin: "https://www.acme.test/help", hostname: null, isPublic: true });
  await openSettings(owner, "Help center");
  await tab(owner, "Move from your old tool").click();
  const folder = owner.getByRole("listitem").filter({ hasText: "Save the folder in Dinghy" });
  await expect(folder).toHaveAttribute("data-complete", "false");
  await picture(owner, "help-move-folder", true);
  await folder.getByRole("button", { name: "Open settings" }).click();
  await owner
    .getByRole("textbox", { name: "Address of the folder" })
    .fill("https://www.acme.test/help");
  await owner.getByRole("button", { name: "Save" }).last().click();
  await expect(owner.getByText("Saved.")).toBeVisible();
  // Each article's link is the new one at once.
  await tab(owner, "Articles").click();
  await owner.getByRole("button", { name: "Edit How to get a refund" }).click();
  await expect(
    owner.getByRole("link", { name: /^https:\/\/www\.acme\.test\/help\/en/ }),
  ).toBeVisible();
  await owner.getByRole("button", { name: "Cancel" }).click();
  await tab(owner, "Move from your old tool").click();
  await expect(folder).toHaveAttribute("data-complete", "true");
  await server.owner.update(helpCenter).set({ formerOrigin: null, folderUrl: null });
});

test("several images go in side by side, and Save waits for them", async ({ browser }) => {
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  await owner.getByRole("button", { name: "New article" }).click();
  await owner.getByRole("textbox", { name: "Title", exact: true }).fill("Two pictures");
  const text = owner.getByRole("textbox", { name: "Text", exact: true });
  await text.fill("Look:\n\n");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.route("**/help-center/images", async (route) => {
    await held;
    await route.continue();
  });
  await owner
    .locator("input[type=file]")
    .setInputFiles([pngFile("First.png"), pngFile("Second.png")]);
  await expect(text).toHaveValue(/!\[Uploading First\].*\n\n!\[Uploading Second\]/);
  await expect(owner.getByRole("button", { name: "Save" })).toBeDisabled();
  await text.press("End");
  await text.pressSequentially(" And more.");
  // A better description than the file's name stays.
  await text.evaluate((box: HTMLTextAreaElement) => {
    box.focus();
    const at = box.value.indexOf("Uploading Second");
    box.setSelectionRange(at, at + "Uploading Second".length);
  });
  await text.pressSequentially("Press [OK]");
  release();
  await expect(text).toHaveValue(
    /^Look:\n\n!\[First\]\(image:[0-9a-f-]+\)\n\n!\[Press \[OK\]\]\(image:[0-9a-f-]+\) And more\.$/,
  );
  // An upload that fails takes only its own mark away, and no other text when the person broke it.
  await text.press("ControlOrMeta+End");
  await text.pressSequentially(" Use the [ key.");
  const before = await text.inputValue();
  let fail = () => {};
  const failing = new Promise<void>((resolve) => {
    fail = resolve;
  });
  await owner.unroute("**/help-center/images");
  await owner.route("**/help-center/images", async (route) => {
    await failing;
    await route.abort();
  });
  await text.press("ControlOrMeta+End");
  await owner.locator("input[type=file]").setInputFiles([pngFile("Third.png")]);
  await expect(text).toHaveValue(/!\[Uploading Third\]/);
  await text.evaluate((box: HTMLTextAreaElement) => {
    box.focus();
    const at = box.value.indexOf("![Uploading Third");
    box.setSelectionRange(at, at + "![".length);
  });
  await text.press("Delete");
  fail();
  await expect(text).toHaveValue(`${before}Uploading Third`);
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("button", { name: "Edit Two pictures" })).toBeVisible();
});

test("a translation starts from the text as saved on the way out", async ({ browser }) => {
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  await owner.getByRole("button", { name: "Edit Two pictures" }).click();
  const title = owner.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Three pictures");
  await owner.getByRole("button", { name: "Add a language" }).click();
  await owner.getByRole("option", { name: "French" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("heading", { name: "Translate to French" })).toBeVisible();
  await expect(title).toHaveValue("Three pictures");
  await owner.getByRole("button", { name: "Cancel" }).click();

  // An article that opens slowly does not replace the one the person started since.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.route(/\/articles\/[0-9a-f-]+$/, async (route) => {
    await held;
    await route.continue();
  });
  await owner.getByRole("button", { name: "Edit Three pictures" }).click();
  const late = owner.waitForResponse(/\/articles\/[0-9a-f-]+$/);
  await owner.getByRole("button", { name: "New article" }).click();
  release();
  await late;
  await title.fill("Started since");
  await expect(owner.getByRole("heading", { name: "New article" })).toBeVisible();
  await expect(title).toHaveValue("Started since");
});

test("a good reply becomes a draft, and a reply links to an article", async ({ browser }) => {
  await visitor(browser, server, "/plain", "Hello");
  const page = await (await browser.newContext()).newPage();
  await openInbox(page, server, OWNER);
  await page.locator(".row").first().click();
  await answer(page, "Refunds take **3 days**.");
  await messageAction(page, "Refunds take 3 days.", "Save as help article");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("How long refunds take");
  await picture(page, "help-from-reply");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved in Settings > Help center.")).toBeVisible();

  await page.getByRole("button", { name: "Insert a saved reply or a help article" }).click();
  await page.getByRole("combobox").fill("refund");
  // The draft has no public page yet, so it is not a choice.
  await expect(page.getByRole("option")).toHaveCount(1);
  await picture(page, "help-insert");
  await page.getByRole("option", { name: "How to get a refund" }).click();
  await expect(page.getByRole("textbox", { name: "Your reply" }).getByRole("link")).toHaveAttribute(
    "href",
    /\/en\/article\/how-to-get-a-refund-/,
  );
});

test("an owner designs the help center beside its real pages, then publishes the design", async ({
  browser,
}) => {
  await server.owner.update(helpCenter).set({ hostname: null, formerOrigin: null, isPublic: true });
  await server.owner.delete(helpOldPage);
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  const address = (await owner.locator(".help-address a").getAttribute("href")) ?? "";
  await tab(owner, "Design").click();
  const preview = owner.frameLocator("iframe[data-shown='true']");
  await expect(preview.getByRole("heading", { name: "How can we help?" })).toBeAttached();
  await expect(owner.getByText("Unsaved changes")).toHaveCount(0);

  await owner.getByRole("radio", { name: "Guide" }).check();
  await expect(preview.locator("html.guide")).toBeAttached();
  await owner.getByRole("textbox", { name: "Headline" }).fill("Ask us anything");
  await owner.getByRole("button", { name: "Add button" }).click();
  await owner.getByRole("textbox", { name: "Header button: text 1" }).fill("My account");
  const link = owner.getByRole("textbox", { name: "Header button: address 1" });
  await link.fill("acme.test/account");
  await link.blur();
  await expect(link).toHaveValue("https://acme.test/account");
  await owner.getByRole("button", { name: "Icon for Billing" }).click();
  await owner.getByRole("button", { name: "credit card" }).click();
  await owner.getByRole("button", { name: "Add article" }).click();
  await owner.getByRole("textbox", { name: "Search articles by title" }).fill("refund");
  await owner.getByRole("button", { name: "How to get a refund", exact: true }).click();
  await expect(preview.getByText("Ask us anything")).toBeAttached();
  await expect(preview.getByText("My account").first()).toBeAttached();
  await picture(owner, "help-design", true);

  // Nobody else sees it before the save, and a move to another tab asks first.
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(address);
  await expect(reader.getByRole("heading", { name: "How can we help?" })).toBeVisible();
  await tab(owner, "Articles").click();
  await owner.getByRole("button", { name: "Stay" }).click();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Unsaved changes")).toHaveCount(0);
  await reader.reload();
  await expect(reader.getByRole("heading", { name: "Ask us anything" })).toBeVisible();
  await expect(reader.getByRole("link", { name: "My account" })).toHaveAttribute(
    "href",
    "https://acme.test/account",
  );
  const [saved] = await server.owner.select({ design: helpCenter.design }).from(helpCenter);
  expect(saved?.design).toMatchObject({ template: "guide", popular: [expect.any(String)] });

  // The preview scrolls, and keeps its place when the design changes.
  await owner.getByRole("radio", { name: "Phone" }).check();
  const frame = owner.locator("iframe[data-shown='true']");
  await expect(frame).toBeVisible();
  await owner.setViewportSize({ width: 1280, height: 600 });
  await frame.hover();
  await owner.mouse.wheel(0, 120);
  const place = () =>
    frame.evaluate((element: HTMLIFrameElement) => element.contentWindow?.scrollY ?? 0);
  await expect.poll(place).toBeGreaterThan(0);
  const before = await place();
  await owner.getByRole("radio", { name: "Dark" }).check();
  await expect(preview.locator("body")).toHaveCSS("color", "rgb(233, 239, 237)");
  expect(await place()).toBe(before);

  // A save before the preview caught up still shows in it.
  await owner.getByRole("button", { name: "Discard" }).click();
  await expect(preview.locator("body")).not.toHaveCSS("color", "rgb(233, 239, 237)");
  await owner.evaluate(() => {
    const labels = [...document.querySelectorAll<HTMLElement>(".widget-form label")];
    labels.find((one) => one.textContent === "Dark")?.click();
    // Once the form shows the change, and before the preview asks for it.
    setTimeout(() => document.querySelector<HTMLElement>(".widget-save .dark")?.click(), 50);
  });
  await expect(owner.getByText("Unsaved changes")).toHaveCount(0);
  await expect(preview.locator("body")).toHaveCSS("color", "rgb(233, 239, 237)");

  // A preview that cannot load says why, as in the public demo.
  await owner.route("**/help-center/preview?*", (route) =>
    route.fulfill({ status: 403, json: { error: { code: "off_in_demo" } } }),
  );
  await owner.getByRole("radio", { name: "Article", exact: true }).check();
  await expect(owner.getByText("This is turned off in the demo.")).toBeVisible();
});

/** How light the lightest dot of a picture is, from 0 to 1, as WCAG counts it. */
const lightest = (page: Page, png: Buffer) =>
  page.evaluate(
    async (bytes) => {
      const picture = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const context = canvas.getContext("2d");
      context?.drawImage(picture, 0, 0);
      const dots = context?.getImageData(0, 0, picture.width, picture.height).data ?? [];
      const part = (at: number) => {
        const share = (dots[at] ?? 0) / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      };
      let most = 0;
      for (let at = 0; at < dots.length; at += 4) {
        most = Math.max(most, 0.2126 * part(at) + 0.7152 * part(at + 1) + 0.0722 * part(at + 2));
      }
      return most;
    },
    [...png],
  );

test("a photo that arrives late keeps the edits, and white text reads on a white one", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, OWNER);
  const reader = await (await browser.newContext()).newPage();
  const white = { name: "white.png", mimeType: "image/png", buffer: await reader.screenshot() };
  await openSettings(owner, "Help center");
  await tab(owner, "Design").click();
  const save = owner.getByRole("button", { name: "Save", exact: true });
  const unsaved = owner.getByText("Unsaved changes");
  await owner.getByRole("radio", { name: "Cover" }).check();
  await save.click();
  await expect(unsaved).toHaveCount(0);

  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await owner.route("**/help-center/images", async (route) => {
    await arrived;
    await route.continue();
  });
  await owner.locator(".widget-form input[type=file]").setInputFiles(white);
  await expect(save).toBeDisabled();
  // The upload alone, with no other change, holds whoever leaves.
  await expect(unsaved).toHaveCount(0);
  await tab(owner, "Articles").click();
  await owner.getByRole("button", { name: "Stay" }).click();
  // No second photo can start and then lose to the first.
  const replace = owner.locator(".widget-form input[type=file]");
  await owner.getByRole("radio", { name: "Plain" }).check();
  await expect(replace).toBeDisabled();
  await owner.getByRole("radio", { name: "Photo" }).check();
  await expect(replace).toBeDisabled();
  const long = "How can we help you with your order, your parcel or your account today, or with";
  const headline = owner.getByRole("textbox", { name: "Headline" });
  await headline.fill(long);
  await owner.getByRole("button", { name: "Add search" }).click();
  await owner.getByRole("textbox", { name: "Search 1" }).fill("Where is my parcel right now?");
  arrive();
  await expect(save).toBeEnabled();
  await expect(headline).toHaveValue(long);
  await save.click();
  await expect(owner.getByText("Unsaved changes")).toHaveCount(0);
  await tab(owner, "Settings").click();
  const isPublic = owner.getByRole("checkbox", { name: "Public help center" });
  if (!(await isPublic.isChecked())) await isPublic.click();
  await expect(isPublic).toBeChecked();
  await tab(owner, "Articles").click();
  const address = (await owner.locator(".help-address a").getAttribute("href")) ?? "";

  const tester = await (await browser.newContext()).newPage();
  for (const width of [390, 700, 1280]) {
    await reader.setViewportSize({ width, height: 800 });
    await reader.goto(address);
    await expect(reader.locator(".photo")).toHaveJSProperty("complete", true);
    // What is behind the text, without the text.
    await reader.evaluate(() => {
      const style = new CSSStyleSheet();
      style.replaceSync(".hero * { color: transparent !important }");
      document.adoptedStyleSheets = [style];
    });
    for (const text of [".hero h1", ".suggestions a"]) {
      const behind = await reader.locator(text).first().screenshot();
      const contrast = 1.05 / ((await lightest(tester, behind)) + 0.05);
      expect(contrast, `${text} at ${width}px`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("a language whose last words go leaves the form, which writes in the main one", async ({
  browser,
}) => {
  const words = { headline: "Ciao", suggestions: [], headerLinks: [], button: null };
  await server.owner
    .update(helpCenter)
    .set({ design: { texts: { it: { ...words, footerLinks: [] } } } });
  const owner = await signedIn(browser, server, OWNER);
  await openSettings(owner, "Help center");
  await tab(owner, "Design").click();
  await owner.getByRole("button", { name: /^Language/ }).click();
  await owner.getByRole("option", { name: "Italian" }).click();
  const headline = owner.getByRole("textbox", { name: "Headline" });
  await expect(headline).toHaveValue("Ciao");
  const save = owner.getByRole("button", { name: "Save", exact: true });
  for (const text of ["", "Hello"]) {
    await headline.fill(text);
    await save.click();
    await expect(owner.getByText("Unsaved changes")).toHaveCount(0);
  }
  const [saved] = await server.owner.select({ design: helpCenter.design }).from(helpCenter);
  expect(saved?.design.texts).toEqual({ en: expect.objectContaining({ headline: "Hello" }) });
});
