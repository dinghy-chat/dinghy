import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signedIn } from "./links.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator("alice@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

const row = (page: Page, text: string) => page.locator(".row", { hasText: text });

function contactRequests(page: Page) {
  const reads = { contact: 0, imported: 0 };
  page.on("request", (request) => {
    if (request.method() !== "GET") return;
    const path = new URL(request.url()).pathname;
    if (/\/contacts\/[^/]+$/.test(path)) reads.contact++;
    if (/\/contacts\/[^/]+\/imported$/.test(path)) reads.imported++;
  });
  return reads;
}

test("a narrow inbox waits for the visitor panel once per conversation", async ({ browser }) => {
  await server.seedConversations(2, "Panel");
  const page = await signedIn(browser, server, "alice@example.com");
  await page.setViewportSize({ width: 1000, height: 800 });
  const reads = contactRequests(page);
  await row(page, "Panel message 1").click();
  await expect(page.locator(".msg.visitor")).toHaveText("Panel message 1");
  await expect(page.locator(".visitor-panel")).toHaveCount(0);
  expect(reads).toEqual({ contact: 0, imported: 0 });

  await server.visitorBurst(["Still waiting"]);
  await expect(page.locator(".msg.visitor").last()).toHaveText("Still waiting");
  expect(reads).toEqual({ contact: 0, imported: 0 });

  await page.getByRole("button", { name: "Show the visitor's details" }).click();
  await expect(page.locator(".visitor-panel .note-field")).toBeVisible();
  expect(reads).toEqual({ contact: 1, imported: 1 });
  await page
    .locator(".visitor-panel")
    .getByRole("button", { name: "Hide the visitor's details" })
    .click();
  await expect(page.locator(".visitor-panel")).toHaveCount(0);
  expect(reads).toEqual({ contact: 1, imported: 1 });
  await server.visitorBurst(["Another question"]);
  await expect(page.locator(".msg.visitor").last()).toHaveText("Another question");
  expect(reads).toEqual({ contact: 2, imported: 1 });

  await page.getByRole("button", { name: "Show the visitor's details" }).click();
  await expect(page.locator(".visitor-panel .note-field")).toBeVisible();
  expect(reads).toEqual({ contact: 2, imported: 1 });
  await page
    .locator(".visitor-panel")
    .getByRole("button", { name: "Hide the visitor's details" })
    .click();
  await expect(page.locator(".visitor-panel")).toHaveCount(0);

  await row(page, "Panel message 0").click();
  await expect(page.locator(".msg.visitor")).toHaveText("Panel message 0");
  expect(reads).toEqual({ contact: 2, imported: 1 });
  await page.context().close();
});

for (const closed of [false, true]) {
  test(`a wide inbox loads the visitor panel alongside messages when ${closed ? "closed" : "open"}`, async ({
    browser,
  }) => {
    const prefix = closed ? "WideClosed" : "WideOpen";
    await server.seedConversations(1, prefix);
    const page = await signedIn(browser, server, "alice@example.com");
    if (closed) await page.evaluate(() => localStorage.setItem("dinghy.panel.open", "closed"));
    const reads = contactRequests(page);
    const held = Promise.withResolvers<void>();
    await page.route("**/conversations/*/messages*", async (route) => {
      await held.promise;
      await route.continue();
    });
    await row(page, `${prefix} message 0`).click();
    await expect.poll(() => reads).toEqual({ contact: 1, imported: 1 });
    held.resolve();
    await expect(page.locator(".msg.visitor")).toHaveText(`${prefix} message 0`);
    await expect(page.locator(".visitor-panel")).toHaveCount(closed ? 0 : 1);
    await page.context().close();
  });
}

test("widening the inbox starts loads even with the visitor panel stored closed", async ({
  browser,
}) => {
  await server.seedConversations(1, "Resize");
  const page = await signedIn(browser, server, "alice@example.com");
  await page.evaluate(() => localStorage.setItem("dinghy.panel.open", "closed"));
  await page.setViewportSize({ width: 1000, height: 800 });
  const reads = contactRequests(page);
  await row(page, "Resize message 0").click();
  await expect(page.locator(".msg.visitor")).toHaveText("Resize message 0");
  expect(reads).toEqual({ contact: 0, imported: 0 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(() => reads).toEqual({ contact: 1, imported: 1 });
  await expect(page.locator(".visitor-panel")).toHaveCount(0);
  await page.setViewportSize({ width: 1000, height: 800 });
  await server.visitorBurst(["Narrow again"]);
  await expect(page.locator(".msg.visitor").last()).toHaveText("Narrow again");
  expect(reads).toEqual({ contact: 2, imported: 1 });
  await page.context().close();
});

test("the visitor panel keeps a note draft while imported history loads or fails", async ({
  browser,
}) => {
  await server.seedConversations(1, "Note");
  const page = await signedIn(browser, server, "alice@example.com");
  await page.setViewportSize({ width: 1000, height: 800 });
  const held = Promise.withResolvers<void>();
  await page.route("**/contacts/*/imported", async (route) => {
    await held.promise;
    await route.fulfill({ status: 503 });
  });
  await row(page, "Note message 0").click();
  await page.getByRole("button", { name: "Show the visitor's details" }).click();
  const panel = page.locator(".visitor-panel");
  const note = panel.locator(".note-field");
  await note.fill("Call tomorrow");
  await expect(panel.getByText("Loading...")).toBeVisible();
  held.resolve();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText("Loading...")).toHaveCount(0);
  await expect(note).toHaveValue("Call tomorrow");
  await page.context().close();
});
