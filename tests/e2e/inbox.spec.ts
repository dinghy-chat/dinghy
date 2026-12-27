import { type Browser, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, say, visitor } from "./chat.ts";
import { inboxFilter, showStatus } from "./filters.ts";
import { signedIn } from "./links.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

// The visitor's page, whose query and fragment the inbox must not show.
const PRICING = "/pricing?coupon=SECRET#top";

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/pricing": { html: `<!doctype html><title>Host</title><h1>Pricing</h1>${SNIPPET}` },
  });
  // createOperator names each operator after its email.
  for (const email of ["alice@example.com", "bob@example.com", "carol@example.com"]) {
    await server.createOperator(email);
  }
});

test.afterAll(async () => {
  await server.stop();
});

// Each test starts with no open conversation, so the counts below are exact.
test.beforeEach(async () => {
  await server.closeConversations();
});

const row = (page: Page, text: string) => page.locator(".row", { hasText: text });
const openCount = (page: Page) => page.locator(".nav .count:not(.live)");
const favicon = (page: Page) => page.locator('link[rel="icon"]');

/** Runs an action from the conversation's "…" menu. */
async function moreAction(page: Page, name: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Opens the … menu's Snooze submenu and picks a choice in it. */
async function snooze(page: Page, name: string) {
  await moreAction(page, "Snooze");
  await page.getByRole("menuitem", { name, exact: true }).click();
}

test("a snoozed conversation leaves the count until the visitor writes again", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, PRICING, "Snooze me");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(openCount(operator)).toHaveText("1");
  await row(operator, "Snooze me").click();

  await snooze(operator, "Until they reply");
  await expect(openCount(operator)).toHaveCount(0);
  await expect(row(operator, "Snooze me").locator(".chip")).toHaveText("Snoozed");

  // A snooze with a time says when it ends, and Unsnooze ends it.
  await moreAction(operator, "Unsnooze");
  await expect(openCount(operator)).toHaveText("1");
  await snooze(operator, "Until tomorrow");
  await expect(row(operator, "Snooze me").locator(".chip")).toHaveText(/^Snoozed until \w+ 9:00/);
  // Only the time shows, so the labels fit beside it.
  await expect(row(operator, "Snooze me").locator(".chip [aria-hidden=true]").last()).toHaveText(
    /^\w+ 9:00/,
  );

  // A close ends the snooze, so a reopen offers to snooze it again.
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await showStatus(operator, "Closed");
  await row(operator, "Snooze me").click();
  await operator.getByRole("button", { name: "Reopen" }).click();
  await operator.getByRole("button", { name: "More actions" }).click();
  await expect(operator.getByRole("menuitem", { name: "Unsnooze" })).toHaveCount(0);
  await operator.getByRole("menuitem", { name: "Snooze", exact: true }).click();
  await operator.getByRole("menuitem", { name: "Until tomorrow", exact: true }).click();

  // The visitor writes again, so it waits again.
  await say(customer, "Any news?");
  await expect(openCount(operator)).toHaveText("1");
  await showStatus(operator, "Open");
  await expect(row(operator, "Any news?").locator(".chip.warn")).toHaveText(/^Waiting /);

  for (const page of [customer, operator]) await page.context().close();
});

test("each reply shows who sent it, and your own say You", async ({ browser }) => {
  const customer = await visitor(browser, server, PRICING, "Who is answering?");
  const alice = await signedIn(browser, server, "alice@example.com");
  const bob = await signedIn(browser, server, "bob@example.com");

  await row(alice, "Who is answering?").click();
  await answer(alice, "Alice here.");
  await answer(alice, "One more from Alice.");

  await row(bob, "One more from Alice").click();
  await answer(bob, "Bob joins.");

  // The name and the time under each run of messages from one operator.
  await expect(alice.locator(".log .meta:not(.visitor)")).toHaveText([
    /^You · \d/,
    /^bob@example\.com · \d/,
  ]);
  await expect(bob.locator(".log .meta:not(.visitor)")).toHaveText([
    /^alice@example\.com · \d/,
    /^You · \d/,
  ]);

  // The visitor sees the replies, and no operator's name.
  await expect(customer.locator(".msg:not(.mine)", { hasText: "Bob joins." })).toBeVisible();
  await expect(customer.getByText("alice@example.com")).toHaveCount(0);

  // A signed-out visitor has a short code, and the thread shows the page without its query.
  await expect(alice.locator(".thread-head h2")).toHaveText(/^Visitor [0-9A-Z]{4}$/);
  // The last page is in the visitor's panel, named by its title, with its path and no query on
  // the link. Every page of the test site has the title "Host".
  const lastPage = alice.locator(".visitor-panel .journey .page-name").first();
  await expect(lastPage).toHaveText("Host");
  await expect(lastPage).toHaveAttribute("title", /\/pricing$/);
  await expect(alice.locator(".thread")).not.toContainText("SECRET");

  for (const page of [customer, alice, bob]) await page.context().close();
});

test("the Inbox item, the tab title and the favicon count the conversations that wait for a reply", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(openCount(operator)).toHaveCount(0);
  await expect(operator).toHaveTitle(/^Inbox · .+ · Dinghy$/);

  // A new message arrives live, with no reload.
  const first = await visitor(browser, server, PRICING, "First question");
  await expect(openCount(operator)).toHaveText("1");
  await expect(operator).toHaveTitle(/^\(1\) Inbox · .+ · Dinghy$/);
  await expect(row(operator, "First question").locator(".chip.warn")).toHaveText(/^Waiting /);

  const second = await visitor(browser, server, PRICING, "Second question");
  await expect(openCount(operator)).toHaveText("2");
  await expect(operator).toHaveTitle(/^\(2\) Inbox · .+ · Dinghy$/);

  // The view's name comes in under the search, which stays where it was.
  const search = operator.locator(".list .search");
  const place = await search.boundingBox();
  await operator.getByRole("button", { name: "2 waiting", exact: true }).click();
  await expect(operator.locator(".active-filter")).toContainText("Needs my reply");
  expect(await search.boundingBox()).toEqual(place);
  await expect(operator.locator(".list .row").first()).toContainText("First question");
  await operator.getByRole("button", { name: "Views", exact: true }).click();
  await operator.getByRole("menuitem", { name: /Save.*view/i }).click();
  const dialog = operator.getByRole("dialog");
  await dialog.getByRole("textbox").fill("My shift");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await operator.reload();
  await operator.getByRole("button", { name: "Views", exact: true }).click();
  await operator.getByRole("menuitemradio", { name: "My shift" }).click();
  await expect(operator.locator(".active-filter")).toContainText("Needs my reply");
  await operator.locator(".active-filter button").click();
  // A reply takes it off the count. The count is the workspace's, so another tab sees it too.
  const teammate = await signedIn(browser, server, "bob@example.com");
  await expect(openCount(teammate)).toHaveText("2");
  await row(operator, "First question").click();
  await answer(operator, "Answered.");
  await expect(openCount(operator)).toHaveText("1");
  await expect(openCount(teammate)).toHaveText("1");
  await expect(row(operator, "Answered.").locator(".chip.warn")).toHaveCount(0);

  // The visitor writes again, so it waits again.
  await say(first, "Thanks, and one more thing");
  await expect(openCount(operator)).toHaveText("2");

  // Closing one takes it off the count, and opens the one left.
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await expect(openCount(operator)).toHaveText("1");
  await expect(row(operator, "Second question")).toHaveAttribute("aria-current", "true");
  await expect(operator).toHaveTitle(/^\(1\) Inbox · .+ · Dinghy$/);
  await expect(favicon(operator)).toHaveAttribute("href", /^data:image\/png/);

  // A teammate's conversation is not theirs to answer, so it leaves their count.
  await row(operator, "Second question").click();
  await operator.getByRole("button", { name: /^Who answers/ }).click();
  await operator.getByRole("option", { name: "alice@example.com" }).click();
  await expect(openCount(teammate)).toHaveCount(0);
  await expect(teammate).toHaveTitle(/^Inbox · .+ · Dinghy$/);
  await expect(favicon(teammate)).toHaveAttribute("href", "/assets/icon.svg");
  await expect(openCount(operator)).toHaveText("1");

  for (const page of [first, second, operator, teammate]) await page.context().close();
});

test("an operator can hand off a waiting conversation with a private note", async ({ browser }) => {
  const alice = await signedIn(browser, server, "alice@example.com");
  const guest = await visitor(browser, server, PRICING, "I need help with my invoice");
  await row(alice, "I need help").click();
  await alice.getByRole("button", { name: /^Who answers/ }).click();
  await alice.getByRole("option", { name: "alice@example.com" }).click();
  await expect(alice.getByRole("button", { name: /^Who answers/ })).toContainText(
    "alice@example.com",
  );
  await alice.getByRole("button", { name: "Your account, Available" }).click();
  await alice.getByRole("menuitem", { name: "Set yourself as away" }).click();
  const dialog = alice.getByRole("dialog", { name: "Hand off waiting conversations" });
  const choice = dialog.getByRole("checkbox", { name: /I need help with my invoice/ });
  await choice.press("Space");
  await expect(choice).toBeChecked();
  await choice.uncheck();
  await dialog.getByText("I need help with my invoice").click();
  await expect(choice).toBeChecked();
  const assignee = dialog.getByRole("combobox", { name: "Assign to" });
  // The handoff stylesheet hides the browser arrow behind the inset chevron.
  await expect(assignee).toHaveCSS("appearance", "none");
  await assignee.selectOption({ label: "bob@example.com" });
  await dialog.getByRole("textbox").fill("Call the courier");
  await dialog.getByRole("button", { name: "Hand off 1 and set away" }).click();
  await expect(alice.getByRole("button", { name: "Your account, Away" })).toBeVisible();
  await expect(alice.getByRole("button", { name: /^Who answers/ })).toContainText(
    "bob@example.com",
  );
  await expect(alice.locator(".thread")).toContainText("Call the courier");
  await expect(guest.getByText("Call the courier")).toHaveCount(0);
  await alice.getByRole("button", { name: "Your account, Away" }).click();
  await alice.getByRole("menuitem", { name: /available/i }).click();
  await expect(alice.getByRole("button", { name: "Your account, Available" })).toBeVisible();
  for (const page of [guest, alice]) await page.context().close();
});
test("while the list loads, the Inbox shows skeleton rows and never says nothing waits", async ({
  browser,
}) => {
  const asker = await visitor(browser, server, PRICING, "Is anyone there?");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(row(operator, "Is anyone there?")).toBeVisible();

  // The list's answer waits until the test lets it through.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await operator.route(/\/conversations\?/, async (route) => {
    await held;
    await route.continue();
  });
  await operator.reload();
  await expect(
    operator.getByRole("status").filter({ hasText: "Loading..." }).first(),
  ).toBeAttached();
  await expect(operator.locator(".rows-skeleton .bone-row").first()).toBeVisible();
  await expect(operator.locator(".waiting-chip")).toHaveCount(0);

  release();
  await expect(row(operator, "Is anyone there?")).toBeVisible();
  await expect(operator.locator(".rows-skeleton")).toHaveCount(0);

  for (const page of [asker, operator]) await page.context().close();
});

test("a hidden tab's title counts a visitor who writes while it is hidden", async ({ browser }) => {
  const operator = await signedIn(browser, server, "alice@example.com");
  // The waiting counts load every minute while the tab is hidden, which the fake clock skips.
  await operator.clock.install();
  await operator.reload();
  await expect(operator).toHaveTitle(/^Inbox · .+ · Dinghy$/);
  await operator.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const writer = await visitor(browser, server, PRICING, "Written while hidden");
  await operator.clock.runFor(60_000);
  await expect(operator).toHaveTitle(/^\(1\) Inbox · .+ · Dinghy$/);
  for (const page of [writer, operator]) await page.context().close();
});

test("a row shows the visitor's country as a flag on the avatar, and names it", async ({
  browser,
}) => {
  await server.seedConversations(1, "from-portugal", "PT");
  await server.seedConversations(1, "from-nowhere");
  const operator = await signedIn(browser, server, "alice@example.com");
  const flagged = row(operator, "from-portugal message 0");
  await expect(flagged.locator(".avatar-wrap .flag-badge")).toHaveText("🇵🇹");
  await expect(flagged.getByRole("img", { name: "Portugal" })).toBeVisible();
  await expect(row(operator, "from-nowhere message 0").locator(".flag-badge")).toHaveCount(0);
  await operator.context().close();
});

test("a draft stays with its conversation when the operator opens another", async ({ browser }) => {
  const one = await visitor(browser, server, PRICING, "Draft one");
  const two = await visitor(browser, server, PRICING, "Draft two");
  const operator = await signedIn(browser, server, "alice@example.com");
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await row(operator, "Draft one").click();
  await reply.fill("Half a sentence for one");
  await row(operator, "Draft two").click();
  await expect(reply).toHaveText("");
  // The list shows the unsent reply in place of the visitor's last message.
  await expect(row(operator, "Half a sentence for one")).toContainText("Draft:");
  await reply.fill("For two");
  await row(operator, "Half a sentence for one").click();
  await expect(reply).toHaveText("Half a sentence for one");
  await row(operator, "For two").click();
  await expect(reply).toHaveText("For two");
  // A reload of the tab keeps both.
  await operator.reload();
  await expect(row(operator, "Half a sentence for one")).toContainText("Draft:");
  for (const page of [one, two, operator]) await page.context().close();
});

test("an undo after a switch never brings back the text typed in the other conversation", async ({
  browser,
}) => {
  const one = await visitor(browser, server, PRICING, "Undo one");
  const two = await visitor(browser, server, PRICING, "Undo two");
  const operator = await signedIn(browser, server, "alice@example.com");
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  await row(operator, "Undo one").click();
  await reply.pressSequentially("Typed in one");
  // A pause ends the undo step, so the deletion below is a step of its own.
  await operator.waitForTimeout(700);
  await reply.press("ControlOrMeta+a");
  await reply.press("Backspace");
  await expect(reply).toHaveText("");
  await row(operator, "Undo two").click();
  await reply.click();
  await reply.press("ControlOrMeta+z");
  await expect(reply).toHaveText("");
  for (const page of [one, two, operator]) await page.context().close();
});

test("a row drawn on an earlier day shows its date once the list draws again", async ({
  browser,
}) => {
  const one = await visitor(browser, server, PRICING, "Days ago one");
  const two = await visitor(browser, server, PRICING, "Days ago two");
  const operator = await signedIn(browser, server, "alice@example.com");
  await operator.clock.install();
  const time = row(operator, "Days ago one").locator("time");
  const today = await time.textContent();
  // Two days later, the list draws again for the switch, and the first row did not change.
  await operator.clock.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
  await row(operator, "Days ago two").click();
  await expect(time).not.toHaveText(today ?? "");
  for (const page of [one, two, operator]) await page.context().close();
});

test("the inbox asks for its first page beside the account, not after it", async ({ browser }) => {
  const customer = await visitor(browser, server, PRICING, "Asked for early");
  const operator = await signedIn(browser, server, "alice@example.com");
  await expect(row(operator, "Asked for early")).toBeVisible();
  // The account answers late, so a page asked for once it names the workspace comes after it.
  await operator.route("**/v1/operator/me", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  let accountAnswered = false;
  let listedBeforeIt = false;
  operator.on("response", (response) => {
    if (new URL(response.url()).pathname === "/v1/operator/me") accountAnswered = true;
  });
  operator.on("request", (request) => {
    if (request.url().includes("/conversations?status=open") && !accountAnswered) {
      listedBeforeIt = true;
    }
  });
  await operator.goto(new URL("/", operator.url()).href);
  await expect(row(operator, "Asked for early")).toBeVisible();
  expect(listedBeforeIt).toBe(true);
  for (const page of [customer, operator]) await page.context().close();
});

for (const failure of ["a refusal from before the two-step check", "a lost connection"]) {
  test(`an early page that failed with ${failure} is asked for again`, async ({ browser }) => {
    const text = `Asked again after ${failure}`;
    const customer = await visitor(browser, server, PRICING, text);
    const operator = await signedIn(browser, server, "alice@example.com");
    await expect(row(operator, text)).toBeVisible();
    // No stream, whose first ready would load the list anyway, as in a tab in the background.
    await operator.route(/\/workspaces\/[^/]+\/stream/, (route) => route.abort());
    let failed = false;
    await operator.route("**/conversations?status=open&limit=50&changesAfter=0", async (route) => {
      if (failed) return route.continue();
      failed = true;
      if (failure.startsWith("a refusal")) {
        await route.fulfill({ status: 401, json: { error: { code: "two_factor_required" } } });
      } else await route.abort("connectionreset");
    });
    await operator.goto(new URL("/", operator.url()).href);
    await expect(row(operator, text)).toBeVisible();
    await expect(operator.getByRole("button", { name: "Your account" })).toBeVisible();
    expect(failed).toBe(true);
    for (const page of [customer, operator]) await page.context().close();
  });
}

test("a failed action says so", async ({ browser }) => {
  const customer = await visitor(browser, server, PRICING, "Close me later");
  const operator = await signedIn(browser, server, "alice@example.com");
  await row(operator, "Close me later").click();
  await operator.route("**/conversations/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );
  await operator.getByRole("button", { name: "Close", exact: true }).click();
  await expect(operator.getByRole("alert")).toHaveText(
    "That did not work. Check the connection and try again.",
  );
  await expect(operator.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  for (const page of [customer, operator]) await page.context().close();
});

test("an operator changes their name in Profile, which has no password", async ({ browser }) => {
  const page = await signedIn(browser, server, "carol@example.com");
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
  await expect(page.getByText("Change password")).toHaveCount(0);
  await expect(page.getByLabel(/password/i)).toHaveCount(0);

  await page.getByLabel("Name", { exact: true }).fill("Carol King");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(page.locator(".me")).toContainText("Carol King");

  // The inbox's assignment dropdown shows the new name too, without a reload.
  const customer = await visitor(browser, server, PRICING, "Who is Carol now?");
  await page.getByRole("button", { name: "Inbox" }).click();
  await row(page, "Who is Carol now?").click();
  await page.getByRole("button", { name: /^Who answers/ }).click();
  await expect(page.getByRole("option", { name: "Carol King" })).toBeVisible();
  await page.keyboard.press("Escape");
  await customer.context().close();

  const again = await signedIn(browser, server, "carol@example.com");
  await expect(again.locator(".me")).toContainText("Carol King");
  for (const one of [page, again]) await one.context().close();
});

test("the Closed switch lists closed conversations, by keyboard too, and a reload keeps it", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, PRICING, "Close this one");
  const page = await signedIn(browser, server, "alice@example.com");
  await row(page, "Close this one").click();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  // A conversation that stops matching leaves the list.
  await expect(row(page, "Close this one")).toHaveCount(0);

  const open = await inboxFilter(page, "Open");
  await open.focus();
  await page.keyboard.press("ArrowRight");
  await expect(await inboxFilter(page, "Closed")).toBeChecked();
  await expect(row(page, "Close this one")).toBeVisible();
  await expect(page).toHaveURL(/[?&]view=closed/);

  await page.reload();
  // The card opens with the focus on the chosen filter, so the arrows move from it.
  const closed = await inboxFilter(page, "Closed");
  await expect(closed).toBeChecked();
  await expect(closed).toBeFocused();
  await expect(row(page, "Close this one")).toBeVisible();
  for (const one of [customer, page]) await one.context().close();
});

test("Mine and Unassigned follow assignments as they change", async ({ browser }) => {
  const customers = [
    await visitor(browser, server, PRICING, "For Alice"),
    await visitor(browser, server, PRICING, "For Bob"),
  ];
  const alice = await signedIn(browser, server, "alice@example.com");
  const bob = await signedIn(browser, server, "bob@example.com");
  const assign = async (text: string, name: string) => {
    await row(alice, text).click();
    await alice.getByRole("button", { name: /^Who answers/ }).click();
    await alice.getByRole("option", { name }).click();
  };

  await (await inboxFilter(bob, "Unassigned")).click();
  await expect(row(bob, "For Alice")).toBeVisible();
  await expect(row(bob, "For Bob")).toBeVisible();
  await (await inboxFilter(bob, "Mine")).click();
  await expect(bob.getByText("Nothing is assigned to you.")).toBeVisible();
  await expect(bob).toHaveURL(/[?&]who=mine/);

  await assign("For Alice", "alice@example.com");
  await assign("For Bob", "bob@example.com");
  // One that starts matching enters the list, and another operator's never shows.
  await expect(row(bob, "For Bob")).toBeVisible();
  await expect(row(bob, "For Alice")).toHaveCount(0);

  // Reassigned away, it leaves.
  await assign("For Bob", "alice@example.com");
  await expect(row(bob, "For Bob")).toHaveCount(0);
  await (await inboxFilter(bob, "Unassigned")).click();
  await expect(bob.getByText("Every open conversation has someone on it.")).toBeVisible();

  await bob.reload();
  await expect(await inboxFilter(bob, "Unassigned")).toBeChecked();
  for (const one of [...customers, alice, bob]) await one.context().close();
});

test("an old Closed link opens the Inbox with Closed picked, and a conversation link its state", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, PRICING, "Linked and closed");
  const page = await signedIn(browser, server, "alice@example.com");
  await row(page, "Linked and closed").click();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(row(page, "Linked and closed")).toHaveCount(0);

  await page.goto(`${server.apiOrigin}/?view=closed`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(await inboxFilter(page, "Closed")).toBeChecked();
  await expect(row(page, "Linked and closed")).toBeVisible();

  const workspaceId = server.workspaceId();
  const listed = await page.request.get(
    `${server.apiOrigin}/v1/operator/workspaces/${workspaceId}/conversations?status=closed`,
  );
  const { conversations } = (await listed.json()) as {
    conversations: { id: string; lastMessage: { body: string } | null }[];
  };
  const linked = conversations.find((one) => one.lastMessage?.body === "Linked and closed");
  await page.goto(`${server.apiOrigin}/?workspace=${workspaceId}&conversation=${linked?.id}`);
  await expect(page.getByText("This conversation is closed.")).toBeVisible();
  await expect(await inboxFilter(page, "Closed")).toBeChecked();
  for (const one of [customer, page]) await one.context().close();
});

test("each operator sees the conversations they have not read, with a dot", async ({ browser }) => {
  const customer = await visitor(browser, server, PRICING, "Is anyone reading?");
  const other = await visitor(browser, server, PRICING, "Another question");
  const alice = await signedIn(browser, server, "alice@example.com");
  const bob = await signedIn(browser, server, "bob@example.com");
  const dot = (page: Page, text: string) =>
    row(page, text).getByRole("img", { name: "Unread", exact: true });

  for (const page of [alice, bob]) {
    await expect(row(page, "Is anyone reading?")).toHaveClass(/\bunread\b/);
    await expect(dot(page, "Is anyone reading?")).toBeVisible();
  }

  // Alice opens it and moves on: it stays read for her, and Bob has still not read it.
  await row(alice, "Is anyone reading?").click();
  await expect(alice.locator(".log")).toContainText("Is anyone reading?");
  await row(alice, "Another question").click();
  await expect(row(alice, "Is anyone reading?")).not.toHaveClass(/\bunread\b/);
  await expect(dot(alice, "Is anyone reading?")).toHaveCount(0);
  await alice.reload();
  await expect(row(alice, "Another question")).toBeVisible();
  await expect(row(alice, "Is anyone reading?")).not.toHaveClass(/\bunread\b/);
  await expect(dot(bob, "Is anyone reading?")).toBeVisible();

  // The visitor writes again, so it is unread again.
  await say(customer, "Hello again");
  await expect(dot(alice, "Hello again")).toBeVisible();

  for (const page of [customer, other, alice, bob]) await page.context().close();
});

test("a live message loads only the rows that changed, and a new stream the whole list", async ({
  browser,
}) => {
  const first = await visitor(browser, server, PRICING, "First to ask");
  const second = await visitor(browser, server, PRICING, "Second to ask");
  const operator = await signedIn(browser, server, "alice@example.com");
  const rows = operator.locator(".list .rows .row");
  await expect(rows).toHaveText([/Second to ask/, /First to ask/]);
  const listed = (changedOnly: boolean) =>
    operator.waitForResponse(
      (response) =>
        response.url().includes("/conversations?status=open") &&
        response.url().includes("changedOnly=true") === changedOnly,
    );

  const changed = listed(true);
  await say(first, "First again");
  expect((await (await changed).json()).conversations).toHaveLength(1);
  await expect(rows).toHaveText([/First again/, /Second to ask/]);

  // Alice reads it in another tab, which makes no event. The next stream's ready loads the mark.
  const dot = row(operator, "First again").getByRole("img", { name: "Unread", exact: true });
  await expect(dot).toBeVisible();
  const other = await operator.context().newPage();
  await other.goto(operator.url());
  await row(other, "First again").click();
  await expect(other.locator(".log")).toContainText("First again");
  await expect(row(other, "First again")).not.toHaveClass(/\bunread\b/);
  const whole = listed(false);
  for (const state of ["hidden", "visible"]) {
    await operator.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  }
  await whole;
  await expect(dot).toHaveCount(0);
  for (const page of [first, second, operator]) await page.context().close();
});

/** The row of the conversation on screen. */
const current = (page: Page) => page.locator('.row[aria-current="true"]');

/** Three open conversations, and the texts of their rows from the top. */
async function threeOpen(browser: Browser, page: Page) {
  const visitors = [];
  for (const text of ["Close test one", "Close test two", "Close test three"]) {
    visitors.push(await visitor(browser, server, PRICING, text));
  }
  const rows = page.locator(".list .rows .row");
  await expect(rows).toHaveCount(3);
  const texts = [];
  for (const one of await rows.all()) {
    texts.push(((await one.textContent()) ?? "").match(/Close test \w+/)?.[0] ?? "");
  }
  return { visitors, texts };
}

test("a close opens a row still in the list when a teammate closed the next one meanwhile", async ({
  browser,
}) => {
  const alice = await signedIn(browser, server, "alice@example.com");
  const bob = await signedIn(browser, server, "bob@example.com");
  const { visitors, texts } = await threeOpen(browser, alice);
  const [first, next, last] = texts as [string, string, string];

  // Alice's close waits until Bob has closed the row it would open.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await alice.route(/\/conversations\/[^/]+$/, async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.continue();
  });
  await row(alice, first).click();
  await alice.getByRole("button", { name: "Close", exact: true }).click();
  await row(bob, next).click();
  await bob.getByRole("button", { name: "Close", exact: true }).click();
  await expect(row(alice, next)).toHaveCount(0);
  release();

  await expect(current(alice)).toContainText(last);
  for (const page of [...visitors, alice, bob]) await page.context().close();
});

for (const order of ["a reply, then a close", "a close, then a reply"]) {
  test(`a close stays on the conversation while a reply is unsent: ${order}`, async ({
    browser,
  }) => {
    const alice = await signedIn(browser, server, "alice@example.com");
    const { visitors, texts } = await threeOpen(browser, alice);

    // The reply reaches the server after the close, which refuses it.
    const closing = order.startsWith("a close");
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sending = () => {};
    const replySent = new Promise<void>((resolve) => {
      sending = resolve;
    });
    let saved = () => {};
    const savedOnServer = new Promise<void>((resolve) => {
      saved = resolve;
    });
    await alice.route(/\/messages$/, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (!closing) await held;
      sending();
      await savedOnServer;
      await route.continue();
    });
    if (closing) {
      // The close reaches the server only once the reply is on its way: the stream tells the app of
      // the close at once, and a reply typed after that would be a note.
      await alice.route(/\/conversations\/[^/]+$/, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        await replySent;
        const response = await route.fetch();
        saved();
        await held;
        await route.fulfill({ response });
      });
    } else saved();
    await row(alice, texts[0] ?? "").click();
    const reply = alice.getByRole("textbox", { name: "Your reply" });
    const close = alice.getByRole("button", { name: "Close", exact: true });
    const reopen = alice.getByRole("button", { name: "Reopen" });
    if (closing) await close.click();
    await reply.fill("Sent around the close");
    await reply.press("Enter");
    if (!closing) {
      await close.click();
      await expect(reopen).toBeVisible();
    }
    release();

    await expect(reopen).toBeVisible();
    await expect(alice.locator(".retry")).toBeVisible();
    await expect(alice.getByText("Sent around the close")).toBeVisible();
    for (const page of [...visitors, alice]) await page.context().close();
  });
}

test("a close opens the next row after a long press there, on a touch screen", async ({
  browser,
}) => {
  const alice = await signedIn(browser, server, "alice@example.com");
  const { visitors, texts } = await threeOpen(browser, alice);
  const [first, next] = texts as [string, string];

  // A long press chooses the next row, and its box clears the choice again.
  const target = row(alice, next);
  await target.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
  await alice.waitForTimeout(700);
  await target.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
  const box = alice.locator("li", { has: target }).getByRole("checkbox");
  await expect(box).toBeChecked();
  await box.click();
  await expect(box).not.toBeChecked();

  await row(alice, first).click();
  await alice.getByRole("button", { name: "Close", exact: true }).click();
  await expect(current(alice)).toContainText(next);
  for (const page of [...visitors, alice]) await page.context().close();
});
