import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  importedContact,
  importedConversation,
  importedMessage,
  visitor,
} from "../../apps/server/src/db/schema.ts";
import { type ImportRunner, runImports } from "../../apps/server/src/imports/runner.ts";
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
  while (isBusy) isBusy = await runImports(runner, 5);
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

test("a CSV of contacts imports to its summary", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Import");
  await page.getByRole("button", { name: "Choose A CSV file" }).click();
  await page.getByLabel("Contacts file").setInputFiles({
    name: "contacts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CONTACTS_CSV),
  });
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText("Found 3 contacts.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Contacts" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Saved replies" })).toHaveCount(0);
  await expect(page.getByText("Are these the user IDs from your app?")).toHaveCount(0);

  await page.getByRole("button", { name: "Start import" }).click();
  await expect(page.getByText("Importing from a CSV file…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel import" })).toBeVisible();
  await runImportWorker();

  await expect(page.getByRole("heading", { name: "Finished" })).toBeVisible();
  await expect(page.getByText("Came in: 2 contacts.")).toBeVisible();
  await expect(page.locator(".import-skipped")).toHaveText("Row 4 It has no email and no user ID.");
  await expect(
    page.locator(".page-row", { hasText: "Past imports" }).getByText("Finished"),
  ).toBeVisible();

  await page.getByRole("button", { name: "Import again" }).click();
  await expect(page.getByLabel("Contacts file")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check", exact: true })).toBeDisabled();

  await page.getByRole("button", { name: "Contacts", exact: true }).click();
  await page.getByRole("button", { name: /^Show/ }).click();
  await page.getByRole("option", { name: "Imported, not visited yet" }).click();
  const row = page.getByRole("row", { name: /Maya Chen/ });
  await expect(row.getByText("From a CSV file")).toBeVisible();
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
