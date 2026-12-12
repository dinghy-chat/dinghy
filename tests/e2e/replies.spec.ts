import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, say, visitor } from "./chat.ts";
import { showStatus } from "./filters.ts";
import { signedIn } from "./links.ts";
import { openSettings } from "./settings.ts";

const SNIPPET = '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer({
    "/": { html: `<!doctype html><title>Host</title><h1>Shop</h1>${SNIPPET}` },
  });
  await server.createOperator("alice@example.com");
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async () => {
  await server.closeConversations();
});

/** Opens the "…" beside the operator app's bubble that holds this text, and picks an item. */
async function messageAction(page: Page, text: string, item: string, row = ".bubble-row") {
  const bubble = page.locator(row, { hasText: text });
  await bubble.hover();
  await bubble.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("an operator quotes the visitor, and the visitor quotes the operator back", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "Do you ship to **Canada**?");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Do you ship to" }).click();

  await messageAction(alice, "Do you ship to", "Reply");
  const chip = alice.locator(".quote-chip");
  await expect(chip).toContainText(/Replying to Visitor/);
  await expect(chip).toContainText("Do you ship to Canada?");
  await answer(alice, "Yes, in 5 days.");
  await expect(chip).toHaveCount(0);
  const sent = alice.locator(".bubble-row", { hasText: "Yes, in 5 days." });
  await expect(sent.locator(".quote")).toContainText("Do you ship to Canada?");

  // The widget shows the quote too, with the visitor's own message as "You".
  const reply = customer.locator(".msg:not(.mine)", { hasText: "Yes, in 5 days." });
  await expect(reply.locator(".quote")).toHaveText("YouDo you ship to Canada?");

  // The visitor answers with a quote of the reply.
  await reply.hover();
  await reply.getByRole("button", { name: "Reply" }).click();
  await expect(customer.locator(".chip")).toContainText("Yes, in 5 days.");
  await say(customer, "Great, thanks!");
  await expect(customer.locator(".chip")).toHaveCount(0);
  await expect(
    customer.locator(".msg.mine", { hasText: "Great, thanks!" }).locator(".quote"),
  ).toContainText("Yes, in 5 days.");

  const thanks = alice.locator(".bubble-row.visitor", { hasText: "Great, thanks!" });
  await expect(thanks.locator(".quote")).toContainText("alice@example.com");
  await expect(thanks.locator(".quote")).toContainText("Yes, in 5 days.");

  for (const page of [customer, alice]) await page.context().close();
});

test("Escape drops the quote, and a click on a quote shows the original", async ({ browser }) => {
  const customer = await visitor(browser, server, "/", "The first question");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "The first question" }).click();

  await messageAction(alice, "The first question", "Reply");
  await alice.getByRole("textbox", { name: "Your reply" }).press("Escape");
  await expect(alice.locator(".quote-chip")).toHaveCount(0);

  // Enough lines that the first one scrolls out of view.
  for (let n = 1; n <= 12; n += 1) await answer(alice, `Line ${n}\n\nwith room`);
  await messageAction(alice, "The first question", "Reply");
  await answer(alice, "About your first question");
  const original = alice.locator(".bubble-row.visitor", { hasText: "The first question" });
  await expect(original).not.toBeInViewport();

  await alice
    .locator(".bubble-row", { hasText: "About your first question" })
    .getByRole("button", { name: /Go to the message/ })
    .click();
  await expect(original).toBeInViewport();
  await expect(original).toHaveClass(/flash/);

  for (const page of [customer, alice]) await page.context().close();
});

test("an operator edits a reply before the visitor sees it, and deletes a message", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "My card is 4242 4242 4242 4242");
  // The visitor leaves, so the next reply stays unread and can still change.
  await customer.context().close();
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "My card is" }).click();
  await answer(alice, "Plese never send that here.");

  await messageAction(alice, "Plese never", "Edit");
  const editor = alice.getByRole("textbox", { name: "Edit your reply" });
  // Tiptap focuses the editor a frame after it shows, with the caret at the end, which would undo
  // the selection that fill() replaces.
  await expect(editor).toBeFocused();
  await editor.fill("Please never send that here.");
  await editor.press("Enter");
  const edited = alice.locator(".bubble-row", { hasText: "Please never send that here." });
  await expect(edited).toBeVisible();
  await expect(alice.locator(".log .meta", { hasText: "edited" })).toBeVisible();

  await messageAction(alice, "My card is", "Delete");
  await alice.getByRole("button", { name: "Delete message" }).click();
  await expect(alice.locator(".msg.removed", { hasText: "Message deleted" })).toBeVisible();
  await expect(alice.locator(".log")).not.toContainText("4242");

  await alice.context().close();
});

test("a server that ignores backward paging still shows the whole conversation", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "First message");
  await server.reply("Second message");
  const alice = await signedIn(browser, server, "alice@example.com");
  let requests = 0;
  await alice.route("**/conversations/*/messages?*", (route) => {
    // Older servers only understand after. Bound requests so a regression cannot loop.
    if (++requests > 5) return route.abort();
    const url = new URL(route.request().url());
    const after = url.searchParams.get("after") ?? "0";
    url.search = new URLSearchParams({ after, limit: "1" }).toString();
    return route.continue({ url: url.toString() });
  });
  await alice.locator(".row", { hasText: "Second message" }).click();
  await expect(alice.locator(".log .msg")).toHaveText(["First message", "Second message"]);
  expect(requests).toBeLessThanOrEqual(5);
  for (const page of [customer, alice]) await page.context().close();
});

test("an open inbox catches a deletion across a generation change", async ({ browser }) => {
  const customer = await visitor(browser, server, "/", "Wrong order number");
  const alice = await signedIn(browser, server, "alice@example.com");
  const second = await signedIn(browser, server, "alice@example.com");
  const reads: string[] = [];
  second.on("request", (request) => {
    if (request.url().endsWith("/read")) reads.push(request.postDataJSON().seq);
  });
  for (const page of [alice, second]) {
    await page.locator(".row", { hasText: "Wrong order number" }).click();
    await expect(page.locator(".log")).toContainText("Wrong order number");
  }
  await expect.poll(() => reads.length).toBe(1);
  await server.changeGeneration();
  await messageAction(alice, "Wrong order number", "Delete");
  await alice.getByRole("button", { name: "Delete message" }).click();
  await expect(second.locator(".log")).toContainText("Message deleted");
  await expect(second.locator(".log")).not.toContainText("Wrong order number");
  // The new generation can reuse a position that was already read.
  await expect.poll(() => reads).toEqual([expect.any(String), reads[0]]);
  for (const page of [customer, alice, second]) await page.context().close();
});

test("a deleted message leaves its quotes at once, in the widget's live chat", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "My password is hunter2");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "My password is" }).click();
  await messageAction(alice, "My password is", "Reply");
  await answer(alice, "Please change it now.");
  const reply = customer.locator(".msg:not(.mine)", { hasText: "Please change it now." });
  await expect(reply.locator(".quote")).toHaveText("YouMy password is hunter2");

  await messageAction(alice, "My password is", "Delete", ".bubble-row.visitor");
  await alice.getByRole("button", { name: "Delete message" }).click();
  // The open chat gets the delete from its stream, and the quote changes with it, with no reload.
  await expect(reply.locator(".quote")).toHaveText("YouOriginal message deleted");
  await expect(customer.locator(".log")).not.toContainText("hunter2");
  const quoted = alice.locator(".bubble-row", { hasText: "Please change it now." });
  await expect(quoted.locator(".quote")).toContainText("Original message deleted");

  for (const page of [customer, alice]) await page.context().close();
});

test("an edit that fails keeps the editor and its text, with the reason", async ({ browser }) => {
  const customer = await visitor(browser, server, "/", "Where is my parcel?");
  await customer.getByRole("button", { name: "Close chat" }).click();
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Where is my parcel?" }).click();
  await answer(alice, "It left on Monday.");

  await messageAction(alice, "It left on Monday.", "Edit");
  const editor = alice.getByRole("textbox", { name: "Edit your reply" });
  // Tiptap focuses the editor a frame after it shows, with the caret at the end, which would undo
  // the selection that fill() replaces.
  await expect(editor).toBeFocused();
  await editor.fill("It left on Tuesday.");
  // The visitor reads the reply while the operator edits it, so the save is refused.
  await customer.getByRole("button", { name: "Open chat" }).click();
  await expect(alice.locator(".receipt", { hasText: "Read in chat" })).toBeVisible();
  await editor.press("Enter");
  await expect(alice.locator(".compose.editing [role=alert]")).toBeVisible();
  await expect(editor).toHaveText("It left on Tuesday.");

  for (const page of [customer, alice]) await page.context().close();
});

test("a deleted reply leaves the widget's unread count", async ({ browser }) => {
  const customer = await visitor(browser, server, "/", "Is anyone there?");
  await customer.getByRole("button", { name: "Close chat" }).click();
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Is anyone there?" }).click();
  await answer(alice, "Yes, hello!");
  await answer(alice, "Wrong chat, sorry.");
  const badge = customer.locator(".launcher .badge");
  await expect(badge).toHaveText("2");
  await messageAction(alice, "Wrong chat, sorry.", "Delete");
  await alice.getByRole("button", { name: "Delete message" }).click();
  await expect(badge).toHaveText("1");

  for (const page of [customer, alice]) await page.context().close();
});

test("an operator adds a note that the visitor never sees, and a note draft keeps its tab", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "Can I get a refund?");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Can I get a refund?" }).click();

  await alice.getByRole("radio", { name: "Note" }).check();
  await expect(alice.getByRole("button", { name: "Attach an image" })).toHaveCount(0);
  const box = alice.getByRole("textbox", { name: "Your note" });
  await box.fill("Refund approved by finance");
  await alice.getByRole("button", { name: "Add note" }).click();
  const note = alice.locator(".msg.note", { hasText: "Refund approved by finance" });
  await expect(note).toBeVisible();
  await expect(note.locator(".note-label")).toHaveText("Internal note · You");

  // A note cannot be quoted in a reply, as the visitor would see the quote.
  await note.hover();
  await alice
    .locator(".bubble-row", { has: note })
    .getByRole("button", { name: "Message actions" })
    .click();
  await expect(alice.getByRole("menuitem", { name: "Edit" })).toBeVisible();
  await expect(alice.getByRole("menuitem", { name: "Reply" })).toHaveCount(0);
  await alice.keyboard.press("Escape");

  await alice.getByRole("radio", { name: "Reply" }).check();
  await answer(alice, "Yes, it is on its way.");
  await expect(customer.locator(".msg", { hasText: "Yes, it is on its way." })).toBeVisible();
  await expect(customer.getByText("Refund approved")).toHaveCount(0);

  // A note's draft keeps its tab, so it never comes back as a reply.
  const other = await visitor(browser, server, "/", "Another question");
  await alice.locator(".row", { hasText: "Another question" }).click();
  await expect(alice.getByRole("radio", { name: "Reply" })).toBeChecked();
  await alice.getByRole("radio", { name: "Note" }).check();
  await alice.getByRole("textbox", { name: "Your note" }).fill("Ask Ben about this one");
  await alice.locator(".row", { hasText: "Yes, it is on its way." }).click();
  await expect(alice.getByRole("radio", { name: "Reply" })).toBeChecked();
  // The list shows the draft in place of the last message.
  await alice.locator(".row", { hasText: "Ask Ben about this one" }).click();
  await expect(alice.getByRole("radio", { name: "Note" })).toBeChecked();
  await expect(alice.getByRole("textbox", { name: "Your note" })).toHaveText(
    "Ask Ben about this one",
  );

  // A closed conversation still takes a note, and only a note.
  await alice.getByRole("button", { name: "Close", exact: true }).click();
  await showStatus(alice, "Closed");
  await alice.locator(".row", { hasText: "Ask Ben about this one" }).click();
  await expect(alice.getByText("Reopen it to reply, or add a note.")).toBeVisible();
  await expect(alice.getByRole("radio", { name: "Reply" })).toHaveCount(0);
  await alice.getByRole("button", { name: "Add note" }).click();
  await expect(alice.locator(".msg.note", { hasText: "Ask Ben about this one" })).toBeVisible();
  await expect(other.getByText("Ask Ben")).toHaveCount(0);

  for (const page of [customer, other, alice]) await page.context().close();
});

test("a member saves a reply in Settings, and / inserts it; @ mentions a teammate in a note", async ({
  browser,
}) => {
  await server.createOperator("ben@example.com", { role: "member" });
  const customer = await visitor(browser, server, "/", "How do refunds work?");
  const alice = await signedIn(browser, server, "alice@example.com");

  await openSettings(alice, "Saved replies");
  await alice.getByRole("button", { name: "New saved reply" }).click();
  await alice.getByRole("textbox", { name: "Shortcut" }).fill("refund");
  await alice
    .getByRole("textbox", { name: "Text" })
    .fill("You get a **full refund** within 30 days.");
  await alice.getByRole("button", { name: "Add saved reply" }).click();
  await expect(alice.locator(".item-row", { hasText: "/refund" })).toBeVisible();
  await alice.getByRole("button", { name: "Inbox", exact: true }).click();
  await alice.locator(".row", { hasText: "How do refunds work?" }).click();

  // "/" at the start of a word opens the picker, which finds the reply by its shortcut only.
  const reply = alice.getByRole("textbox", { name: "Your reply" });
  await reply.pressSequentially("Hi! /30");
  const replies = alice.getByRole("listbox", { name: "Saved replies" });
  await expect(replies.getByRole("option")).toHaveCount(0);
  await reply.fill("");
  await reply.pressSequentially("Hi! /fund");
  await expect(replies.getByRole("option")).toHaveText([
    "/refundYou get a full refund within 30 days.",
  ]);
  await reply.press("Escape");
  await expect(replies).toHaveCount(0);
  await reply.fill("");
  await reply.pressSequentially("Hi! /ref");
  await reply.press("Enter");
  await expect(replies).toHaveCount(0);
  // The operator can change the text before it goes.
  await reply.press("End");
  await reply.pressSequentially(" Anything else?");
  await reply.press("Enter");
  await expect(
    customer.locator(".msg", { hasText: "full refund within 30 days. Anything else?" }),
  ).toBeVisible();

  // "@" offers the other teammates in a note, and not in a reply.
  await reply.pressSequentially("@be");
  await expect(alice.getByRole("listbox")).toHaveCount(0);
  await reply.fill("");
  await alice.getByRole("radio", { name: "Note" }).check();
  const note = alice.getByRole("textbox", { name: "Your note" });
  await note.pressSequentially("Can you check this, @be");
  const teammates = alice.getByRole("listbox", { name: "Mention a teammate" });
  await expect(teammates.getByRole("option")).toHaveText(["ben@example.com"]);
  await note.press("Tab");
  await note.pressSequentially("please?");
  const sent = alice.waitForRequest(
    (request) => request.method() === "POST" && request.url().endsWith("/messages"),
  );
  await note.press("Enter");
  await expect(
    alice.locator(".msg.note", { hasText: "Can you check this, @ben@example.com please?" }),
  ).toBeVisible();
  expect((await sent).postDataJSON()).toMatchObject({ note: true, mentions: [expect.any(String)] });
  await expect(customer.getByText("Can you check this")).toHaveCount(0);

  for (const page of [customer, alice]) await page.context().close();
});

test("a visitor's reply by email says so to the team, and from which address", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "Answered from my phone");
  // As the inbound route stores one: the server's own tests post real emails.
  await server.owner.execute(
    `update message set metadata = '{"via":"email","fromAddress":"ada@phone.example"}' where body = 'Answered from my phone'`,
  );
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Answered from my phone" }).click();
  await expect(alice.getByText("Replied by email from ada@phone.example")).toBeVisible();
  await customer.reload();
  await expect(customer.getByText("Answered from my phone")).toBeVisible();
  await expect(customer.getByText(/Replied by email/)).toHaveCount(0);
});
