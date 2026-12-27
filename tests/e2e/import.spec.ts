import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  importedContact,
  importedConversation,
  importedMessage,
  visitor,
} from "../../apps/server/src/db/schema.ts";
import {
  dueImports,
  type ImportRunner,
  runImportPage,
} from "../../apps/server/src/imports/runner.ts";
import { NO_LIMITS } from "../../apps/server/src/limits.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { AUTH_SECRET } from "../../apps/server/test/env.ts";
import { signedIn } from "./links.ts";
import { openSettings } from "./settings.ts";

const EMAIL = "anna@example.com";
const SOURCE = { source: "crisp", sourceAccount: "website-1" };
const CONTACTS_CSV =
  "email,name,plan\nmaya@example.com,Maya Chen,pro\nleo@example.com,Leo,free\n,Nobody,\n";

let server: Awaited<ReturnType<typeof startE2EServer>>;

async function runImportWorker() {
  const warnings: unknown[] = [];
  const logger = { warn: (...args: unknown[]) => warnings.push(args) };
  const runner: ImportRunner = {
    db: server.owner,
    finder: server.workerDb,
    store: undefined,
    limits: NO_LIMITS,
    authSecret: AUTH_SECRET,
    logger: logger as unknown as ImportRunner["logger"],
  };
  let isBusy = true;
  while (isBusy) {
    isBusy = false;
    for (const job of await dueImports(runner, 5)) {
      isBusy = (await runImportPage(runner, job)) || isBusy;
    }
  }
  expect(warnings).toEqual([]);
}

async function seedHistory() {
  const workspaceId = server.workspace.id;
  const contactId = randomUUID();
  const conversationId = randomUUID();
  await server.owner.insert(importedContact).values({
    ...SOURCE,
    workspaceId,
    id: contactId,
    sourceId: "anna",
    email: EMAIL,
    name: "Anna",
  });
  await server.owner.insert(importedConversation).values({
    ...SOURCE,
    workspaceId,
    id: conversationId,
    sourceId: "session-1",
    contactId,
    subject: "Order 42",
    startedAt: new Date("2025-02-03T10:00:00Z"),
  });
  const messages = [
    { side: "visitor", authorName: "Anna", body: "Where is my parcel?", note: false },
    { side: "teammate", authorName: "Maya", body: "It ships **today**.", note: false },
    { side: "teammate", authorName: "Maya", body: "Refund if it is late", note: true },
  ] as const;
  await server.owner.insert(importedMessage).values(
    messages.map((message, index) => ({
      ...SOURCE,
      ...message,
      workspaceId,
      sourceId: `message-${index}`,
      conversationId,
      position: index,
      createdAt: new Date(Date.UTC(2025, 1, 3, 10, index)),
    })),
  );
  await server.seedConversations(1, "anna");
  await server.owner.update(visitor).set({ email: EMAIL });
}

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator("owner@example.com");
  await seedHistory();
});

test.afterAll(async () => {
  await server.stop();
});

const sheet = (page: Page) => page.getByRole("dialog", { name: "Order 42" });

async function expectReadOnlyThread(page: Page) {
  const thread = sheet(page);
  await expect(thread.getByText("Imported from Crisp. It is read only.")).toBeVisible();
  await expect(thread.locator(".msg.visitor", { hasText: "Where is my parcel?" })).toBeVisible();
  await expect(thread.locator(".msg strong", { hasText: "today" })).toBeVisible();
  await expect(thread.locator(".msg.note")).toContainText("Internal note · Maya");
  await expect(thread.getByRole("textbox")).toHaveCount(0);
  await thread.getByRole("button", { name: "Close" }).click();
  await expect(thread).toHaveCount(0);
}

const importHome = (page: Page) => page.getByRole("button", { name: "Back to import sources" });

test("import source cards show every icon and open the selected tool", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.setViewportSize({ width: 1450, height: 900 });
  await openSettings(page, "Import");
  const grid = page.locator(".import-tools");
  const cards = grid.getByRole("button");
  const columns = () =>
    grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  await expect(cards).toHaveCount(16);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect.poll(columns).toBe(4);
  const icons = grid.locator("use");
  await expect
    .poll(() =>
      icons.evaluateAll(
        (items) => items.filter((icon) => (icon as SVGUseElement).getBBox().width > 0).length,
      ),
    )
    .toBe(16);
  await grid.getByRole("button", { name: "Choose Crisp" }).click({ position: { x: 10, y: 30 } });
  await expect(page.getByRole("heading", { name: "Import from Crisp" })).toBeVisible();
  await expect(page.getByText("Past imports")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Check connection" })).toBeDisabled();
  const key = page.getByLabel("Token key", { exact: true });
  await expect(key).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show Token key" }).click();
  await expect(key).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide Token key" }).click();
  await expect(key).toHaveAttribute("type", "password");
  await importHome(page).click();
  await page.setViewportSize({ width: 360, height: 720 });
  await expect.poll(columns).toBe(2);
  await expect(grid).toBeVisible();
  expect(await grid.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await grid.getByRole("button", { name: "Choose tawk.to" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Import from tawk.to" })).toBeVisible();
  await expect(importHome(page)).toBeInViewport();
  await expect(page.locator(".page [aria-current=step]")).toContainText("Upload");
  const exports = page.getByLabel("Export files", { exact: true });
  await exports.setInputFiles(
    ["one.zip", "two.json"].map((name) => ({
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.from("data"),
    })),
  );
  await page.getByRole("button", { name: "Remove one.zip" }).click();
  const selected = page.locator(".import-selected").getByRole("listitem");
  await expect(selected).toHaveCount(1);
  await expect(selected.getByText("two.json", { exact: true })).toBeVisible();
  await importHome(page).click();
  await expect(grid).toBeVisible();
  await page.context().close();
});

test("drop a file, edit the selection after review, or go straight back to sources", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Import");
  await page.getByRole("button", { name: "Choose CSV file" }).click();
  const target = page.locator(".import-drop").first();
  const drop = async (name: string) => {
    const dataTransfer = await page.evaluateHandle(
      ({ name, csv }) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([csv], name));
        return transfer;
      },
      { name, csv: CONTACTS_CSV },
    );
    await target.dispatchEvent("drop", { dataTransfer });
    await dataTransfer.dispose();
  };
  const check = page.getByRole("button", { name: "Check files" });
  await drop("other.txt");
  await expect(page.getByRole("alert")).toContainText(".csv");
  await expect(check).toBeDisabled();
  await drop("contacts.csv");
  await check.click();
  await expect(page.locator(".page [aria-current=step]")).toContainText("Review");
  await page.getByRole("button", { name: "Edit details" }).click();
  await expect(page.getByText("contacts.csv", { exact: true })).toBeVisible();
  await check.click();
  await expect(page.getByRole("button", { name: "Start import" })).toBeVisible();
  await importHome(page).click();
  await expect(page.getByRole("button", { name: "Choose CSV file" })).toBeVisible();
  await page.context().close();
});

test("a CSV of contacts imports to its summary", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Import");
  await page.getByRole("button", { name: "Choose CSV file" }).click();
  await page.getByLabel("Contacts file").setInputFiles({
    name: "contacts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CONTACTS_CSV),
  });
  await page.getByRole("button", { name: "Check files", exact: true }).click();
  await expect(page.getByText("Found 3 contacts.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Contacts" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Saved replies" })).toHaveCount(0);
  await expect(page.getByText("Are these the user IDs from your app?")).toHaveCount(0);

  await page.getByRole("button", { name: "Start import" }).click();
  await expect(page.getByText("Importing from a CSV file…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel import" })).toBeVisible();
  await importHome(page).click();
  const past = page.locator(".page-row", { hasText: "Past imports" });
  await expect(past.getByText("Running")).toBeVisible();
  await past.getByRole("button", { name: /View the import/ }).click();
  await expect(page.getByRole("button", { name: "Cancel import" })).toBeVisible();
  await runImportWorker();

  await expect(page.getByRole("heading", { name: "Finished" })).toBeVisible();
  await expect(page.getByText("Came in: 2 contacts.")).toBeVisible();
  await expect(page.locator(".import-skipped")).toHaveText("Row 4 It has no email and no user ID.");
  await expect(past).toHaveCount(0);
  await importHome(page).click();
  await expect(past.getByText("Finished")).toBeVisible();
  await past.getByRole("button", { name: /View the import/ }).click();

  await page.getByRole("button", { name: "Import again" }).click();
  await expect(page.getByLabel("Contacts file")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check files", exact: true })).toBeDisabled();

  await page.getByRole("button", { name: "Contacts", exact: true }).click();
  await page.getByRole("button", { name: /^Show/ }).click();
  await page.getByRole("option", { name: "Imported, not visited yet" }).click();
  const row = page.getByRole("row", { name: /Maya Chen/ });
  await expect(row.getByText("From a CSV file")).toBeVisible();
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error("Missing imported contact row");
  await row.click({ position: { x: bounds.width - 8, y: bounds.height / 2 } });
  await expect(page.getByRole("heading", { name: "Maya Chen" })).toBeVisible();
  await page.context().close();
});

test("an imported conversation opens read-only from the side panel and from search", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.getByRole("button", { name: /anna message 0/ }).click();
  const panel = page.locator(".visitor-panel");
  const earlier = panel.getByRole("region", { name: "Earlier conversations from Crisp" });
  await earlier.getByRole("button", { name: /Order 42/ }).click();
  await expectReadOnlyThread(page);

  await page.getByRole("searchbox", { name: "Search conversations" }).fill("parcel");
  const imported = page.getByRole("region", { name: "Earlier conversations from other tools" });
  await expect(imported.getByText("From Crisp")).toBeVisible();
  await imported.getByRole("button", { name: /Anna/ }).click();
  await expectReadOnlyThread(page);

  await panel.getByRole("button", { name: "View contact" }).click();
  await page.getByRole("button", { name: /Order 42/ }).click();
  await expectReadOnlyThread(page);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Anna (anna@example.com)")).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await page.context().close();
});
