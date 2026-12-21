import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { visitor } from "./chat.ts";
import { signedIn, signInOn, signOut } from "./links.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const email = "anna@example.com";
const messages = "**/conversations/*/messages";
const reply = (page: Page) => page.getByRole("textbox", { name: "Your reply" });
const retry = (page: Page) => page.getByRole("button", { name: "Retry send", exact: true });
const discard = (page: Page) => page.getByRole("button", { name: "Discard", exact: true });

test.beforeAll(async () => {
  server = await startE2EServer({
    "/plain": {
      html: '<!doctype html><title>Host</title><script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>',
    },
  });
  await server.createOperator(email);
  await server.createOperator("ben@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

async function failReply(page: Page, text: string) {
  await page.route(messages, (route) => route.abort());
  await reply(page).fill(text);
  await reply(page).press("Enter");
  await expect(page.getByText("Not sent. Select to try again.")).toBeVisible();
}

test("a closed tab recovers the original send ID and waits for an explicit retry", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Which ferry?");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Which ferry?" }).click();
  const first = page.waitForRequest(messages);
  await failReply(page, "The five o'clock sailing.");
  const id = (await first).postDataJSON().clientId;
  const again = await page.context().newPage();
  const address = page.url();
  await page.close();
  const ids: string[] = [];
  again.on("request", (request) => {
    if (request.url().endsWith("/messages")) ids.push(request.postDataJSON().clientId);
  });
  await again.goto(address);
  await expect(retry(again)).toBeVisible();
  await expect(again.locator(".log")).toContainText("The five o'clock sailing.");
  expect(ids).toEqual([]);
  await retry(again).click();
  await expect(customer.locator(".msg:not(.mine)")).toHaveText(["The five o'clock sailing."]);
  await expect(discard(again)).toHaveCount(0);
  expect(ids).toEqual([id]);
  await again.reload();
  await expect(again.locator(".log")).toContainText("The five o'clock sailing.");
  await expect(discard(again)).toHaveCount(0);
  await again.context().close();
  await customer.context().close();
});

test("reopening a tab after a lost response confirms the send from history", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Where do we board?");
  const page = await signedIn(browser, server, email);
  await page.route("**/stream*", (route) => route.abort());
  await page.reload();
  await page.locator(".row", { hasText: "Where do we board?" }).click();
  let attempts = 0;
  await page.route(messages, async (route) => {
    attempts++;
    await route.fetch();
    await route.abort();
  });
  await reply(page).fill("Pier six.");
  await reply(page).press("Enter");
  await expect(discard(page)).toBeVisible();
  await page.goto(new URL("/", page.url()).href);
  const row = page.locator(".row", { hasText: "Pier six." });
  await expect(row).toContainText("Check send");
  await row.click();
  await expect(row).not.toContainText("Check send");
  await expect(page.locator(".msg", { hasText: "Pier six." })).toHaveCount(1);
  await expect(discard(page)).toHaveCount(0);
  await expect(customer.locator(".msg:not(.mine)")).toHaveText(["Pier six."]);
  expect(attempts).toBe(1);
  await page.context().close();
  await customer.context().close();
});

test("a quoted reply saved before quotes had images still opens", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Is the crane loose?");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Is the crane loose?" }).click();
  await page.locator(".bubble-row", { hasText: "Is the crane loose?" }).hover();
  await page.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  await failReply(page, "Bolted down now.");
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const opened = indexedDB.open("dinghy-outbox");
        opened.onsuccess = () => {
          const tx = opened.result.transaction("sends", "readwrite");
          const store = tx.objectStore("sends");
          const rows = store.getAll();
          rows.onsuccess = () => {
            for (const row of rows.result) {
              delete row.line.replyTo.image;
              store.put(row);
            }
          };
          tx.oncomplete = () => {
            opened.result.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  const saved = page.locator(".msg", { hasText: "Bolted down now." });
  await expect(saved.locator(".quote")).toContainText("Is the crane loose?");
  await page.context().close();
  await customer.context().close();
});

test("a recovered internal note stays private and discard reaches another tab", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "My booking");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "My booking" }).click();
  await page.route(messages, (route) => route.abort());
  await page.getByRole("radio", { name: "Note" }).check();
  const note = page.getByRole("textbox", { name: "Your note" });
  await note.fill("Only the team sees this.");
  await note.press("Enter");
  await expect(discard(page)).toBeVisible();
  await page.reload();
  await expect(page.locator(".msg.note")).toContainText("Only the team sees this.");
  await page.unroute(messages);
  await retry(page).click();
  await expect(discard(page)).toHaveCount(0);
  await expect(page.locator(".msg.note")).toContainText("Only the team sees this.");
  await expect(customer.locator(".msg:not(.mine)")).toHaveCount(0);

  await page.getByRole("radio", { name: "Reply" }).check();
  await failReply(page, "This one can go.");
  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(retry(second)).toBeVisible();
  await discard(second).click();
  await expect(discard(page)).toHaveCount(0);
  await page.reload();
  await expect(reply(page)).toBeVisible();
  await expect(page.locator(".log")).not.toContainText("This one can go.");
  await page.context().close();
  await customer.context().close();
});

test("sign-out removes saved replies before another operator uses the browser", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Account switch");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Account switch" }).click();
  await failReply(page, "Unconfirmed and private");
  await page.reload();
  await expect(retry(page)).toBeVisible();
  await signOut(page);
  await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
  for (const account of ["ben@example.com", email]) {
    await signInOn(page, server, account);
    await page.locator(".row", { hasText: "Account switch" }).click();
    await expect(reply(page)).toBeVisible();
    await expect(page.locator(".log")).not.toContainText("Unconfirmed and private");
    await signOut(page);
    await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
  }
  await page.context().close();
  await customer.context().close();
});

test("a failed sign-out keeps the reply in other tabs and after reload", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Still here");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Still here" }).click();
  await failReply(page, "Keep my reply");
  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(retry(second)).toBeVisible();
  await page.route("**/v1/auth/sign-out", (route) => route.abort());
  await signOut(page);
  await expect(page.getByText("Could not sign out. Try again.")).toBeVisible();
  await expect(retry(second)).toBeVisible();
  const beat = page.waitForRequest("**/presence");
  await page.keyboard.press("Escape");
  await beat;
  await page.locator(".row", { hasText: "Still here" }).click();
  await page.reload();
  await expect(retry(page)).toBeVisible();
  await page.context().close();
  await customer.context().close();
});

test("a session check clears saved replies only when the server confirms expiry", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Session check");
  const page = await signedIn(browser, server, email);
  const row = page.locator(".row", { hasText: "Session check" });
  const signedOut = page.getByRole("heading", { name: "Sign in to Dinghy" });
  await row.click();
  await failReply(page, "Before expiry");
  await page.route("**/v1/operator/me", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(signedOut).toBeVisible();
  await page.unroute("**/v1/operator/me");
  await page.reload();
  await expect(retry(page)).toBeVisible();
  await server.revokeSessions();
  await page.reload();
  await expect(signedOut).toBeVisible();
  await signInOn(page, server, email);
  await row.click();
  await expect(reply(page)).toBeVisible();
  await expect(page.locator(".log")).not.toContainText("Before expiry");
  await page.context().close();
  await customer.context().close();
});

test("a temporary storage error does not disable recovery for later sends", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Storage available again");
  const page = await signedIn(browser, server, email);
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name !== "dinghy-outbox") return open(name, version);
      indexedDB.open = open;
      throw new DOMException("Temporary failure", "UnknownError");
    };
  });
  await page.reload();
  await page.locator(".row", { hasText: "Storage available again" }).click();
  await failReply(page, "Save this one");
  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(retry(second)).toBeVisible();
  await page.context().close();
  await customer.context().close();
});

test("the inbox can save again after the browser closes its database", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Storage reset");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Storage reset" }).click();
  await expect(reply(page)).toBeVisible();
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase("dinghy-outbox");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve();
      }),
  );
  await failReply(page, "After reset");
  await page.reload();
  await expect(retry(page)).toBeVisible();
  await page.context().close();
  await customer.context().close();
});

test("a stalled storage transaction cannot hold a reply indefinitely", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Slow storage");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Slow storage" }).click();
  await expect(reply(page)).toBeVisible();
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value) {
      // Keep the real write transaction open until the inbox aborts it.
      const read = () => {
        this.count().onsuccess = read;
      };
      read();
      return add.call(this, value);
    };
  });
  await failReply(page, "Try without storage");
  await expect(page.getByText(/Only saved in this tab/)).toBeVisible();
  await page.reload();
  await expect(reply(page)).toBeVisible();
  await expect(page.locator(".log")).not.toContainText("Try without storage");
  await page.context().close();
  await customer.context().close();
});

test("when storage is full a failed reply can still be retried in this tab", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/plain", "Storage full");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Storage full" }).click();
  await page.evaluate(() => {
    IDBObjectStore.prototype.add = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await failReply(page, "Keep this tab open.");
  await expect(
    page.getByText("Only saved in this tab. Keep it open until you retry or discard."),
  ).toBeVisible();
  await page.unroute(messages);
  await page.getByText("Not sent. Select to try again.").click();
  await expect(customer.locator(".msg:not(.mine)")).toHaveText(["Keep this tab open."]);
  await page.context().close();
  await customer.context().close();
});

test("an interrupted send survives closing the tab before a response", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Which platform?");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Which platform?" }).click();
  // Closing a tab can release a request held by Playwright. Stop it before the network.
  await page.evaluate(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/messages")) {
        document.title = "Sending to the server";
        return new Promise<Response>(() => {});
      }
      return send(input, init);
    };
  });
  await reply(page).fill("Platform nine");
  await reply(page).press("Enter");
  await expect(page).toHaveTitle("Sending to the server");
  const again = await page.context().newPage();
  const address = page.url();
  await page.close();
  await again.goto(address);
  await expect(retry(again)).toBeVisible();
  await expect(again.locator(".log")).toContainText("Platform nine");
  await expect(customer.locator(".msg:not(.mine)")).toHaveCount(0);
  await again.context().close();
  await customer.context().close();
});

test("saved replies expire after a day even if the clock moves back later", async ({ browser }) => {
  const customer = await visitor(browser, server, "/plain", "Old itinerary");
  const page = await signedIn(browser, server, email);
  await page.locator(".row", { hasText: "Old itinerary" }).click();
  await failReply(page, "Depart today");
  const address = page.url();
  const later = await page.context().newPage();
  await later.clock.setFixedTime(new Date(Date.now() + 25 * 60 * 60_000));
  await later.goto(address);
  await expect(reply(later)).toBeVisible();
  await expect(later.locator(".log")).not.toContainText("Depart today");
  await later.clock.setFixedTime(new Date());
  await later.reload();
  await expect(reply(later)).toBeVisible();
  await expect(later.locator(".log")).not.toContainText("Depart today");
  await page.context().close();
  await customer.context().close();
});

test("each workspace keeps its own pending sends", async ({ browser }) => {
  const owner = "multi@example.com";
  await server.createOperator(owner);
  await server.createSecondWorkspace("Harbor", owner);
  const customer = await visitor(browser, server, "/plain", "Switch workspace");
  const page = await signedIn(browser, server, owner);
  await page.goto(new URL(`/?workspace=${server.workspaceId()}`, page.url()).href);
  await page.locator(".row", { hasText: "Switch workspace" }).click();
  await failReply(page, "Back in E2E");
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await switcher.click();
  await page.getByRole("menuitemradio", { name: "Harbor" }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Harbor(,|$)/);
  await expect(discard(page)).toHaveCount(0);
  await switcher.click();
  await page.getByRole("menuitemradio", { name: "E2E" }).click();
  const row = page.locator(".row", { hasText: "Switch workspace" });
  await expect(row).toContainText("Check send");
  await row.click();
  await expect(page.locator(".log")).toContainText("Back in E2E");
  await page.context().close();
  await customer.context().close();
});
