import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  importedContact,
  importedConversation,
  importedMessage,
} from "../../apps/server/src/db/schema.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { hostToken } from "../../apps/server/test/host-tokens.ts";
import type { DinghyApi } from "../../packages/widget/src/shared.ts";
import { say } from "./chat.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';
const USER_ID = "imported-user";
const EMAIL = "anna@example.com";
const SOURCE = { source: "crisp", sourceAccount: "website-1" };

let server: Awaited<ReturnType<typeof startE2EServer>>;
const annaId = randomUUID();

/** One imported conversation of Anna's, with a public thread and a note that stays hidden. */
async function seedHistory() {
  const workspaceId = server.workspace.id;
  const contactId = annaId;
  const conversationId = randomUUID();
  await server.owner.insert(importedContact).values({
    ...SOURCE,
    workspaceId,
    id: contactId,
    sourceId: "anna",
    email: EMAIL,
    name: "Anna",
    appUserId: USER_ID,
  });
  await server.owner.insert(importedConversation).values({
    ...SOURCE,
    workspaceId,
    id: conversationId,
    sourceId: "session-1",
    contactId,
    subject: "Order 42",
    startedAt: new Date("2025-02-03T10:00:00Z"),
    visitorVisible: true,
    endedAt: new Date("2025-02-03T10:30:00Z"),
  });
  const messages = [
    { side: "visitor", authorName: "Anna", body: "Where is my order?", note: false },
    { side: "teammate", authorName: "Maya", body: "It ships **today**.", note: false },
    { side: "teammate", authorName: "Maya", body: "Refund if it is late", note: true },
    { side: "bot", authorName: "Helper", body: "Anything else?", note: false },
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
}

test.beforeAll(async () => {
  server = await startE2EServer({
    "/app": { html: `<!doctype html><title>App</title><h1>App</h1>${SNIPPET}` },
  });
  await seedHistory();
});

test.afterAll(async () => {
  await server.stop();
});

/** The host page, signed in with this host token when there is one. */
async function hostPage(browser: Browser, token: string | null): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  if (token !== null) {
    await page.addInitScript((value) => {
      (window as unknown as { Dinghy: unknown }).Dinghy = { q: [["identify", value]] };
    }, token);
  }
  await page.goto(`${server.hostOrigin}/app`);
  return page;
}

const openChat = (page: Page) => page.getByRole("button", { name: "Open chat" }).click();

const earlierSection = (page: Page) => page.locator(".earlier");
/** The page's requests for earlier conversations, from now on. */
function earlierRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/earlier")) urls.push(request.url());
  });
  return urls;
}
const earlierAnswer = (page: Page) =>
  page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/earlier"));

test("a signed-in visitor reads their earlier conversation, without its note", async ({
  browser,
}) => {
  const token = await hostToken(server.workspace, USER_ID);
  const page = await hostPage(browser, token);
  const asked = earlierRequests(page);
  const answered = earlierAnswer(page);
  await openChat(page);
  await answered;

  const section = earlierSection(page);
  await expect(section.getByText("Where is my order?")).toBeHidden();
  await section.getByText("Earlier conversations").click();
  const thread = page.waitForResponse((response) =>
    new URL(response.url()).pathname.includes("/earlier/"),
  );
  await section.getByText("Order 42").click();
  await thread;
  await expect(section.locator(".msg.mine", { hasText: "Where is my order?" })).toBeVisible();
  const reply = section.locator(".msg:not(.mine)", { hasText: "It ships today." });
  await expect(reply.locator("strong")).toHaveText("today");
  await expect(section.locator(".who", { hasText: "Maya" })).toBeVisible();
  await expect(section.locator(".msg:not(.mine)", { hasText: "Anything else?" })).toBeVisible();
  await expect(section.locator(".who", { hasText: "Helper" })).toBeVisible();
  await expect(page.getByText("Refund if it is late")).toHaveCount(0);
  expect(JSON.stringify(await (await answered).json())).not.toContain("Where is my order?");

  const unread = await page.evaluate(
    () => (window as unknown as { Dinghy: DinghyApi }).Dinghy.state.unread,
  );
  expect(unread).toBe(0);
  await say(page, "Hello again");
  await expect(page.locator(".history > .entry .msg.mine")).toHaveText(["Hello again"]);

  await server.reply("Welcome back");
  await expect(page.locator(".history > .entry .msg:not(.mine)")).toHaveText(["Welcome back"]);
  await page.keyboard.press("Escape");
  await openChat(page);
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
  expect(asked).toHaveLength(1);
});

test("a long earlier conversation shows its first 200 messages, then the rest on Show more", async ({
  browser,
}) => {
  const workspaceId = server.workspace.id;
  const conversationId = randomUUID();
  await server.owner.insert(importedConversation).values({
    ...SOURCE,
    workspaceId,
    id: conversationId,
    sourceId: "session-long",
    contactId: annaId,
    subject: "Long chat",
    startedAt: new Date("2024-01-01T10:00:00Z"),
    visitorVisible: true,
  });
  await server.owner.insert(importedMessage).values(
    Array.from({ length: 201 }, (_, index) => ({
      ...SOURCE,
      workspaceId,
      sourceId: `long-${index}`,
      conversationId,
      position: index,
      side: "visitor" as const,
      body: `Line ${index}`,
      createdAt: new Date(Date.UTC(2024, 0, 1, 10, 0, index)),
    })),
  );
  const page = await hostPage(browser, await hostToken(server.workspace, USER_ID));
  const answered = earlierAnswer(page);
  await openChat(page);
  await answered;
  const section = earlierSection(page);
  await section.getByText("Earlier conversations").click();
  const long = section.locator(".past", { hasText: "Long chat" });
  await long.getByText("Long chat").click();
  await expect(long.getByText("Line 199", { exact: true })).toBeVisible();
  await expect(long.getByText("Line 200", { exact: true })).toHaveCount(0);
  await long.getByRole("button", { name: "Show more" }).click();
  await expect(long.getByText("Line 200", { exact: true })).toBeVisible();
  await expect(long.getByRole("button", { name: "Show more" })).toHaveCount(0);
});

test("an anonymous visitor never asks for earlier conversations", async ({ browser }) => {
  const page = await hostPage(browser, null);
  const asked = earlierRequests(page);
  await openChat(page);
  await say(page, "Hello");
  await page.reload();
  await expect(page.locator(".msg.mine", { hasText: "Hello" })).toBeVisible();
  expect(asked).toEqual([]);
  await expect(earlierSection(page)).toHaveCount(0);
});

test("a host token whose email alone matches sees no earlier conversations", async ({
  browser,
}) => {
  const token = await hostToken(server.workspace, "another-user", { email: EMAIL });
  const page = await hostPage(browser, token);
  const answered = earlierAnswer(page);
  await openChat(page);
  expect(await (await answered).json()).toEqual({ conversations: [] });
  await expect(earlierSection(page)).toHaveCount(0);
});
