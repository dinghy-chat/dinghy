import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import type { DinghyApi } from "../../packages/widget/src/shared.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';
const PLAIN = `<!doctype html><title>Host</title><h1>Host</h1>${SNIPPET}`;
// A site that does what real sites do to an embedded widget.
const HOSTILE = `<!doctype html><title>Hostile</title>
<style>
  html { font-size: 10px; }
  body > div { display: none; }
  * { color: lime !important; }
  button, textarea, input { all: unset; }
  dinghy-chat { display: none; }
</style>
<script>
  // A site's single-key shortcut, as many products have.
  document.addEventListener("keydown", (event) => {
    window.__shortcuts = (window.__shortcuts ?? 0) + 1;
  });
  // A modal's focus trap, as an accessible dialog library writes it.
  document.addEventListener("focusin", (event) => {
    const modal = document.getElementById("modal");
    if (modal && !modal.contains(event.target)) modal.focus();
  });
</script>
<h1>Hostile</h1>
<div id="modal" tabindex="-1" role="dialog">A modal</div>
${SNIPPET}`;
const STRICT_CSP =
  "default-src 'none'; script-src 'unsafe-inline' {{API}}; style-src 'unsafe-inline'; connect-src {{API}}; img-src {{API}}";
const STRICTEST_CSP =
  "default-src 'none'; script-src {{API}}; style-src 'none'; connect-src {{API}}; img-src {{API}}";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer(
    {
      "/plain": { html: PLAIN },
      "/phone": {
        html: PLAIN.replace(
          "<title>",
          '<meta name="viewport" content="width=device-width, initial-scale=1"><title>',
        ),
      },
      "/hostile": { html: HOSTILE, csp: STRICT_CSP },
      "/strictest": { html: PLAIN, csp: STRICTEST_CSP },
      "/queued": {
        html: `<!doctype html><title>Queued</title><script>window.Dinghy = { q: [["open"]] };</script>${SNIPPET}`,
      },
      "/no-launcher": { html: PLAIN.replace("async>", 'data-launcher="hidden" async>') },
    },
    { emailAvailable: true },
  );
});

test.afterAll(async () => {
  await server.stop();
});

const launcher = (page: Page) => page.getByRole("button", { name: "Open chat" });
const input = (page: Page) => page.getByRole("textbox", { name: "Your message" });

async function sendMessage(page: Page, text: string) {
  await launcher(page).click();
  await input(page).fill(text);
  await input(page).press("Enter");
  await expect(page.locator(".msg.mine", { hasText: text })).toBeVisible();
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
}

async function sendMessageWhenOpen(page: Page, text: string) {
  await launcher(page).click();
  await input(page).fill(text);
  await input(page).press("Enter");
  await expect(page.locator(".msg.mine", { hasText: text })).toBeVisible();
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
}

function setVisibility(page: Page, state: "hidden" | "visible") {
  return page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { get: () => value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

/** Makes new tabs report that they are hidden. Headless browsers report every tab as visible. */
async function hideNewTabs(context: BrowserContext) {
  await context.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { get: () => "hidden", configurable: true });
  });
}

test("a live resync replays history quietly and announces the next reply once", async ({
  page,
}) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "An open chat");
  await server.reply("Original answer");
  await expect(page.getByText("Original answer", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const { Dinghy } = window as Window & { Dinghy: DinghyApi };
    Dinghy.on("message:received", ({ body }) => {
      document.title += `|${body}`;
    });
  });
  await server.changeGeneration();
  await server.reply("Restored history");
  await expect(page.getByText("Restored history", { exact: true })).toBeVisible();
  await server.reply("New answer");
  await expect(page.getByText("New answer", { exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Host|New answer");
});

test("a closed chat forgets the old read position after a restore", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "How late are you open?");
  const positions: bigint[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/read") && response.request().method() === "POST") {
      positions.push(BigInt(response.request().postDataJSON().seq));
    }
  });
  const earlier = await server.reply("Until six");
  const later = await server.reply("Until seven on Fridays");
  await expect(page.getByText("Until seven on Fridays")).toBeVisible();
  await expect.poll(() => positions).toContain(later);
  await page.keyboard.press("Escape");
  await expect(launcher(page)).toBeVisible();
  await server.restoreBeforeReply(later);
  await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
  const read = page.waitForRequest("**/read");
  await launcher(page).click();
  expect((await read).postDataJSON().seq).toBe(earlier.toString());
});

test("a visitor chats on a hostile page, and a refresh keeps the history @smoke", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // Firefox asks for the host page's own favicon, which that page's CSP blocks.
    if (message.type() === "error" && !message.text().includes("favicon")) {
      errors.push(message.text());
    }
  });
  await page.goto(`${server.hostOrigin}/hostile`);

  await sendMessage(page, "The import stops at 40%.");

  // The reload below must not cancel this request, or WebKit logs an access control error.
  const read = page.waitForResponse("**/read");
  await server.reply("Thanks, we are looking.");
  await expect(
    page.locator(".msg:not(.mine)", { hasText: "Thanks, we are looking." }),
  ).toBeVisible();

  await read;
  await page.reload();
  // The chat was open, so it opens again after the reload.
  await expect(input(page)).toBeVisible();
  await expect(page.locator(".msg")).toHaveText([
    "The import stops at 40%.",
    "Thanks, we are looking.",
  ]);
  expect(errors).toEqual([]);
});

test("the host page's CSS does not change the widget", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/hostile`);
  await expect(launcher(page)).toBeVisible();
  await launcher(page).click();
  // The host cannot change the layout height, even during the panel’s opening transform.
  await expect(input(page)).toHaveCSS("height", "31px");
  const style = await input(page).evaluate((element) => {
    const computed = getComputedStyle(element);
    return { fontSize: computed.fontSize, color: computed.color };
  });
  expect(style.fontSize).toBe("14.5px");
  expect(style.color).not.toBe("rgb(0, 255, 0)");
});

test("a focus trap on the host page does not steal focus from the widget", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/hostile`);
  await launcher(page).click();
  await input(page).click();
  await page.keyboard.type("typed through");
  await expect(input(page)).toHaveValue("typed through");
});

test("the widget works under the strictest CSP it documents", async ({ page }) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  await page.goto(`${server.hostOrigin}/strictest`);
  await sendMessage(page, "Strict hello");
  expect(violations).toEqual([]);
});

test("a page load with no conversation asks for the look and beats, and writes no row", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const before = await server.visitorCount();
  await page.goto(`${server.hostOrigin}/plain`);
  await expect(launcher(page)).toBeVisible();
  // The saved look, then the live view's beat. Neither carries a token or a cookie.
  await expect
    .poll(() => requests.filter((url) => url.includes("/v1/")).map((url) => new URL(url).pathname))
    .toEqual([
      expect.stringMatching(/^\/v1\/widget\/wk_\w+\/appearance$/),
      expect.stringMatching(/^\/v1\/widget\/wk_\w+\/beat$/),
    ]);
  expect(requests.filter((url) => url.includes("/widget/widget.js"))).toEqual([]);
  expect(await server.visitorCount()).toBe(before);
  await context.close();
});

test("a visitor with only a closed conversation holds no stream", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Closed soon");
  await server.closeConversations();
  // A closed chat stays closed after the reload, and only an open one holds a stream.
  await page.keyboard.press("Escape");

  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.reload();
  await expect.poll(() => requests.some((url) => url.endsWith("/me"))).toBe(true);
  await page.waitForTimeout(300);
  expect(requests.filter((url) => url.includes("/stream"))).toEqual([]);
  await context.close();
});

test("a chat left open on a closed conversation stays closed after a reload", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Closed while open");
  await server.closeConversations();

  // The panel stays shut while /me is held, so it never flashes open and shut.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/me", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response }).catch(() => {});
  });
  const answered = page.waitForResponse("**/me");
  await page.reload();
  await expect(launcher(page)).toBeVisible();
  await expect(page.locator(".panel")).toHaveCount(0);
  release();
  await answered;
  await page.waitForTimeout(300);
  await expect(page.locator(".panel")).toHaveCount(0);
  await expect(launcher(page)).toBeVisible();

  // The tab's flag is gone, so the next reload does not try again.
  await page.unroute("**/me");
  await page.reload();
  await page.waitForTimeout(300);
  await expect(page.locator(".panel")).toHaveCount(0);
  await context.close();
});

test("a refused stream waits for Retry-After before it tries again", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const tries: number[] = [];
  await page.route("**/stream*", async (route) => {
    tries.push(Date.now());
    if (tries.length > 1) return route.continue().catch(() => {});
    // As the server answers when it holds too many streams. The backoff would try again in 1 second.
    return route.fulfill({
      status: 429,
      headers: {
        "access-control-allow-origin": server.hostOrigin,
        "access-control-expose-headers": "retry-after",
        "retry-after": "3",
      },
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "too_many_requests", message: "Busy." } }),
    });
  });
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Busy server");
  await expect.poll(() => tries.length).toBe(1);
  await page.evaluate(() => void dispatchEvent(new Event("online")));
  await expect.poll(() => tries.length, { timeout: 6000 }).toBe(2);
  expect((tries[1] ?? 0) - (tries[0] ?? 0)).toBeGreaterThanOrEqual(2900);
  await context.close();
});

test("after the first message, the email question is a card in the conversation", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await launcher(page).click();
  await expect(input(page)).toBeFocused();
  await expect(page.getByLabel("Your email")).toHaveCount(0);
  await input(page).fill("Hello");
  await input(page).press("Enter");

  // The card follows the visitor's first message in the log, and the message box stays alone.
  const card = page.getByRole("form", { name: "Get replies by email" });
  await expect(page.getByRole("log").locator(".mine + .email-slot > .card")).toHaveCount(1);
  await expect(card).toContainText("We'll email you when we reply, if you have left the page.");
  await expect(page.locator(".compose input[type=email]")).toHaveCount(0);
  await expect(input(page)).toBeFocused();

  // Enter in the email field saves it and sends no message.
  await card.getByLabel("Your email").fill("pat@example.com");
  await card.getByLabel("Your email").press("Enter");
  const saved = page.getByRole("log").getByRole("status");
  await expect(saved).toHaveText("We'll email replies to pat@example.com");
  await expect(saved.locator("b")).toHaveText("pat@example.com");
  await expect(card).toHaveCount(0);
  await expect(page.locator(".msg.mine")).toHaveCount(1);
  expect(await server.visitorEmails()).toContain("pat@example.com");
  await context.close();
});

test("a hidden tab catches up when it becomes visible", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Before hiding");

  // A hidden tab drops its stream, so wait for that before sending.
  const dropped = page.waitForEvent("requestfailed", (r) => r.url().includes("/stream"));
  await setVisibility(page, "hidden");
  await dropped;
  await server.reply("Sent while hidden");
  await page.waitForTimeout(200);
  await expect(page.locator(".msg", { hasText: "Sent while hidden" })).toHaveCount(0);

  await setVisibility(page, "visible");
  await expect(page.locator(".msg", { hasText: "Sent while hidden" })).toBeVisible();
  await context.close();
});

test("a visitor whose network comes back sees the reply at once", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Before the outage");
  let network: "fails" | "hangs" | "works" = "fails";
  let tries = 0;
  await page.route("**/stream?*", async (route) => {
    tries++;
    if (network === "fails") await route.abort();
    if (network === "works") await route.continue();
  });
  const comeBack = () => page.evaluate(() => void dispatchEvent(new Event("online")));
  /** Moves the clock until this many tries have started. Each failed one doubles the next wait. */
  const reach = (count: number) =>
    expect(async () => {
      await page.clock.fastForward(30_000);
      expect(tries).toBeGreaterThanOrEqual(count);
    }).toPass();
  const replies = page.locator(".msg:not(.mine)");
  await page.clock.install();
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await reach(7);
  await server.reply("Sent during the outage");
  await expect(page.getByText("Reconnecting")).toBeVisible();
  await expect(replies).toHaveCount(0);

  // The next try is at least 15 s away.
  network = "works";
  await comeBack();
  await expect(replies).toHaveText(["Sent during the outage"]);

  // It also ends a stream that was live, as that one can be dead with no sign of it. The next try
  // gets no answer, and never closes.
  network = "hangs";
  const before = tries;
  await comeBack();
  await expect.poll(() => tries).toBe(before + 1);
  await server.reply("Sent on the bad network");
  await expect(replies).toHaveCount(1);
  network = "works";
  await comeBack();
  await expect(replies).toHaveText(["Sent during the outage", "Sent on the bad network"]);
  await expect(page.getByText("Reconnecting")).toHaveCount(0);
});

test("seven open tabs on HTTP/1.1 can still send", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await first.goto(`${server.hostOrigin}/plain`);
  await sendMessage(first, "First tab");

  // Six more tabs that report hidden, as background tabs do. None may hold a stream.
  await hideNewTabs(context);
  const streams: string[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < 6; i++) {
    const page = await context.newPage();
    page.on("request", (request) => {
      if (request.url().includes("/stream")) streams.push(request.url());
    });
    await page.goto(`${server.hostOrigin}/plain`);
    pages.push(page);
  }
  await pages.at(-1)?.waitForTimeout(300);
  expect(streams).toEqual([]);

  // The first tab still holds its stream, and it can still send.
  await input(first).fill("Still works");
  await input(first).press("Enter");
  await expect(first.locator(".msg.mine", { hasText: "Still works" })).toBeVisible();
  await expect(first.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await context.close();
});

test.describe("the host page API", () => {
  type Win = Window & {
    Dinghy: {
      open(): void;
      close(): void;
      identify(token: unknown): void;
      reset(): void;
      on(event: "unread", callback: (count: number) => void): () => void;
      state: { conversation: boolean };
    };
    counts: number[];
    renewals: number;
  };

  const identify = (page: Page, token: string) =>
    page.evaluate((value) => (window as unknown as Win).Dinghy.identify(value), token);

  const countUnread = (page: Page) =>
    page.evaluate(() => {
      const win = window as unknown as Win;
      win.counts = [];
      win.Dinghy.on("unread", (count) => win.counts.push(count));
    });
  const lastUnread = (page: Page) => page.evaluate(() => (window as unknown as Win).counts.at(-1));
  const conversationOpen = (page: Page) =>
    page.evaluate(() => (window as unknown as Win).Dinghy.state.conversation);
  // The chat's wait between two /me checks while it holds no stream.
  const RECHECK_MS = 60_000;
  /** The page's requests to a widget route such as "/me" or "/stream", from now on. */
  const requestsTo = (page: Page, route: string) => {
    const urls: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith(route)) urls.push(request.url());
    });
    return urls;
  };

  test("open and close work, including a call queued before the loader", async ({ page }) => {
    await page.goto(`${server.hostOrigin}/queued`);
    await expect(input(page)).toBeVisible();
    await page.evaluate(() => (window as unknown as Win).Dinghy.close());
    await expect(input(page)).toHaveCount(0);
    await page.evaluate(() => (window as unknown as Win).Dinghy.open());
    await expect(input(page)).toBeVisible();
  });

  test("the launcher can be hidden, and open still works", async ({ page }) => {
    await page.goto(`${server.hostOrigin}/no-launcher`);
    await expect(launcher(page)).toBeHidden();
    await page.evaluate(() => (window as unknown as Win).Dinghy.open());
    await expect(input(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeHidden();
  });

  test("a signed-in user chats as that user, with no email field", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await identify(page, await server.hostToken("user-a"));
    await sendMessage(page, "Signed in");
    await expect(page.getByLabel("Your email")).toHaveCount(0);
    // Its token stays out of storage, and the next page load must call identify() again.
    const stored = await page.evaluate(() => Object.keys(localStorage));
    expect(stored.filter((name) => name.startsWith("dinghy:token:"))).toEqual([]);
    await context.close();
  });

  test("a send across token expiry renews the token", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const expired = await server.hostToken("renewing", 2);
    const fresh = await server.hostToken("renewing");
    await page.goto(`${server.hostOrigin}/plain`);
    await page.evaluate(
      ([first, second]) => {
        const win = window as unknown as Win;
        win.renewals = 0;
        win.Dinghy.identify(async () => {
          win.renewals += 1;
          return win.renewals === 1 ? first : second;
        });
      },
      [expired, fresh],
    );
    await sendMessage(page, "Before expiry");
    await page.waitForTimeout(2500);
    await input(page).fill("After expiry");
    await input(page).press("Enter");
    await expect(page.locator(".msg.mine", { hasText: "After expiry" })).toBeVisible();
    await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as Win).renewals)).toBeGreaterThan(1);
    await context.close();
  });

  test("a late response for user A does not render after a switch to user B", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await identify(page, await server.hostToken("switch-a"));
    await sendMessage(page, "Private to A");
    const tokenB = await server.hostToken("switch-b");

    // A's history is on its way when the page signs out and signs in B.
    await page.reload();
    let heldA = false;
    await page.route("**/stream*", async (route) => {
      const isA = !heldA;
      heldA = true;
      if (isA) await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue().catch(() => {});
    });
    await identify(page, await server.hostToken("switch-a"));
    await page.evaluate(() => (window as unknown as Win).Dinghy.open());
    await page.evaluate(() => (window as unknown as Win).Dinghy.reset());
    await identify(page, tokenB);
    await page.waitForTimeout(1200);
    await expect(page.locator(".msg", { hasText: "Private to A" })).toHaveCount(0);
    await context.close();
  });

  test("a rejected token does not cause a request loop", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await page.evaluate(() => {
      const win = window as unknown as Win;
      win.renewals = 0;
      // A different bad token each time, as after a rotated secret.
      win.Dinghy.identify(async () => {
        win.renewals += 1;
        return `bad.token.${win.renewals}`;
      });
    });
    await page.waitForTimeout(2500);
    const calls = await page.evaluate(() => (window as unknown as Win).renewals);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
    await context.close();
  });

  test("a renewal that fails once is retried", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const good = await server.hostToken("retried");
    await page.goto(`${server.hostOrigin}/plain`);
    await page.evaluate((token) => {
      const win = window as unknown as Win;
      win.renewals = 0;
      win.Dinghy.identify(async () => {
        win.renewals += 1;
        if (win.renewals === 1) throw new Error("The host backend failed once");
        return token;
      });
    }, good);
    await sendMessageWhenOpen(page, "After a failed renewal");
    await context.close();
  });

  test("a send does not mark a reply as read before it arrives", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Question");
    const reads: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/read")) reads.push(request.postData() ?? "");
    });

    // The tab is hidden when the reply commits, and its stream comes back slowly.
    const dropped = page.waitForEvent("requestfailed", (r) => r.url().includes("/stream"));
    await setVisibility(page, "hidden");
    await dropped;
    const replySeq = await server.reply("Unseen reply");
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/stream*", async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await setVisibility(page, "visible");

    // The send's response has a higher position than the reply that has not arrived yet.
    await input(page).fill("Sent before the reply arrived");
    await input(page).press("Enter");
    await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
    await page.waitForTimeout(200);
    const positions = () => reads.map((body) => BigInt((JSON.parse(body) as { seq: string }).seq));
    expect(positions().every((seq) => seq < replySeq)).toBe(true);

    release();
    await expect(page.locator(".msg", { hasText: "Unseen reply" })).toBeVisible();
    await expect.poll(() => positions().some((seq) => seq >= replySeq)).toBe(true);
    await context.close();
  });

  test("a reply followed by a close while the tab is hidden still shows a badge", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Closing soon");
    await page.keyboard.press("Escape");
    const dropped = page.waitForEvent("requestfailed", (r) => r.url().includes("/stream"));
    await setVisibility(page, "hidden");
    await dropped;
    await server.reply("Reply before closing");
    await server.closeConversations();
    await setVisibility(page, "visible");
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
    const read = page.waitForResponse("**/read");
    await launcher(page).click();
    await expect(page.locator(".msg", { hasText: "Reply before closing" })).toBeVisible();
    await read;
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toHaveCount(0);
    await context.close();
  });

  test("a late response cannot bring back a badge for a reply already read", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Closed with a reply");
    await page.keyboard.press("Escape");
    await server.reply("Read before the slow response");
    await server.closeConversations();

    // The next /me is slow, and it reports the reply as unread.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/me", async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response }).catch(() => {});
    });
    await page.reload();
    const read = page.waitForResponse("**/read");
    await launcher(page).click();
    await expect(page.locator(".msg", { hasText: "Read before the slow response" })).toBeVisible();
    await read;
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeVisible();
    release();
    await page.waitForTimeout(200);
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toHaveCount(0);
    await context.close();
  });

  test("a read in another tab clears this tab's count when it becomes visible", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const first = await context.newPage();
    await first.goto(`${server.hostOrigin}/plain`);
    await sendMessage(first, "Two tabs");
    await first.keyboard.press("Escape");
    await server.reply("A reply");
    await expect(first.getByRole("button", { name: "Open chat (1)" })).toBeVisible();

    const second = await context.newPage();
    await second.goto(`${server.hostOrigin}/plain`);
    await second.bringToFront();
    const read = second.waitForResponse("**/read");
    await launcher(second).click();
    await expect(second.locator(".msg", { hasText: "A reply" })).toBeVisible();
    await read;

    await setVisibility(first, "hidden");
    await setVisibility(first, "visible");
    await expect(first.getByRole("button", { name: "Open chat (1)" })).toHaveCount(0);
    await context.close();
  });

  test("a late 401 from an old session does not erase the new session's token", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    let releaseOld = () => {};
    const held = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    await page.route("**/me", async (route) => {
      if (route.request().headers().authorization === "Bearer dbt_invalid") await held;
      await route.continue().catch(() => {});
    });
    await page.evaluate(() =>
      localStorage.setItem(
        `dinghy:token:${document.querySelector("script[data-key]")?.getAttribute("data-key")}`,
        "dbt_invalid",
      ),
    );
    const meRequest = page.waitForRequest("**/me");
    await page.reload();
    await meRequest;
    await page.evaluate(() => (window as unknown as Win).Dinghy.reset());
    await sendMessage(page, "New session");
    const tokens = () =>
      page.evaluate(() =>
        Object.entries(localStorage).filter(([name]) => name.startsWith("dinghy:token:")),
      );
    expect(await tokens()).toHaveLength(1);
    releaseOld();
    await page.waitForTimeout(200);
    expect(await tokens()).toHaveLength(1);
    await context.close();
  });

  test("reset ends the session in another tab too", async ({ browser }) => {
    const context = await browser.newContext();
    const first = await context.newPage();
    await first.goto(`${server.hostOrigin}/plain`);
    await sendMessage(first, "Private text");
    const second = await context.newPage();
    await second.goto(`${server.hostOrigin}/plain`);
    // Some browsers report a background tab as hidden, and a hidden tab holds no stream.
    await second.bringToFront();
    await launcher(second).click();
    await expect(second.locator(".msg", { hasText: "Private text" })).toBeVisible();

    await first.evaluate(() => (window as unknown as Win).Dinghy.reset());
    await expect(first.locator(".msg", { hasText: "Private text" })).toHaveCount(0);
    await expect(second.locator(".msg", { hasText: "Private text" })).toHaveCount(0);
    const stored = await first.evaluate(() => Object.keys(localStorage));
    expect(stored.filter((name) => name.startsWith("dinghy:token:"))).toEqual([]);
    await context.close();
  });

  test("a visitor who starts after reset is a new visitor", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Old visitor");
    await page.evaluate(() => (window as unknown as Win).Dinghy.reset());
    const before = await server.visitorCount();
    await input(page).fill("New visitor");
    await input(page).press("Enter");
    await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
    await expect(page.locator(".msg")).toHaveText(["New visitor"]);
    expect(await server.visitorCount()).toBe(before + 1);
    await context.close();
  });

  test('on("unread") fires while the chat is closed, and reading clears it', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Unread test");
    await page.keyboard.press("Escape");
    await countUnread(page);

    await server.reply("One reply");
    await expect.poll(() => lastUnread(page)).toBe(1);
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();

    const read = page.waitForResponse("**/read");
    await launcher(page).click();
    await expect.poll(() => lastUnread(page)).toBe(0);
    await read;

    // The read position is stored, so the count stays at 0 after a reload.
    await page.reload();
    await page.waitForTimeout(300);
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toHaveCount(0);
    await context.close();
  });

  test("a page view with the chat closed streams only unread messages, and opening it shows all", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Old history line");
    const read = page.waitForResponse("**/read");
    await server.reply("A reply already read");
    await expect(page.locator(".msg:not(.mine)", { hasText: "already read" })).toBeVisible();
    await read;
    await page.keyboard.press("Escape");
    await server.reply("A reply not read yet");
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();

    const streams = requestsTo(page, "/stream");
    await page.reload();
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
    await expect.poll(() => streams.length).toBe(1);
    // It starts at the read position, so the history it skips never leaves the server.
    const cursor = new URL(streams[0] ?? "").searchParams.get("after");
    expect(cursor).toMatch(/^\d+\.[1-9]\d*$/);

    const olderPages = requestsTo(page, "/messages/older");
    await page.getByRole("button", { name: "Open chat (1)" }).click();
    await expect(page.locator(".msg")).toHaveText([
      "Old history line",
      "A reply already read",
      "A reply not read yet",
    ]);
    // The open chat keeps that stream, and reads the messages up to the read position once.
    expect(streams).toHaveLength(1);
    expect(olderPages.map((url) => new URL(url).searchParams.get("before"))).toEqual([
      `${BigInt(cursor?.split(".")[1] ?? 0) + 1n}`,
    ]);
    await context.close();
  });

  test("a visitor with only a closed conversation sees its unread count with no stream", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Reply then close");
    await page.keyboard.press("Escape");
    await server.reply("Reply before closing");
    await server.closeConversations();
    const streams = requestsTo(page, "/stream");
    await page.reload();
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
    expect(streams).toEqual([]);
    await context.close();
  });

  test("a reply in a conversation the operator reopened and closed again counts within a minute", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Closed before the page loads");
    await page.keyboard.press("Escape");
    await server.closeConversations();
    await page.clock.install();
    const asked = requestsTo(page, "/me");
    const streams = requestsTo(page, "/stream");
    const answered = page.waitForResponse("**/me");
    await page.reload();
    await answered;
    await countUnread(page);
    const rechecked = page.waitForResponse("**/me");
    await page.clock.runFor(RECHECK_MS);
    await rechecked;
    expect(asked).toHaveLength(2);
    expect(await lastUnread(page)).toBe(0);

    await server.setLatestStatus("open");
    await server.reply("Fixed, closing this");
    await server.setLatestStatus("closed");
    await page.clock.runFor(RECHECK_MS);
    await expect.poll(() => lastUnread(page)).toBe(1);
    await expect(page.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
    expect(streams).toEqual([]);
    await context.close();
  });

  test("a reply after an operator closes and reopens the conversation counts within a minute, and the returning stream never drops it", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(`${server.hostOrigin}/plain`);
    await sendMessage(page, "Closed while the page is open");
    await page.keyboard.press("Escape");
    await countUnread(page);
    await expect.poll(() => conversationOpen(page)).toBe(true);

    await server.setLatestStatus("closed");
    await expect.poll(() => conversationOpen(page)).toBe(false);
    await server.setLatestStatus("open");
    await server.reply("Reopened while you were here");
    await server.setLatestStatus("closed");
    await page.clock.runFor(RECHECK_MS);
    await expect.poll(() => lastUnread(page)).toBe(1);

    await server.setLatestStatus("open");
    await page.clock.runFor(RECHECK_MS);
    await expect.poll(() => conversationOpen(page)).toBe(true);
    await server.reply("And one more");
    await expect.poll(() => lastUnread(page)).toBe(2);
    const counts = await page.evaluate(() => (window as unknown as Win).counts);
    expect(counts.slice(counts.indexOf(1))).toEqual([1, 2]);
    await context.close();
  });

  test("a visitor who never chatted, or whose tab holds a stream, asks /me only once", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(`${server.hostOrigin}/plain`);
    const asked = requestsTo(page, "/me");
    await identify(page, await server.hostToken("never-chatted"));
    await expect.poll(() => asked.length).toBe(1);
    await page.clock.runFor(3 * RECHECK_MS);
    await page.waitForTimeout(300);
    expect(asked).toHaveLength(1);

    await sendMessage(page, "Now chatting");
    await page.keyboard.press("Escape");
    await expect.poll(() => conversationOpen(page)).toBe(true);
    const before = asked.length;
    await page.clock.runFor(3 * RECHECK_MS);
    await page.waitForTimeout(300);
    expect(asked).toHaveLength(before);
    await context.close();
  });
});

test("Escape closes the chat and returns focus to the launcher", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await launcher(page).click();
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(launcher(page)).toBeFocused();
});

test("on a touch screen, opening the chat focuses the panel, so no keyboard covers it", async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await launcher(page).tap();
  await expect(page.getByRole("region", { name: "Chat with us" })).toBeFocused();
  await expect(input(page)).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(launcher(page)).toBeFocused();
  await context.close();
});

test("on a phone, the open chat fills the screen, and on a computer it floats", async ({
  browser,
}) => {
  for (const [width, height, full] of [
    [390, 844, true],
    [1280, 800, false],
  ] as const) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(`${server.hostOrigin}/plain`);
    await launcher(page).click();
    const panel = page.getByRole("region", { name: "Chat with us" });
    await expect(panel).toBeVisible();
    await expect
      .poll(async () => {
        const box = await panel.boundingBox();
        return box !== null && box.x === 0 && box.y === 0 && box.width === width;
      })
      .toBe(full);
    await context.close();
  }
});

test("typing in the chat does not fire the host page's shortcuts", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/hostile`);
  await launcher(page).click();
  await input(page).click();
  await page.keyboard.type("/search");
  await expect(input(page)).toHaveValue("/search");
  expect(await page.evaluate(() => (window as { __shortcuts?: number }).__shortcuts)).toBeFalsy();
});

test("two quick first sends share one visitor", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  // Hold the first response, so the second send happens before it returns.
  await page.route("**/visitors", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  const before = await server.visitorCount();
  await page.goto(`${server.hostOrigin}/plain`);
  await launcher(page).click();
  await input(page).fill("One");
  await input(page).press("Enter");
  await input(page).fill("Two");
  await input(page).press("Enter");
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  expect(await server.visitorCount()).toBe(before + 1);
  await page.reload();
  await expect(input(page)).toBeVisible();
  await expect(page.locator(".msg")).toHaveCount(2);
  await context.close();
});

test("a send whose response is lost is not marked as failed", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "First");
  // The server stores the message, and the browser never gets the response.
  await page.route("**/messages", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await input(page).fill("Response lost");
  await input(page).press("Enter");
  await expect(page.locator(".msg", { hasText: "Response lost" })).toHaveCount(1);
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
  await context.close();
});

test("a message sent while history loads stays in commit order", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Older");
  // Hold the stream on the next visit, so the new send returns before the history arrives.
  await page.route("**/stream*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await page.reload();
  await input(page).fill("Newer");
  await input(page).press("Enter");
  await expect(page.locator(".msg")).toHaveText(["Older", "Newer"]);
  await context.close();
});

test("a failed bundle load does not disable the launcher", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let failed = false;
  await page.route(/\/widget\/widget\.js/, async (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.abort();
  });
  await page.goto(`${server.hostOrigin}/plain`);
  await launcher(page).click();
  await expect.poll(() => failed).toBe(true);
  await page.waitForTimeout(100);
  await launcher(page).click();
  await expect(input(page)).toBeVisible();
  await context.close();
});

test("a loader from before a release still opens the chat, with the page's state", async ({
  page,
}) => {
  type Win = Window & {
    __dinghy: { version?: number };
    Dinghy: {
      open(options: { message: string }): void;
      on(event: "open", callback: () => void): void;
    };
    opened: number;
  };
  const loaders: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/widget/loader.js")) loaders.push(request.url());
  });
  await page.goto(`${server.hostOrigin}/plain`);
  await expect(launcher(page)).toBeVisible();
  // What a tab holds when it loaded the loader before a release: a context with another version.
  await page.evaluate(() => {
    const win = window as unknown as Win;
    win.__dinghy.version = 0;
    win.opened = 0;
    win.Dinghy.on("open", () => {
      win.opened += 1;
    });
    win.Dinghy.open({ message: "From the old loader" });
  });
  await expect(input(page)).toHaveValue("From the old loader");
  await expect(page.locator("dinghy-chat")).toHaveCount(1);
  expect(loaders).toHaveLength(2);
  expect(loaders[1]).toMatch(/loader\.js\?v=\d+$/);
  expect(await page.evaluate(() => (window as unknown as Win).opened)).toBe(1);
});

for (const [name, init] of [
  ["with isComposing", { isComposing: true }],
  ["with keyCode 229, as Safari reports it", { keyCode: 229 }],
] as const) {
  test(`Enter during IME composition does not send, ${name}`, async ({ page }) => {
    await page.goto(`${server.hostOrigin}/plain`);
    await launcher(page).click();
    await input(page).fill("unfinished");
    await input(page).evaluate((element, options) => {
      element.dispatchEvent(
        new KeyboardEvent("keydown", {
          ...options,
          key: "Enter",
          bubbles: true,
          composed: true,
        }),
      );
    }, init);
    await expect(input(page)).toHaveValue("unfinished");
  });
}

test("a reopened chat shows its newest message", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Step ${i + 1}`).join("\n"));
  await server.reply("The last word");
  await expect(page.getByText("The last word", { exact: true })).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.reload();
  await launcher(page).click();
  await expect(page.getByText("The last word", { exact: true })).toBeInViewport();
});

const LONG_CHAT = Array.from({ length: 119 }, (_, index) => `Note ${index + 2}`);
const older = (page: Page) => page.getByRole("button", { name: "Load older messages" });

/** A chat of 120 messages that the visitor has read, closed again. A page holds 50. */
async function startLongChat(page: Page) {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Note 1");
  await server.visitorBurst(LONG_CHAT);
  const read = page.waitForResponse("**/read");
  await page.reload();
  await expect(page.getByText("Note 120", { exact: true })).toBeInViewport();
  await read;
  await page.getByRole("button", { name: "Close chat" }).click();
  await expect(launcher(page)).toBeVisible();
}

test("a second message goes without a preflight before it", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium tells a test about its preflights.");
  const cdp = await page.context().newCDPSession(page);
  const preflights: string[] = [];
  cdp.on("Network.requestWillBeSent", ({ request }) => {
    if (request.method === "OPTIONS") preflights.push(new URL(request.url).pathname);
  });
  await cdp.send("Network.enable");
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "First");
  const sent = () => preflights.filter((path) => path.endsWith("/messages")).length;
  expect(sent()).toBe(1);
  await input(page).fill("Second");
  await input(page).press("Enter");
  await expect(page.locator(".msg.mine", { hasText: "Second" })).toBeVisible();
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  expect(sent()).toBe(1);
});

const scrollToTop = (page: Page) =>
  page.getByRole("log").evaluate((element) => {
    element.scrollTop = 0;
  });

test("a long chat opens with its newest messages, and a scroll up loads the rest in place", async ({
  page,
}) => {
  await startLongChat(page);
  await page.reload();
  await launcher(page).click();
  const log = page.getByRole("log");
  const messages = page.locator(".msg");
  await expect(page.getByText("Note 120", { exact: true })).toBeInViewport();
  await expect(messages).toHaveCount(50);
  // The email question goes after the first message, which is not here yet.
  await expect(page.locator(".entry .email-slot")).toHaveCount(0);
  await expect(log).toHaveAttribute("aria-live", "polite");

  // Each change of the live setting, with the number of lines at that moment.
  await log.evaluate((element) => {
    const seen: string[] = [];
    Object.assign(window, { __live: seen });
    new MutationObserver(() => {
      const count = element.querySelectorAll(".msg").length;
      seen.push(`${element.getAttribute("aria-live")} ${count}`);
    }).observe(element, { attributes: true, attributeFilter: ["aria-live"] });
  });
  const first = page.getByText("Note 71", { exact: true });
  // From the log's own top, because the whole panel can still be moving as it opens.
  const top = () =>
    first.evaluate((element) => {
      const logTop = element.closest(".log")?.getBoundingClientRect().top ?? Number.NaN;
      return element.getBoundingClientRect().top - logTop;
    });
  await scrollToTop(page);
  const before = await top();
  await expect(messages).toHaveCount(100);
  expect(Math.abs((await top()) - before)).toBeLessThan(2);
  await expect(log).toHaveAttribute("aria-live", "polite");
  // It was off from before the older lines came in until after they were painted.
  expect(await page.evaluate(() => (window as Window & { __live?: string[] }).__live)).toEqual([
    "off 50",
    "polite 100",
  ]);

  await scrollToTop(page);
  await expect(messages).toHaveCount(120);
  await expect(messages).toHaveText(["Note 1", ...LONG_CHAT]);
  await expect(older(page)).toHaveCount(0);
  await expect(page.locator(".entry .email-slot")).toHaveCount(1);
});

test("a long chat that is open during a page load starts with its newest messages", async ({
  page,
}) => {
  await startLongChat(page);
  await launcher(page).click();
  await expect(input(page)).toBeVisible();
  const pages: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/messages/older")) pages.push(request.url());
  });
  await page.reload();
  await expect(page.getByText("Note 120", { exact: true })).toBeInViewport();
  await expect(page.locator(".msg")).toHaveCount(50);
  expect(pages).toEqual([]);
});

test("older messages that fail to load wait for the button, which keeps the keyboard's place", async ({
  page,
}) => {
  await startLongChat(page);
  await page.reload();
  await launcher(page).click();
  await expect(page.locator(".msg")).toHaveCount(50);
  await page.route("**/messages/older*", (route) => route.abort());
  const failed = page.waitForEvent("requestfailed");
  await scrollToTop(page);
  await failed;
  await expect(page.locator(".msg")).toHaveCount(50);
  await page.unroute("**/messages/older*");
  await older(page).press("Enter");
  await expect(page.locator(".msg")).toHaveCount(100);
  await expect(page.getByRole("log")).toBeFocused();
});

test("a chat whose first page stops halfway reads it again, whole", async ({ page }) => {
  await startLongChat(page);
  const half = {
    id: "00000000-0000-4000-8000-00000000abcd",
    seq: "1",
    body: "Half a page",
    fromVisitor: true,
    buttons: [],
    outboundId: null,
    clientId: null,
  };
  await page.route(
    "**/stream?*",
    (route) =>
      route.fulfill({
        headers: { "access-control-allow-origin": "*", "content-type": "text/event-stream" },
        body: `event: message\nid: 1.0\ndata: ${JSON.stringify(half)}\n\n`,
      }),
    { times: 1 },
  );
  await page.reload();
  await launcher(page).click();
  await expect(page.locator(".msg")).toHaveCount(50);
  await expect(page.locator(".msg").last()).toHaveText("Note 120");
  await expect(page.getByText("Half a page")).toHaveCount(0);
});

test("a server from before older pages gives the chat its whole history", async ({ page }) => {
  await startLongChat(page);
  await page.route("**/messages/older*", (route) =>
    route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } }),
  );
  // Such a server ignores a query it does not know.
  await page.route("**/stream?*", (route) =>
    route.continue({ url: route.request().url().replace("newest=true", "newest=false") }),
  );
  await page.reload();
  // The stream starts at the read position while the chat is closed, so opening it asks for a page.
  await expect
    .poll(() => page.evaluate(() => document.querySelector("dinghy-chat") !== null))
    .toBe(true);
  await launcher(page).click();
  await expect(page.locator(".msg")).toHaveText(["Note 1", ...LONG_CHAT]);
  await expect(older(page)).toHaveCount(0);
});

test("reading earlier replies keeps the scroll position and unread receipt", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Step ${i + 1}`).join("\n"));
  const log = page.getByRole("log");
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  const reads: bigint[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/read")) reads.push(BigInt(request.postDataJSON().seq));
  });
  const sequence = await server.reply("The next step");
  const jump = page.getByRole("button", { name: "New reply" });
  await expect(jump).toBeVisible();
  expect(await log.evaluate((element) => element.scrollTop)).toBe(0);
  expect(reads.some((seq) => seq >= sequence)).toBe(false);
  await jump.click();
  await expect(page.getByText("The next step", { exact: true })).toBeInViewport();
  await expect.poll(() => reads.some((seq) => seq >= sequence)).toBe(true);
  await expect(jump).toHaveCount(0);
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(0);
  await input(page).fill("My next step");
  await input(page).press("Enter");
  await expect(page.getByText("My next step", { exact: true })).toBeInViewport();
});

test("a scroll up just as a reply arrives keeps its place and shows the new reply button", async ({
  page,
}) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join("\n"));
  const log = page.getByRole("log");
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBeGreaterThan(16);
  // The reply's handler runs before the chat draws it, so the scroll event comes after the reply.
  await log.evaluate((element) => {
    const { Dinghy } = window as Window & { Dinghy: DinghyApi };
    Dinghy.on("message:received", ({ body }) => {
      if (body === "Just in time") element.scrollTop = 0;
    });
  });
  await server.reply("Just in time");
  await expect(page.getByRole("button", { name: "New reply" })).toBeVisible();
  expect(await log.evaluate((element) => element.scrollTop)).toBe(0);
});

test("a small scroll just as a reply arrives still follows to the reply", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Row ${i + 1}`).join("\n"));
  const log = page.getByRole("log");
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBeGreaterThan(16);
  // Less than the 16 px that stop following, so the chat still follows.
  await log.evaluate((element) => {
    const { Dinghy } = window as Window & { Dinghy: DinghyApi };
    Dinghy.on("message:received", ({ body }) => {
      if (body === "Still following") element.scrollTop -= 8;
    });
  });
  await server.reply("Still following");
  await expect(page.getByText("Still following", { exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "New reply" })).toHaveCount(0);
});

test("a scroll that leaves the bottom in two steps, the second just as a reply arrives, stops following", async ({
  page,
}) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Item ${i + 1}`).join("\n"));
  const log = page.getByRole("log");
  // The log settles once the cards under the message stop growing.
  let bottom = -1;
  await expect
    .poll(async () => {
      const top = await log.evaluate(async (element) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return element.scrollTop;
      });
      const settled = top === bottom && top > 16;
      bottom = top;
      return settled;
    })
    .toBe(true);
  // 10 px is within the follow distance, and its scroll event arrives.
  await log.evaluate((element) => {
    element.scrollTop -= 10;
  });
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBeCloseTo(bottom - 10, 0);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await log.evaluate((element) => {
    const { Dinghy } = window as Window & { Dinghy: DinghyApi };
    Dinghy.on("message:received", ({ body }) => {
      if (body === "Two steps") element.scrollTop -= 10;
    });
  });
  await server.reply("Two steps");
  await expect(page.getByRole("button", { name: "New reply" })).toBeVisible();
  expect(await log.evaluate((element) => element.scrollTop)).toBeCloseTo(bottom - 20, 0);
});

test("a scroll back near a bottom that moved while paused follows the next reply", async ({
  page,
}) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, Array.from({ length: 60 }, (_, i) => `Note ${i + 1}`).join("\n"));
  const log = page.getByRole("log");
  await expect(page.getByRole("form", { name: "Get replies by email" })).toBeVisible();
  const frames = () =>
    log.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  // Content under the view while following, such as a typing notice, then a pause.
  await log.evaluate((element) => {
    const spacer = document.createElement("div");
    spacer.id = "spacer";
    spacer.style.height = "40px";
    element.firstElementChild?.append(spacer);
  });
  await frames();
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await frames();
  // The content goes, so the bottom moves up, and the visitor scrolls back near it.
  await log.evaluate((element) => {
    element.querySelector("#spacer")?.remove();
  });
  await frames();
  await log.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight - 10;
  });
  await frames();
  await server.reply("Right here");
  await expect(page.getByText("Right here", { exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "New reply" })).toHaveCount(0);
});

test("reconnecting retries a network failure once and leaves a refusal alone", async ({ page }) => {
  await page.goto(`${server.hostOrigin}/plain`);
  await sendMessage(page, "Start a chat");
  const ids: string[] = [];
  const firstAnswer = Promise.withResolvers<void>();
  await page.evaluate(() => {
    const { Dinghy } = window as Window & { Dinghy: DinghyApi };
    Dinghy.on("message:sent", ({ body }) => {
      document.body.dataset.lastSent = body ?? "";
    });
  });
  let refused = false;
  await page.route("**/messages", async (route) => {
    ids.push(route.request().postDataJSON().clientId);
    if (refused)
      return route.fulfill({
        status: 403,
        headers: { "access-control-allow-origin": server.hostOrigin },
        json: { error: { code: "blocked" } },
      });
    if (ids.length === 1) return route.abort();
    const response = await route.fetch();
    await firstAnswer.promise;
    return route.fulfill({ response });
  });
  await input(page).fill("Try after reconnect");
  await input(page).press("Enter");
  await expect(page.getByRole("button", { name: "Not sent" })).toBeVisible();
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
  await expect.poll(() => ids.length).toBe(2);
  expect(ids[0]).toBe(ids[1]);
  refused = true;
  await input(page).fill("Refused");
  await input(page).press("Enter");
  const notice = page.getByText("You cannot send messages in this chat.");
  try {
    await expect(notice).toBeVisible();
  } finally {
    firstAnswer.resolve();
  }
  await expect(page.locator("body")).toHaveAttribute("data-last-sent", "Try after reconnect");
  await expect(notice).toBeVisible();
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expect(page.getByRole("button", { name: "Not sent" })).toBeVisible();
  expect(ids).toHaveLength(3);
});

test("phone controls stay inside a narrow viewport and leave room for typing", async ({
  browser,
  browserName,
}) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 640 },
    isMobile: browserName !== "firefox",
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.goto(`${server.hostOrigin}/phone`);
  await launcher(page).click();
  await input(page).tap();
  for (const selector of [".box .tool:first-child", ".send", ".head .x"]) {
    const rect = await page.locator(selector).boundingBox();
    expect(rect?.height).toBeGreaterThanOrEqual(44);
    expect(rect?.width).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole("button", { name: "Add an emoji" })).toHaveCount(0);
  await input(page).fill("On a phone");
  await page.getByRole("button", { name: "Send", exact: true }).tap();
  await expect(page.getByText("On a phone", { exact: true })).toBeVisible();
  await context.close();
});
