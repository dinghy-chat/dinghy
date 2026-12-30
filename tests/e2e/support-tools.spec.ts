import { expect, test } from "@playwright/test";
import { telemetry } from "../../apps/server/src/db/schema.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, SNIPPET, visitor } from "./chat.ts";
import { signedIn } from "./links.ts";
import { picture } from "./screenshots.ts";
import { openSettings } from "./settings.ts";

const page = { html: `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}` };

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer(
    { "/plain": page, "/pricing": page },
    { emailAvailable: true, inboundEmailDomain: "in.example.com", latestVersion: "99.1.0" },
  );
  await server.createOperator("owner@example.com");
  await server.createOperator("member@example.com", { role: "member" });
});

test.afterAll(async () => {
  await server.stop();
});

test("an owner writes a help article, and a visitor reads it once it is published", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Help center");
  await expect(owner.getByText("No articles yet.")).toBeVisible();
  await owner.getByRole("button", { name: "New article" }).click();
  await owner.getByRole("textbox", { name: "Title" }).fill("How to get a refund");
  await owner
    .getByRole("textbox", { name: "Text", exact: true })
    .fill("Open Billing within 30 days.");
  await owner.getByRole("checkbox", { name: "Published" }).uncheck();
  await picture(owner, "article-editor");
  await owner.getByRole("button", { name: "Save" }).click();
  const row = owner.getByRole("listitem").filter({ hasText: "How to get a refund" });
  await expect(row).toContainText("Draft");

  await row.getByRole("button", { name: "Edit How to get a refund" }).click();
  await expect(owner.getByRole("textbox", { name: "Text", exact: true })).toHaveValue(
    "Open Billing within 30 days.",
  );
  await owner.getByRole("textbox", { name: "Title" }).fill("Get a refund");
  // A move away with changes asks first.
  await owner.getByRole("link", { name: "Labels", exact: true }).click();
  await owner.getByRole("button", { name: "Stay" }).click();
  await owner.getByRole("checkbox", { name: "Published" }).check();
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("listitem").filter({ hasText: "Get a refund" })).toContainText(
    "Published",
  );
  await picture(owner, "article-list");

  const reader = await visitor(browser, server, "/plain", "Hello");
  await reader.locator(".head").getByRole("button", { name: "Help articles" }).click();
  await reader.getByRole("button", { name: "Get a refund" }).click();
  await expect(reader.getByText("Open Billing within 30 days.")).toBeVisible();

  await owner.getByRole("button", { name: "Actions for Get a refund" }).click();
  await owner.getByRole("menuitem", { name: "Delete" }).click();
  await owner.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(owner.getByText("No articles yet.")).toBeVisible();
});

test("automations assign a new chat and label it by its page", async ({ browser }) => {
  await server.setWidgetSettings({ rating: true });
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Labels");
  await owner.getByRole("button", { name: "New label" }).click();
  await owner.getByRole("textbox", { name: "Name" }).fill("Sales");
  await owner.getByRole("button", { name: "Add label" }).click();
  await expect(owner.getByRole("button", { name: "Edit Sales" })).toBeVisible();

  await owner.getByRole("link", { name: "Automations", exact: true }).click();
  await owner.getByRole("checkbox", { name: "Assign new conversations in turn" }).check();
  await owner.getByRole("button", { name: "Alert when a visitor waits too long" }).click();
  await owner.getByRole("option", { name: "After 10 min" }).click();
  await owner.getByRole("button", { name: "Add a page" }).click();
  const field = owner.getByRole("textbox", { name: "Page" });
  // A page that could never match is refused before a save.
  await field.fill("pricing");
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Unsaved changes")).toBeVisible();
  await field.fill("/pricing*");
  await picture(owner, "automations");
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Unsaved changes")).toHaveCount(0);
  const online = owner.waitForResponse("**/presence");
  await owner.reload();
  expect((await online).ok()).toBe(true);
  await expect(
    owner.getByRole("checkbox", { name: "Assign new conversations in turn" }),
  ).toBeChecked();
  await expect(field).toHaveValue("/pricing*");
  await expect(owner.getByRole("button", { name: /Alert when a visitor/ })).toContainText("10 min");

  const guest = await visitor(browser, server, "/pricing", "Is there a yearly plan?");
  await owner.goto(`${server.apiOrigin}/`);
  const chat = owner.locator(".row", { hasText: "Is there a yearly plan?" });
  await expect(chat.getByRole("img", { name: "owner@example.com" })).toBeVisible();
  await chat.click();
  await expect(owner.locator(".label-pill", { hasText: "Sales" }).first()).toBeVisible();

  // The visitor rates the chat after the close, and the thread shows it.
  await answer(owner, "Yes, two months free.");
  await expect(guest.getByText("Yes, two months free.")).toBeVisible();
  await server.setLatestStatus("closed");
  await guest.getByRole("button", { name: "Good" }).click();
  await expect(owner.getByText("Rated good")).toBeVisible();
  await picture(owner, "thread-rated");
  await owner.getByRole("button", { name: "Analytics" }).click();
  await expect(owner.getByText("1 good, 0 bad")).toBeVisible();
  await picture(owner, "analytics-rated", true);
});

test("an owner can inspect a report before opting in and turn it off again", async ({
  browser,
}) => {
  await server.owner.insert(telemetry).values({ workspaceId: server.workspace.id });
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Workspace");
  const share = owner.getByRole("checkbox", { name: "Share daily usage reports with Dinghy" });
  await expect(share).not.toBeChecked();
  await owner.getByRole("button", { name: "Preview report" }).click();
  await expect(owner.locator("pre").filter({ hasText: "installationId" })).toBeVisible();
  await share.click();
  await expect(share).toBeChecked();
  await owner.reload();
  await expect(share).toBeChecked();
  await share.click();
  await expect(share).not.toBeChecked();
});

test("an owner gets a support email address, checks for updates and reads the history", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Workspace");
  await owner.getByRole("button", { name: "Create an address" }).click();
  await expect(owner.getByRole("textbox", { name: "Forwarding address" })).toHaveValue(
    /@in\.example\.com$/,
  );
  await owner.getByRole("button", { name: "Check for updates" }).click();
  await expect(owner.getByText("Dinghy 99.1.0 is available.")).toBeVisible();
  await picture(owner, "workspace", true);
  await owner.getByRole("button", { name: "Turn off" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(owner.getByRole("button", { name: "Create an address" })).toBeVisible();

  await owner.getByRole("link", { name: "History", exact: true }).click();
  const changes = owner.getByRole("listitem").filter({ hasText: "By owner@example.com" });
  await expect(changes.nth(0)).toContainText("Turned off the support email address");
  await expect(changes.nth(1)).toContainText("Turned on the support email address");
  await picture(owner, "history");

  const member = await signedIn(browser, server, "member@example.com");
  await openSettings(member, "Team");
  for (const name of ["History", "Automations", "Help center", "Workspace"]) {
    await expect(member.getByRole("link", { name, exact: true })).toHaveCount(0);
  }
});
