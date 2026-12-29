import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signedIn } from "./links.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
let harborId: string;

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator("owner@example.com");
  await server.seedConversations(1, "Address");
  harborId = (await server.createSecondWorkspace("Harbor", "owner@example.com")).id;
});

test.afterAll(async () => {
  await server.stop();
});

const menu = (page: Page) => page.getByRole("navigation", { name: "Main menu" });

test("each screen has its own address, so a reload stays on it", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  const workspace = `workspace=${server.workspace.id}`;

  await page.locator(".row", { hasText: "Address message 0" }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?${workspace}&conversation=`));
  await page.reload();
  await expect(page.locator(".row[aria-current='true']")).toContainText("Address message 0");

  for (const [name, path] of [
    ["Contacts", "/contacts"],
    ["Visitors", "/visitors"],
    ["Analytics", "/analytics"],
  ] as const) {
    await menu(page).getByRole("button", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}\\?${workspace}$`));
    await page.reload();
    await expect(menu(page).getByRole("button", { name, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }

  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/conversation=/);
  await expect(menu(page).getByRole("button", { name: "Inbox", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".row[aria-current='true']")).toContainText("Address message 0");
});

test("Back to another workspace's conversation opens that workspace", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await page.goto(`${server.apiOrigin}/?workspace=${server.workspace.id}`);
  await page.locator(".row", { hasText: "Address message 0" }).click();
  await expect(page).toHaveURL(/conversation=/);
  const conversation = page.url();

  await switcher.click();
  await page.getByRole("menuitemradio", { name: "Harbor" }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  const harbor = `${server.apiOrigin}/?workspace=${harborId}`;
  await expect(page).toHaveURL(harbor);

  await page.goBack();
  await expect(switcher).toHaveAccessibleName(/^Workspace: E2E/);
  await expect(page).toHaveURL(conversation);
  await expect(page.locator(".row[aria-current='true']")).toContainText("Address message 0");

  await page.goForward();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  await expect(page).toHaveURL(harbor);
  await page.context().close();
});

test("an inbox link stays with its workspace when another tab changes the default", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  const harbor = `${server.apiOrigin}/?workspace=${harborId}`;
  await page.goto(harbor);
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  await page.goto(server.apiOrigin);
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  await expect(page).toHaveURL(harbor);
  const bookmark = page.url();

  const other = await page.context().newPage();
  await other.goto(`${server.apiOrigin}/?workspace=${server.workspace.id}`);
  await expect(other.getByRole("button", { name: "Workspace: E2E" })).toBeVisible();

  // Opening Profile refreshes the account in the first tab.
  await page.getByRole("button", { name: "Your account" }).click();
  const refresh = page.waitForResponse("**/v1/operator/me");
  await page.getByRole("menuitem", { name: "Profile" }).click();
  await (await refresh).finished();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  await page.goto(bookmark);
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor/);
  await other.reload();
  await expect(other.getByRole("button", { name: "Workspace: E2E" })).toBeVisible();
  await page.context().close();
});

test("a link to a workspace the operator cannot open gives way to the one shown", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  // The app opens the workspace used last in place of the one it cannot open.
  await page.goto(`${server.apiOrigin}/?workspace=${server.workspace.id}`);
  await expect(page.getByRole("button", { name: /^Workspace: E2E/ })).toBeVisible();
  const gone = "00000000-0000-4000-8000-000000000000";
  await page.goto(`${server.apiOrigin}/?workspace=${gone}&conversation=${gone}`);
  await expect(page.getByRole("button", { name: /^Workspace: E2E/ })).toBeVisible();
  await page.locator(".row", { hasText: "Address message 0" }).click();
  await expect(page).toHaveURL(new RegExp(`workspace=${server.workspace.id}&conversation=`));
});

test("a reload with a conversation open asks for the list at once, and once", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.goto(`${server.apiOrigin}/?workspace=${server.workspace.id}`);
  await page.locator(".row", { hasText: "Address message 0" }).click();
  await expect(page).toHaveURL(/conversation=/);
  const lists: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/conversations?status=")) lists.push(request.url());
  });
  // The list loads once more when the stream is ready, so the stream waits.
  await page.route("**/stream*", () => {});
  const { promise: held, resolve: answerMe } = Promise.withResolvers<void>();
  await page.route("**/v1/operator/me", async (route) => {
    await held;
    await route.continue();
  });
  const early = page.waitForRequest((request) => request.url().includes("/conversations?status="));
  await page.reload();
  await early;
  answerMe();
  await expect(page.locator(".row[aria-current='true']")).toContainText("Address message 0");
  await expect(page.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  expect(lists).toHaveLength(1);

  // A filter in the address asks for another list, which waits for the account as before.
  lists.length = 0;
  await page.goto(`${page.url()}&view=closed`);
  await expect(page.getByRole("button", { name: /^Workspace: E2E/ })).toBeVisible();
  await expect.poll(() => lists.length).toBeGreaterThan(0);
  expect(lists[0]).toContain("status=closed");
  await page.context().close();
});

test("a link opened signed out asks to sign in, and shows nothing else first", async ({ page }) => {
  const link = `/?workspace=${server.workspace.id}&conversation=00000000-0000-4000-8000-000000000000`;
  const refused = page.waitForResponse((response) =>
    response.url().includes("/conversations?status="),
  );
  // Every element of the app's frame that shows, also for one drawing.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      for (const one of document.querySelectorAll(".app, .row, .bad")) seen.push(one.className);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(server.apiOrigin + link);
  expect((await refused).status()).toBe(401);
  await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
  expect(await page.evaluate(() => (window as { seen?: string[] }).seen)).toEqual([]);
});
