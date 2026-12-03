import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  importedContact,
  importedConversation,
  importedMessage,
} from "../../apps/server/src/db/schema.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { hostToken } from "../../apps/server/test/host-tokens.ts";
import { say } from "./chat.ts";
import { signedIn } from "./links.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';
const USER_ID = "imported-user";
const EMAIL = "anna@example.com";
const SOURCE = { source: "crisp", sourceAccount: "website-1" };

let server: Awaited<ReturnType<typeof startE2EServer>>;

/** One imported conversation of Anna's, with a note, matched to her by her confirmed user ID. */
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
  await server.createOperator("owner@example.com");
  await seedHistory();
});

test.afterAll(async () => {
  await server.stop();
});

test("a signed-in visitor never sees imported chats, and the operator sees them beside the chat", async ({
  browser,
}) => {
  const token = await hostToken(server.workspace, USER_ID);
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript((value) => {
    (window as unknown as { Dinghy: unknown }).Dinghy = { q: [["identify", value]] };
  }, token);
  const answers: string[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/v1/widget/")) {
      answers.push(response.url());
    }
  });
  await page.goto(`${server.hostOrigin}/app`);
  await page.getByRole("button", { name: "Open chat" }).click();
  await say(page, "Hello again");
  await expect(page.locator(".history > .entry .msg.mine")).toHaveText(["Hello again"]);
  await expect(page.getByText("Where is my order?")).toHaveCount(0);
  expect(answers.filter((url) => url.includes("/earlier"))).toEqual([]);
  const route = await page.request.get(
    `${server.apiOrigin}/v1/widget/${server.workspace.publicKey}/earlier`,
    { headers: { authorization: `Bearer ${token}`, origin: server.hostOrigin } },
  );
  expect(route.status()).toBe(404);
  await page.context().close();

  const operator = await signedIn(browser, server, "owner@example.com");
  await operator.setViewportSize({ width: 1400, height: 900 });
  await operator.getByRole("button", { name: /Hello again/ }).click();
  const earlier = operator
    .locator(".visitor-panel")
    .getByRole("region", { name: "Earlier conversations from Crisp" });
  await earlier.getByRole("button", { name: /Order 42/ }).click();
  await expect(operator.getByText("Where is my order?")).toBeVisible();
  await expect(operator.getByText("Refund if it is late")).toBeVisible();
  await operator.context().close();
});
