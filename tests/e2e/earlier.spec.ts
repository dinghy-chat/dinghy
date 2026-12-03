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

/** One imported conversation of Anna's, with a public thread and a note that stays hidden. */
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
  await expect(section.getByText("Order 42")).toBeVisible();
  await expect(section.locator(".msg.mine", { hasText: "Where is my order?" })).toBeVisible();
  const reply = section.locator(".msg:not(.mine)", { hasText: "It ships today." });
  await expect(reply.locator("strong")).toHaveText("today");
  await expect(section.locator(".who", { hasText: "Maya" })).toBeVisible();
  await expect(section.locator(".msg:not(.mine)", { hasText: "Anything else?" })).toBeVisible();
  await expect(section.locator(".who", { hasText: "Helper" })).toBeVisible();
  await expect(page.getByText("Refund if it is late")).toHaveCount(0);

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
