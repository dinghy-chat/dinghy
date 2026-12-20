import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signInOn, signOut } from "./links.ts";
import { openSettings } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator("anna@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test("an owner can change the visitor email delay and a member only sees personal alerts", async ({
  page,
}) => {
  const mail = await startE2EServer({}, { emailAvailable: true });
  try {
    await mail.createOperator("owner@example.com");
    await mail.createOperator("member@example.com", { role: "member" });
    await signInOn(page, mail, "owner@example.com");
    await openSettings(page, "Notifications");
    const visitor = page.getByRole("region", { name: "Visitor emails" });
    const delay = visitor.getByRole("button", { name: /Email visitors about unread replies/ });
    await expect(delay).toHaveText("After 5 minutes");
    await delay.click();
    await page.getByRole("option", { name: "After 1 minute", exact: true }).click();
    await expect(delay).toHaveText("After 1 minute");
    await page.reload();
    await expect(delay).toHaveText("After 1 minute");
    await delay.click();
    await page.getByRole("option", { name: "Never" }).click();
    await expect(delay).toHaveText("Never");
    await signOut(page);
    await signInOn(page, mail, "member@example.com");
    await openSettings(page, "Notifications");
    await expect(page.getByRole("checkbox", { name: "Email me about new messages" })).toBeVisible();
    await expect(visitor).toHaveCount(0);
  } finally {
    await mail.stop();
  }
});

test("previewing the chime keeps alerts off and each channel explains its setup", async ({
  page,
}) => {
  await page.route("**/workspaces/*/alerts", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), pushKey: null, telegramAvailable: false },
    });
  });
  await signInOn(page, server, "anna@example.com");
  await openSettings(page, "Notifications");
  const actions = [
    ["Turn on", "Browser notifications", "web push keys", "self-hosting#install-it-by-hand"],
    ["Connect Telegram", "Telegram", "Telegram bot", "self-hosting#telegram-alerts"],
    ["Enable email", "Email", "outgoing mail", "self-hosting#settings"],
  ] as const;
  for (const [action, title, requirement, guide] of actions) {
    const button = page.getByRole("button", { name: action, exact: true });
    await expect(button).toHaveAccessibleDescription(new RegExp(requirement));
    await button.hover();
    await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await button.getByText(requirement).click();
    await expect(dialog).toContainText(requirement);
    await expect(dialog.getByRole("link", { name: "Setup guide" })).toHaveAttribute(
      "href",
      `https://dinghy.chat/docs/${guide}`,
    );
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(button).toBeFocused();
    for (const label of [title, action]) {
      await button.getByText(label, { exact: true }).click();
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  }
  await expect(page.getByText("Alerts on · Sound")).toBeVisible();
  const sound = page.getByRole("checkbox", { name: "Play a sound for new messages" });
  await sound.uncheck();
  await expect(page.getByText("Alerts off", { exact: true })).toBeVisible();
  const preview = page.getByRole("button", { name: "Preview", exact: true });
  await preview.click();
  await expect(preview).toBeDisabled();
  await expect(preview).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(sound).not.toBeChecked();
  await page.reload();
  await expect(sound).not.toBeChecked();
  await sound.check();
  await expect(page.getByText("Alerts on · Sound")).toBeVisible();
});

// A browser in CI cannot reach a real push service, so only the call to it is replaced. A real
// phone check covers that part by hand.
const FAKE_PUSH = () => {
  let current: unknown = null;
  const fake = {
    endpoint: "https://fcm.googleapis.com/fcm/send/e2e",
    toJSON: () => ({
      endpoint: fake.endpoint,
      keys: {
        p256dh:
          "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
        auth: "tBHItJI5svbpez7KI4CCXg",
      },
    }),
    unsubscribe: async () => {
      current = null;
      return true;
    },
  };
  PushManager.prototype.subscribe = async () => {
    current = fake;
    return fake as unknown as PushSubscription;
  };
  PushManager.prototype.getSubscription = async () => current as PushSubscription | null;
};

test("an operator turns on notifications and receives a test, and sign-out ends them @smoke", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium grants notifications in a headless test");
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.grantPermissions(["notifications"], { origin: server.apiOrigin });
  await page.addInitScript(FAKE_PUSH);
  await signInOn(page, server, "anna@example.com");

  const before = server.pushed.length;
  await openSettings(page, "Notifications");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("status")).toContainText("The test was sent");
  await expect(page.getByText(/^Alerts on/)).toContainText("Browser notifications");
  expect(server.pushed.length).toBe(before + 1);
  expect(server.pushed.at(-1)).toContain("fcm.googleapis.com");
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect.poll(() => server.pushed.length).toBe(before + 2);

  await expect(page.getByRole("button", { name: "Enable email" })).toHaveAccessibleDescription(
    /outgoing mail/,
  );
  await expect(page.getByText(/web push keys|Telegram bot/)).toHaveCount(0);
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.locator(".page")).toHaveCount(0);

  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
  const remaining = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.pushManager.getSubscription();
  });
  expect(remaining).toBeNull();
  await context.close();
});

test("an operator connects Telegram, sends a test there and disconnects", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signInOn(page, server, "anna@example.com");
  await context.route("https://t.me/**", (route) => route.fulfill({ body: "Telegram" }));
  await openSettings(page, "Notifications");
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Connect Telegram" }).click();
  await expect(page.getByText("Waiting for Telegram…")).toBeVisible();
  // One click opens Telegram with the link that the button also holds.
  const telegram = await opened;
  const link = await page.getByRole("link", { name: "Open Telegram" }).getAttribute("href");
  await expect.poll(() => telegram.url()).toBe(link);
  const code = new URL(link ?? "").searchParams.get("start") ?? "";
  await server.telegramStart(code);
  await expect(page.getByText("Alerts go to Anna in Telegram.")).toBeVisible();

  await expect(page.getByText(/^Alerts on/)).toContainText("Telegram");
  const before = server.telegramMessages().length;
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByRole("status")).toContainText("It should appear in Telegram");
  expect(server.telegramMessages().length).toBe(before + 1);

  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("button", { name: "Connect Telegram" })).toBeVisible();
  await context.close();
});

test("the service worker registers from the root under the page's CSP", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.apiOrigin);
  const scope = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register("/sw.js");
    return registration.scope;
  });
  expect(scope).toBe(`${server.apiOrigin}/`);
  await context.close();
});

test("a link from a notification opens its conversation", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await server.seedConversations(1, "deep link");
  await signInOn(page, server, "anna@example.com");
  await expect(page.locator(".row", { hasText: "deep link" })).toBeVisible();
  await page.locator(".row", { hasText: "deep link" }).click();
  await expect(page.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  const target = await page.evaluate(async () => {
    const me = await (await fetch("/v1/operator/me")).json();
    const base = `/v1/operator/workspaces/${me.workspaces[0].workspaceId}`;
    const list = await (await fetch(`${base}/conversations?status=open&limit=1`)).json();
    return {
      workspaceId: me.workspaces[0].workspaceId as string,
      conversationId: list.conversations[0].id as string,
    };
  });
  const fresh = await context.newPage();
  await fresh.goto(
    `${server.apiOrigin}/?workspace=${target.workspaceId}&conversation=${target.conversationId}`,
  );
  await expect(fresh.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  await server.closeConversations();
  await context.close();
});
