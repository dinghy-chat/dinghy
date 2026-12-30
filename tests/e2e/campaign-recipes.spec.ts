import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openInbox, SNIPPET, say } from "./chat.ts";
import { workspaceRequest } from "./workspace-request.ts";

// The recipes of docs/campaigns.md, against a real server: help on the pricing page with no code,
// and a campaign that support writes while the customer's code picks the moment.

const page = (title: string) => ({
  html: `<!doctype html><title>${title}</title><h1>${title}</h1>${SNIPPET}`,
});

let server: Awaited<ReturnType<typeof startE2EServer>>;
/** The repository's deploy key, which saves campaigns, and the app's server key, which sends. */
let deployKey: string;
let serverKey: string;

test.beforeAll(async () => {
  server = await startE2EServer({ "/pricing": page("Pricing"), "/app": page("App") });
  await server.createOperator("julien@shipmail.example");
  deployKey = await server.sendingKey("Deploy", "setup");
  serverKey = await server.sendingKey("Shipmail server");
});

test.afterAll(async () => {
  await server.stop();
});

const api = (key: string, method: string, path: string, body?: unknown) =>
  workspaceRequest(server, key, method, path, body);

/** Saves a campaign as code does, and starts it. */
async function liveCampaign(definition: { key: string } & Record<string, unknown>) {
  const saved = await api(deployKey, "PUT", `/campaigns/by-key/${definition.key}`, definition);
  expect(saved.status).toBe(201);
  expect((await api(deployKey, "POST", `/campaigns/by-key/${definition.key}/resume`)).status).toBe(
    200,
  );
}

const resultsOf = async (key: string) =>
  (await api(serverKey, "GET", `/campaigns/by-key/${key}/results`)).json.variants as Record<
    string,
    number
  >[];

async function newPage(browser: Browser, path: string): Promise<Page> {
  const opened = await (await browser.newContext()).newPage();
  await opened.goto(`${server.hostOrigin}${path}`);
  return opened;
}

test("recipe 3: help on the pricing page, with no code", async ({ browser }) => {
  await liveCampaign({
    key: "pricing-help",
    name: "Pricing help",
    trigger: { type: "page", url: "/pricing*", seconds: 2 },
    message: {
      sender: { email: "julien@shipmail.example" },
      body: "Comparing plans? I can tell you which one fits.",
    },
    presentation: { startConversation: "on_reply", show: "preview", ifConversationOpen: "skip" },
  });

  const elsewhere = await newPage(browser, "/app");
  await elsewhere.waitForTimeout(3000);
  await expect(elsewhere.locator(".preview")).toHaveCount(0);

  const visitor = await newPage(browser, "/pricing");
  const card = visitor.locator(".preview");
  await expect(card).toContainText("Comparing plans?", { timeout: 10_000 });
  // The server stores nothing about this visitor before they answer.
  expect(await server.visitorCount()).toBe(0);
  await expect.poll(async () => (await resultsOf("pricing-help"))[0]?.read).toBe(0);

  await card.locator(".peek").click();
  await expect(visitor.locator(".panel .msg", { hasText: "Comparing plans?" })).toBeVisible();
  await say(visitor, "Which plan has the API?");
  await expect.poll(() => server.visitorCount()).toBe(1);
  const conversations = await api(serverKey, "GET", "/conversations?status=open");
  const [conversation] = conversations.json.conversations as { id: string }[];
  const messages = await api(serverKey, "GET", `/conversations/${conversation?.id}/messages`);
  const bodies = (messages.json.messages as { body: string }[]).map((one) => one.body);
  expect(bodies).toEqual([
    "Comparing plans? I can tell you which one fits.",
    "Which plan has the API?",
  ]);
  await expect
    .poll(async () => (await resultsOf("pricing-help"))[0])
    .toMatchObject({ entered: 1, sent: 1, read: 1, replied: 1, conversationsStarted: 1 });

  // Once per page load: the card does not come back on this page.
  await visitor.waitForTimeout(3000);
  await expect(card).toHaveCount(0);
});

test("recipe 5: text in the dashboard, trigger in code", async ({ browser }) => {
  await liveCampaign({
    key: "onboarding-done",
    name: "Onboarding done",
    trigger: { type: "api" },
    message: {
      sender: { email: "julien@shipmail.example" },
      body: 'You are all set on {{ data.plan | default: "your plan" }}! Anything I can help with?',
    },
    presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
  });
  // The customer's server, when onboarding ends.
  const sent = await api(serverKey, "POST", "/campaigns/by-key/onboarding-done/send", {
    clientId: randomUUID(),
    visitor: { userId: "shipmail-5", name: "Grace Hopper" },
    data: { plan: "Pro" },
  });
  expect(sent.status).toBe(201);

  const visitor = await (await browser.newContext()).newPage();
  const token = await server.hostToken("shipmail-5");
  await visitor.addInitScript((value) => {
    (window as unknown as { Dinghy: unknown }).Dinghy = { q: [["identify", value]] };
  }, token);
  await visitor.goto(`${server.hostOrigin}/app`);
  await expect(visitor.locator(".launcher.nudge .badge")).toHaveText("1");
  await visitor.getByRole("button", { name: /Open chat/ }).click();
  await expect(visitor.locator(".msg", { hasText: "You are all set on Pro!" })).toBeVisible();
  await say(visitor, "All good, thanks");
  // Support reads the rates in the campaign's results, with no deploy.
  await expect
    .poll(async () => (await resultsOf("onboarding-done"))[0])
    .toMatchObject({ sent: 1, delivered: 1, read: 1, replied: 1 });
  const operator = await (await browser.newContext()).newPage();
  await openInbox(operator, server, "julien@shipmail.example");
  await operator.getByRole("button", { name: "Campaigns", exact: true }).click();
  await operator.getByRole("button", { name: /^Onboarding done/ }).click();
  await operator.getByRole("radio", { name: "Results" }).check();
  await operator.getByRole("button", { name: "View conversations with replies" }).click();
  const dialog = operator.getByRole("dialog");
  const reply = dialog.getByRole("link", { name: /Grace Hopper/ });
  await expect(reply).toHaveAttribute("target", "_blank");
  const href = await reply.getAttribute("href");
  expect(href).toMatch(/^\/\?workspace=.+&conversation=.+/);
  await dialog.getByRole("button", { name: "Close" }).click();
  // The pointer reaches a bar while it still grows, and the tooltip follows it to its full height.
  await operator.evaluate(() => {
    const slow = new CSSStyleSheet();
    slow.replaceSync(".day-bar i { animation-duration: 1.5s !important; }");
    document.adoptedStyleSheets = [slow];
  });
  await operator.getByRole("button", { name: "Analytics", exact: true }).click();
  await operator.getByRole("radio", { name: "7 days" }).check();
  await expect(operator.locator(".day-bar")).toHaveCount(7);
  // A day's whole column responds, but the tooltip sits just above its actual value.
  const bars = operator.locator(".day-bar");
  const { height } = (await bars.last().boundingBox()) ?? { height: 0 };
  for (const [bar, y] of [
    // First, and low on the bar, so the pointer is on it before it has grown.
    [bars.last(), height - 4],
    [bars.first(), 2],
  ] as const) {
    await bar.hover({ position: { x: 2, y } });
    const tip = operator.locator(".chart-tip");
    const value = await bar.getAttribute("data-value");
    if (value === null) throw new Error("Missing daily count");
    expect(value).toMatch(/^\d+ conversations?$/);
    await expect(tip).toContainText(value);
    await bar.evaluate((column) =>
      Promise.all(column.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    await expect(async () => {
      const gap = await bar.evaluate((column) => {
        const mark = column.querySelector("i");
        const card = document.querySelector(".chart-tip");
        if (!mark || !card) throw new Error("Missing daily value or tooltip");
        return mark.getBoundingClientRect().top - card.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(12);
    }).toPass({ timeout: 5_000 });
  }
  for (const [label, count] of [
    ["Show daily counts", 7],
    ["Show hourly counts", 24],
  ] as const) {
    const summary = operator.getByText(label);
    await summary.focus();
    await summary.press("Enter");
    await expect(operator.locator("details[open].report-table tbody tr")).toHaveCount(count);
    await summary.press("Enter");
  }
  await operator.getByRole("button", { name: /^No first reply/ }).click();
  await expect(dialog).toContainText("7 days through");
  await expect(dialog.getByRole("link", { name: /Grace Hopper/ }).locator("time")).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Grace Hopper/ }).locator(".chip")).toHaveText(
    "Open",
  );
  await expect(dialog.getByRole("link", { name: /Grace Hopper/ })).toHaveAttribute(
    "href",
    href ?? "",
  );
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(operator.getByRole("radio", { name: "7 days" })).toBeChecked();
});

test("an open Campaigns page counts a page card's shows, which record no event, within a minute", async ({
  browser,
}) => {
  await liveCampaign({
    key: "app-hello",
    name: "App hello",
    trigger: { type: "page", url: "/app*", seconds: 1 },
    message: { sender: { email: "julien@shipmail.example" }, body: "Need a hand with setup?" },
    presentation: { startConversation: "on_reply", show: "preview", ifConversationOpen: "skip" },
  });
  const operator = await (await browser.newContext()).newPage();
  await operator.clock.install();
  await openInbox(operator, server, "julien@shipmail.example");
  await operator.getByRole("button", { name: "Campaigns", exact: true }).click();
  const sent = operator
    .getByRole("button", { name: /^App hello/ })
    .locator(".row-stat")
    .first();
  await expect(sent).toContainText("0sent");
  // The first stream's `ready` loads the list once more, and that load must end first.
  await operator.waitForTimeout(1000);

  const visitor = await newPage(browser, "/app");
  await expect(visitor.locator(".preview")).toContainText("Need a hand", { timeout: 10_000 });
  await expect.poll(async () => (await resultsOf("app-hello"))[0]?.sent).toBe(1);
  await operator.waitForTimeout(1000);
  await expect(sent).toContainText("0sent");
  await operator.clock.runFor(60_000);
  await expect(sent).toContainText("1sent");
});
