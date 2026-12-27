import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { openWidget, SNIPPET, setVisibility } from "./chat.ts";
import { signedIn } from "./links.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": { html: `<!doctype html><title>Host</title>${SNIPPET}` },
  });
  await server.createOperator("anna@example.com");
  await server.createOperator("ben@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test("the widget shows the team going online and away without naming anyone", async ({
  browser,
  page: visitor,
}) => {
  await visitor.clock.install();
  await openWidget(visitor, server);
  await expect(visitor.getByText("Away, we reply")).toBeVisible();
  await expect(visitor.getByText("Online", { exact: true })).toHaveCount(0);

  const anna = await signedIn(browser, server, "anna@example.com");
  await expect(anna.getByRole("button", { name: "Analytics" })).toBeVisible();
  await visitor.reload();
  await visitor.getByRole("button", { name: "Open chat" }).click();
  await expect(visitor.getByText("Online", { exact: true })).toBeVisible();
  await expect(visitor.getByText("Away, we reply")).toHaveCount(0);
  await expect(visitor.getByText("anna@example.com")).toHaveCount(0);

  const account = anna.getByRole("button", { name: "Your account, Available" });
  await expect(account.locator(".status-dot")).not.toHaveClass(/away/);
  await account.click();
  await anna.getByRole("menuitem", { name: "Set yourself as away" }).click();
  await expect(anna.getByRole("button", { name: "Your account, Away" })).toBeVisible();
  await expect(anna.locator(".me .status-dot")).toHaveClass(/away/);
  // Advance only the visitor's clock. Waiting for a real poll also lets a stale heartbeat expire.
  await visitor.clock.fastForward(30_000);
  await expect(visitor.getByText("Away, we reply")).toBeVisible();

  await anna.getByRole("button", { name: "Your account, Away" }).click();
  await anna.getByRole("menuitem", { name: "Set yourself as available" }).click();
  await expect(anna.getByRole("button", { name: "Your account, Available" })).toBeVisible();
  await anna.context().close();
});

test("an operator sees who has a conversation open, and it clears when they leave @smoke", async ({
  browser,
}) => {
  await server.seedConversations(1, "shared");
  const anna = await signedIn(browser, server, "anna@example.com");
  const ben = await signedIn(browser, server, "ben@example.com");
  await anna.clock.install();
  const viewing = anna.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/presence") &&
      response.request().postDataJSON().viewing !== null,
  );
  await anna.locator(".row", { hasText: "shared" }).click();
  await viewing;
  await ben.locator(".row", { hasText: "shared" }).click();
  await expect(ben.locator(".thread .replying")).toHaveText(
    /anna@example\.com has this conversation open/,
  );

  // Ben's first heartbeat has arrived. Anna sees it on her next one.
  const annaSees = anna.locator(".thread .replying");
  await anna.clock.fastForward(10_000);
  await expect(annaSees).toHaveText(/ben@example\.com has this conversation open/);
  await expect(anna.locator(".row em")).toHaveText(/ben@example\.com has this conversation open/);

  await ben.close();
  // The closing tab's leave can reach the server just after Anna asks.
  await expect
    .poll(async () => {
      await anna.clock.fastForward(10_000);
      return annaSees.count();
    })
    .toBe(0);
  await anna.context().close();
  await server.closeConversations();
});

test("with no mail server, the widget does not promise a reply by email", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  const answered = page.waitForResponse((response) => response.url().endsWith("/presence"));
  await page.getByRole("button", { name: "Open chat" }).click();
  expect((await (await answered).json()).emailReplies).toBe(false);
  const message = page.getByRole("textbox", { name: "Your message" });
  await message.fill("Hello");
  await message.press("Enter");
  await expect(page.getByText("Hello")).toBeVisible();
  await expect(page.getByLabel("Your email")).toHaveCount(0);
});

test("a closed widget asks nothing about the team", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/presence")) asked.push(request.url());
  });
  await page.goto(`${server.hostOrigin}/plain`);
  await expect(page.getByRole("button", { name: "Open chat" })).toBeVisible();
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect.poll(() => asked.length).toBe(1);
});

test("a hidden tab keeps its operator online, and the header marks them", async ({
  browser,
  page: visitor,
}) => {
  // Ben has no other tab open: only the hidden one can keep him online.
  const ben = await signedIn(browser, server, "ben@example.com");
  const hiddenBeat = ben.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      request.url().endsWith("/presence") &&
      request.postDataJSON().hidden === true,
  );
  await setVisibility(ben, "hidden");
  expect((await hiddenBeat).postDataJSON().viewing).toBeNull();

  await visitor.clock.install();
  await openWidget(visitor, server);
  await expect(visitor.getByText("Online", { exact: true })).toBeVisible();
  const benFace = visitor.locator(".faces > span", { hasText: "B" });
  await expect(benFace).toHaveCount(1);
  await expect(benFace.locator("i")).toHaveCount(1);

  // The next check fails: no face keeps its dot.
  await visitor.route("**/presence", (route) => route.abort());
  await visitor.clock.runFor(30_000);
  await expect(visitor.getByText("Online", { exact: true })).toHaveCount(0);
  await expect(visitor.locator(".faces i")).toHaveCount(0);
  await ben.context().close();
});

test("a tab hidden while the inbox opens beats as hidden, so its mark lasts", async ({
  browser,
}) => {
  const anna = await signedIn(browser, server, "anna@example.com");
  const hiddenBeats: boolean[] = [];
  anna.on("request", (request) => {
    if (request.url().endsWith("/presence") && request.method() === "PUT") {
      hiddenBeats.push((request.postDataJSON() as { hidden: boolean }).hidden);
    }
  });
  // React runs effects after the first draw, so a tab that hides as the inbox first draws has no
  // listener yet.
  await anna.addInitScript(() => {
    const watcher = new MutationObserver(() => {
      if (document.querySelector("nav.nav") === null) return;
      watcher.disconnect();
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    watcher.observe(document, { childList: true, subtree: true });
  });
  await anna.reload();
  await expect(anna.getByRole("button", { name: "Analytics" })).toBeVisible();
  await expect.poll(() => hiddenBeats.at(-1)).toBe(true);
  await anna.context().close();
});
