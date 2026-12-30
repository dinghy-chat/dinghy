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
  await tab(owner, "Articles").click();
  const address = await owner.locator(".help-status a").getAttribute("href");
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
  await picture(owner, "help-domain", true);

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
  await expect(owner.getByText("An image is missing or still on the old tool.")).toBeVisible();
  await picture(owner, "help-move", true);

  await tab(owner, "Settings").click();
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
