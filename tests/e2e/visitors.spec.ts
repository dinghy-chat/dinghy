import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { visitor } from "./chat.ts";
import { signedIn } from "./links.ts";
import { picture } from "./screenshots.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/pricing": {
      html: `<!doctype html><title>Pricing for growing businesses</title><h1>Pricing</h1>${SNIPPET}`,
    },
  });
  await server.createOperator("vera@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test("the operator sees the visitor's draft, the read receipt and the visitor's panel", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "vera@example.com");
  await operator.setViewportSize({ width: 1440, height: 900 });
  const widget = await visitor(browser, server, "/pricing", "Do you have **yearly** plans?");
  // The widget's page installed it, and the chat is the test chat.
  await operator.getByRole("button", { name: /^Get started/ }).click();
  const steps = operator.getByRole("region", { name: "Get started" });
  await expect(steps.getByRole("listitem").filter({ hasText: "Install the widget" })).toHaveClass(
    "done",
  );
  await expect(
    steps.getByRole("listitem").filter({ hasText: "Send yourself a message" }),
  ).toHaveClass("done");
  await picture(operator, "get-started");
  await operator.keyboard.press("Escape");
  await expect(steps).toHaveCount(0);
  await operator.locator(".row", { hasText: "yearly" }).click();
  // The visitor's Markdown shows as formatting.
  await expect(operator.locator(".msg.visitor strong", { hasText: "yearly" })).toBeVisible();

  // The draft shows before it is sent, and goes when the message arrives.
  const box = widget.getByRole("textbox", { name: "Your message" });
  await box.fill("And monthly too");
  const draft = operator.getByRole("status", { name: "The visitor is typing" });
  await expect(draft).toHaveText("And monthly too");
  await expect(operator.locator(".row .preview.typing")).toBeVisible();
  await picture(operator, "typing");
  await box.press("Enter");
  await expect(operator.locator(".msg.visitor", { hasText: "And monthly too" })).toBeVisible();
  await expect(draft).toHaveCount(0);

  // A reply is stored, then read in the chat, and the line changes with no reload.
  const reply = operator.getByRole("textbox", { name: "Your reply" });
  const bold = operator.getByRole("button", { name: /^Bold/ });
  await reply.fill("Yes, ");
  await bold.click();
  await reply.pressSequentially("both");
  await bold.click();
  await reply.pressSequentially(".");
  await expect(reply.locator("strong")).toHaveText("both");
  await reply.press("Enter");
  await expect(widget.locator(".msg:not(.mine) strong", { hasText: "both" })).toBeVisible();
  await expect(operator.locator(".receipt.read")).toHaveText("Read in chat");

  // The first reply assigned the conversation to the operator.
  const panel = operator.locator(".visitor-panel");
  await expect(panel.getByRole("button", { name: /^Who answers/ })).toContainText("vera");
  await expect(panel.locator(".place-tiles")).toContainText("Chrome on Linux");
  const currentPage = panel.locator(".journey li.now .page-name");
  await expect(currentPage).toHaveText("Pricing for growing businesses");
  await operator.evaluate(() => document.fonts.ready);
  expect(await currentPage.evaluate((link) => link.scrollWidth <= link.clientWidth)).toBe(true);
  await picture(operator, "thread");

  // The panel hides, and the header holds the assignee again.
  await operator.getByRole("button", { name: "Hide the visitor's details" }).click();
  await expect(panel).toHaveCount(0);
  await expect(operator.getByRole("button", { name: /^Who answers/ })).toBeVisible();
  await operator.getByRole("button", { name: "Show the visitor's details" }).click();

  // The note saves when the field loses focus, and the contact page shows it.
  await panel.getByRole("textbox", { name: "Contact note" }).fill("Wants an invoice.");
  await panel.getByRole("button", { name: "View contact" }).focus();
  await expect(operator.getByText("Saved.")).toBeVisible();
  await panel.getByRole("button", { name: "View contact" }).click();
  await expect(operator.getByRole("textbox", { name: "Contact note" })).toHaveValue(
    "Wants an invoice.",
  );
  // The contact page: the visitor is on the site, and the card has the conversation's numbers.
  const contact = operator.locator(".contact-page");
  await expect(contact.locator(".contact-seen")).toContainText("On your site now");
  const card = contact.locator(".conversation-card");
  await expect(card).toContainText("3 messages");
  await expect(card).toContainText("vera@example.com");
  await expect(card).toContainText("Replied in");
  await contact.getByRole("radio", { name: /^Pages visited/ }).check();
  await expect(contact.locator(".journey li.now")).toContainText("Here now");
  await picture(operator, "contact");
  await contact.getByRole("button", { name: "Open conversation" }).click();
  await expect(operator.locator(".msg.visitor", { hasText: "And monthly too" })).toBeVisible();
  await operator.getByRole("button", { name: "Contacts", exact: true }).first().click();
  await expect(operator.locator("table.contacts tbody tr")).toHaveCount(1);
  await picture(operator, "contacts");

  // The visitor's open tab shows in Visitors, chatting.
  await operator
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: /^Visitors/ })
    .click();
  await expect(operator.locator(".live-row")).toHaveCount(1);
  await expect(operator.locator(".live-row")).toContainText("Chatting");
  await expect(operator.locator(".live-row")).toContainText("Pricing");
  await expect(operator.getByRole("link", { name: "IP geolocation by DB-IP" })).toBeVisible();
  await picture(operator, "visitors");
  const actions = operator.locator(".live-row .live-actions");
  await expect(actions.getByRole("button")).toHaveCount(3);
  for (const width of [1440, 390, 360, 320]) {
    await operator.setViewportSize({ width, height: 844 });
    const fits = await actions.evaluate((row) => {
      const buttons = Array.from(row.querySelectorAll("button"));
      return (
        new Set(buttons.map((button) => button.offsetTop)).size === 1 &&
        row.scrollWidth <= row.clientWidth
      );
    });
    expect(fits, `Visitor actions at ${width}px`).toBe(true);
  }
  await operator.setViewportSize({ width: 1280, height: 800 });
  await operator.locator(".live-row").getByRole("button", { name: "Open chat" }).click();
  await expect(operator.locator(".msg.visitor", { hasText: "And monthly too" })).toBeVisible();

  for (const page of [operator, widget]) await page.context().close();
});

test("the operator filters who is on the site and picks a country on the map", async ({
  browser,
}) => {
  const page = `${server.hostOrigin}/pricing`;
  const details = { page, timeZone: "Europe/Paris", device: "Firefox on Linux" };
  await server.openTabs([
    {
      ...details,
      name: "Claire Martin",
      title: "Pricing",
      country: "FR",
      referrer: "https://google.com",
    },
    { ...details, title: "Docs", country: "FR", referrer: "https://google.com" },
    {
      ...details,
      page: `${server.hostOrigin}/pricing/teams`,
      title: "Pricing for teams of every size, with yearly plans and priority support",
      country: "US",
      referrer: null,
    },
  ]);
  const operator = await signedIn(browser, server, "vera@example.com");
  await operator
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: /^Visitors/ })
    .click();
  const rows = operator.locator(".live-row");
  const claire = rows.filter({ hasText: "Claire Martin" });
  const american = rows.filter({ hasText: "Visitor from United States" });
  await expect(claire).toBeVisible();
  await expect(american).toContainText("Pricing");

  // The head counts the people here, with the last hour beside it, ending at the count now. The
  // first test's tab may still be here.
  const count = await rows.count();
  await expect(
    operator.getByRole("img", {
      name: `Active tabs on your site each minute of the last hour, ${count} now`,
    }),
  ).toBeVisible();
  // Under the list, their time on site; daytime or night depends on the hour in Paris.
  const people = operator.getByRole("region", { name: "Everyone" });
  await expect(people.locator(".live-summary")).toContainText(
    "Median 0 min on site, longest 0 min.",
  );
  await expect(people.locator(".live-summary")).toContainText("in daytime");
  await expect(operator.getByRole("region", { name: "Countries" })).toContainText("France2");
  await expect(operator.getByRole("region", { name: "Devices" })).toContainText("Firefox on Linux");

  // A long page title ends in an ellipsis inside its tile.
  const pagesNow = operator.getByRole("region", { name: "Pages now" });
  const long = pagesNow.locator("li", { hasText: "Pricing for teams" });
  const fits = await long.evaluate((row) => {
    const label = row.children[1] as HTMLElement;
    const tile = row.closest(".live-tile")?.getBoundingClientRect();
    return {
      isCut: label.scrollWidth > label.clientWidth,
      isInside: tile !== undefined && row.getBoundingClientRect().right <= tile.right,
    };
  });
  expect(fits).toEqual({ isCut: true, isInside: true });
  await picture(operator, "visitors-live");
  await pagesNow.scrollIntoViewIfNeeded();
  await picture(operator, "visitors-tiles");
  await long.getByRole("button").click();
  await expect(rows).toHaveCount(1);
  await operator.getByRole("button", { name: /^Clear filter · Pricing/ }).click();
  await expect(claire).toBeVisible();

  // Known keeps the people with a name, Chatting only those in a conversation, and Waiting nobody
  // yet, as no chat waits.
  const show = operator.getByRole("group", { name: "Show" });
  await expect(show.getByRole("radio")).toHaveCount(4);
  await show.getByRole("radio", { name: /^Waiting/ }).check();
  await expect(operator.getByRole("heading", { name: "Waiting for a reply" })).toBeVisible();
  await expect(rows).toHaveCount(0);
  await show.getByRole("radio", { name: /^Known/ }).check();
  await expect(claire).toBeVisible();
  await expect(american).toHaveCount(0);
  await show.getByRole("radio", { name: /^Chatting/ }).check();
  await expect(claire).toHaveCount(0);
  await show.getByRole("radio", { name: /^Everyone/ }).check();

  // A dot's card says who is there, and its click keeps only that country.
  const map = operator.getByRole("figure", { name: "Where your visitors are" });
  const france = map.getByRole("button", { name: "France: 2 active tabs" });
  // A single tab has no number inside the dot. Its map card already supplies the tooltip.
  const us = map.getByRole("button", { name: "United States: 1 active tab" });
  await operator.clock.install();
  await us.hover();
  await operator.clock.fastForward(600);
  await expect(map.locator(".live-card")).toContainText("United States: 1 active tab");
  await expect(operator.locator(".tooltip")).toHaveCount(0);
  await operator.keyboard.press("Escape");
  await expect(map.locator(".live-card")).toHaveCount(0);
  await france.hover();
  await expect(map.locator(".live-card")).toContainText("Claire Martin");
  await expect(claire).toHaveClass(/lit/);
  await france.click();
  await expect(operator.getByRole("heading", { name: "In France" })).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(map).toHaveClass(/zoomed/);
  await expect(operator.getByRole("region", { name: "Came from now" })).toContainText(
    "google.com2",
  );
  // Pages count by address, so two titles of one page make one row.
  const pages = operator.getByRole("region", { name: "Pages now" });
  await expect(pages.locator("li")).toHaveCount(1);
  await map.getByRole("button", { name: "All countries" }).click();
  await expect(american).toBeVisible();
  await expect(map).not.toHaveClass(/zoomed/);

  // The keys work too: Enter on a dot picks it, and Escape shows every country again.
  await us.focus();
  await operator.keyboard.press("Enter");
  await expect(rows).toHaveCount(1);
  await operator.keyboard.press("Escape");
  await expect(claire).toBeVisible();

  await map.getByRole("button", { name: "Zoom in" }).click();
  await expect(map).toHaveClass(/zoomed/);
  await map.getByRole("button", { name: "Zoom out" }).click();
  await expect(map).not.toHaveClass(/zoomed/);

  // On a phone, everything fits the width: nothing scrolls sideways.
  for (const width of [360, 390]) {
    await operator.setViewportSize({ width, height: 844 });
    expect(await show.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(show.getByText(/^Known/)).toBeInViewport();
  }
  await expect(claire).toBeVisible();
  const overflow = await operator.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll<HTMLElement>(".page, .page-body")]
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => element.className || element.tagName),
  );
  expect(overflow).toEqual([]);
  await picture(operator, "visitors-phone");
  await pagesNow.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await picture(operator, "visitors-phone-tiles");

  await claire.getByRole("button", { name: "View contact" }).click();
  await expect(operator.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await operator.context().close();
});

test("the card over the last minute follows the live count while the pointer stays", async ({
  browser,
}) => {
  // The page reads the visitors again every 15 seconds.
  test.setTimeout(60_000);
  const details = {
    page: `${server.hostOrigin}/pricing`,
    title: "Pricing",
    timeZone: "Europe/Paris",
    device: "Firefox on Linux",
    country: "FR",
    referrer: null,
  };
  await server.openTabs([details]);
  const operator = await signedIn(browser, server, "vera@example.com");
  await operator
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: /^Visitors/ })
    .click();
  const rows = operator.locator(".live-row");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  await operator.locator(".live-spark .spark-point").last().hover();
  const card = operator.locator(".chart-tip");
  await expect(card).toContainText(`${count} ${count === 1 ? "active tab" : "active tabs"}`);

  await server.openTabs([{ ...details, title: "Docs" }]);
  await expect(card).toContainText(`${count + 1} active tabs`, { timeout: 20_000 });
});

test("the operator edits, blocks and deletes a contact from the contact page's menu", async ({
  browser,
}) => {
  const operator = await signedIn(browser, server, "vera@example.com");
  const widget = await visitor(browser, server, "/pricing", "Please forget me");
  await operator.locator(".row", { hasText: "forget me" }).click();
  await operator.getByRole("button", { name: "View contact" }).click();
  const contact = operator.locator(".contact-page");
  const more = contact.getByRole("button", { name: "More actions" });

  await more.click();
  await operator.getByRole("menuitem", { name: "Edit name and email" }).click();
  const dialog = operator.getByRole("dialog", { name: "Edit name and email" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Nina Park");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(contact.getByRole("heading", { name: "Nina Park" })).toBeVisible();

  await more.click();
  await operator.getByRole("menuitem", { name: "Block" }).click();
  await expect(contact.locator(".chip", { hasText: "Blocked" })).toBeVisible();
  await more.click();
  await operator.getByRole("menuitem", { name: "Unblock" }).click();
  await expect(contact.locator(".chip", { hasText: "Blocked" })).toHaveCount(0);

  await more.click();
  await operator.getByRole("menuitem", { name: "Delete contact" }).click();
  await operator
    .getByRole("alertdialog", { name: "Delete Nina Park?" })
    .getByRole("button", { name: "Delete contact" })
    .click();
  // When this test runs alone, deleting the only contact replaces the table with the empty state.
  const contacts = operator.getByRole("region", { name: "Contacts" });
  await expect(
    contacts.locator("table.contacts").or(contacts.getByText("No contacts yet")),
  ).toBeVisible();
  await expect(contacts).not.toContainText("Nina Park");
  for (const page of [operator, widget]) await page.context().close();
});

test("a contact message reuses the ID for a retry and sends changed text separately", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "vera@example.com");
  const customer = await visitor(browser, server, "/pricing", "When will the order ship?");
  await page.locator(".row", { hasText: "When will the order ship?" }).click();
  await page.getByRole("button", { name: "View contact" }).click();
  await page
    .locator(".contact-page")
    .getByRole("button", { name: "Send a message", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  const send = dialog.getByRole("button", { name: "Send", exact: true });
  const attempts: { id: string; body: string }[] = [];
  await page.route("**/outbound-messages", async (route) => {
    const response = await route.fetch();
    attempts.push((await response.json()).outboundMessage);
    // The server accepted both attempts but the browser lost the responses.
    if (attempts.length < 3) return route.abort();
    return route.fulfill({ response });
  });
  await input.fill("It ships on Friday.");
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("Retry the same text");
  await send.click();
  await expect.poll(() => attempts.length).toBe(2);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await input.fill("Correction, it ships on Monday.");
  await send.click();
  await expect(dialog).toHaveCount(0);
  expect(attempts[1]?.id).toBe(attempts[0]?.id);
  expect(attempts[2]?.id).not.toBe(attempts[0]?.id);
  expect(attempts[2]?.body).toBe("Correction, it ships on Monday.");
  for (const tab of [customer, page]) await tab.context().close();
});
