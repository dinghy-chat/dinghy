import { expect, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { answer, messageAction, SNIPPET, say, visitor } from "./chat.ts";
import { showStatus } from "./filters.ts";
import { signedIn } from "./links.ts";
import { openSettings } from "./settings.ts";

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

test("a quote and a copied link load their original on an older page", async ({ browser }) => {
  await server.seedConversations(1, "original");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "original message 0" }).click();
  const original = alice.locator(".bubble-row.visitor", { hasText: "original message 0" });
  await messageAction(alice, "original message 0", "Reply");
  const id = await original.getAttribute("id");
  await server.visitorBurst(Array.from({ length: 105 }, (_, index) => `Question ${index}`));
  await expect(alice.locator(".log .msg").last()).toHaveText("Question 104");
  await answer(alice, "Here is the answer");
  await alice.reload();
  const quote = alice.getByRole("button", { name: /Go to the message/ });
  await expect(quote).toBeInViewport();
  await expect(original).toHaveCount(0);
  await quote.click();
  await expect(original).toBeInViewport();
  const link = await alice.context().newPage();
  await link.goto(`${alice.url()}#${id}`);
  await expect(link.locator(`#${id}`)).toBeInViewport();
  await alice.context().close();
});

test("a delayed older page cannot bring back a deleted message", async ({ browser }) => {
  await server.seedConversations(1, "delayed");
  await server.visitorBurst(Array.from({ length: 105 }, (_, index) => `Text ${index}`));
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Text 104" }).click();
  const log = alice.locator(".log");
  await expect(log.locator(".msg")).toHaveCount(100);
  const other = await alice.context().newPage();
  await other.goto(alice.url());
  await expect(other.locator(".log .msg")).toHaveCount(100);
  await other.locator(".log").evaluate((box) => box.scrollTo(0, 0));
  await expect(other.locator(".log .msg")).toHaveCount(106);
  const held = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  await alice.route(/\/messages\?before=\d/, async (route) => {
    const response = await route.fetch();
    captured.resolve();
    await held.promise;
    await route.fulfill({ response });
  });
  await log.evaluate((box) => box.scrollTo(0, 0));
  await captured.promise;
  try {
    await messageAction(other, "delayed message 0", "Delete", ".bubble-row.visitor");
    await other.getByRole("button", { name: "Delete message" }).click();
    await expect(other.locator(".log .msg").first()).toHaveText("Message deleted");
    await server.visitorBurst(["Still here"]);
    await expect(log.locator(".msg").last()).toHaveText("Still here");
    await expect(log.locator(".msg")).toHaveCount(101);
  } finally {
    held.resolve();
  }
  await expect(log.locator(".msg")).toHaveCount(107);
  await expect(log.locator(".msg").first()).toHaveText("Message deleted");
  await alice.context().close();
});

test("a jump to a quoted message goes on when the conversation changes under it", async ({
  browser,
}) => {
  await visitor(browser, server, "/", "The first question");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "The first question" }).click();
  for (let n = 1; n <= 12; n += 1) await answer(alice, `Line ${n}\n\nwith room`);
  await messageAction(alice, "The first question", "Reply");
  await answer(alice, "And once more");
  const original = alice.locator(".bubble-row.visitor", { hasText: "The first question" });
  const quote = alice
    .locator(".bubble-row", { hasText: "And once more" })
    .getByRole("button", { name: /Go to the message/ });
  await expect(original).not.toBeInViewport();

  // As when "Sending" goes from under the reply: the log changes size once the scroll has begun.
  await quote.evaluate((button: HTMLElement) => {
    const log = button.closest<HTMLElement>(".log");
    if (log === null) throw new Error("There is no log");
    log.addEventListener("scroll", () => (log.style.marginBottom = "26px"), { once: true });
    button.click();
  });
  await expect(original).toBeInViewport();

  // Once the operator scrolls away, a change does not bring the message back.
  await alice.locator(".log").hover();
  await alice.mouse.wheel(0, 5000);
  await expect(original).not.toBeInViewport();
  await alice.locator(".log").evaluate((log) => (log.style.marginBottom = "0"));
  await expect(quote).toBeInViewport();
  await expect(original).not.toBeInViewport();
});

test("an operator edits a reply before the visitor sees it, and deletes a message", async ({
  browser,
}) => {
  const customer = await visitor(browser, server, "/", "My card is 4242 4242 4242 4242");
  // The visitor leaves, so the next reply stays unread.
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
  expect(requests).toBeGreaterThanOrEqual(2);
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
  await expect(reply.locator(".quote")).toHaveText("YouOriginal message deleted");
  await expect(customer.locator(".log")).not.toContainText("hunter2");
  await expect(customer.locator(".log")).not.toContainText("Message deleted");
  await expect(customer.locator(".log .msg")).toHaveCount(1);
  const quoted = alice.locator(".bubble-row", { hasText: "Please change it now." });
  await expect(quoted.locator(".quote")).toContainText("Original message deleted");

  for (const page of [customer, alice]) await page.context().close();
});

test("a visitor can read a reply before or during an edit and see the correction", async ({
  browser,
}) => {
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
  await customer.getByRole("button", { name: "Open chat" }).click();
  await expect(alice.locator(".receipt.read")).toBeVisible();
  await editor.press("Enter");
  const reply = customer.locator(".msg:not(.mine)");
  await expect(reply).toHaveText("It left on Tuesday.");
  await expect(editor).toHaveCount(0);

  await messageAction(alice, "It left on Tuesday.", "Edit Already read");
  await expect(editor).toBeFocused();
  await editor.fill("It left on Tuesday morning.");
  await editor.press("Enter");
  await expect(reply).toHaveText("It left on Tuesday morning.");
  await expect(alice.locator(".receipt.read")).toBeVisible();

  for (const page of [customer, alice]) await page.context().close();
});

test("an edit that fails keeps the editor and its text, with the reason", async ({ browser }) => {
  const customer = await visitor(browser, server, "/", "Where is my order?");
  const alice = await signedIn(browser, server, "alice@example.com");
  await alice.locator(".row", { hasText: "Where is my order?" }).click();
  await answer(alice, "It left on Monday.");
  await expect(alice.locator(".receipt.read")).toBeVisible();
  await messageAction(alice, "It left on Monday.", "Edit Already read");
  const editor = alice.getByRole("textbox", { name: "Edit your reply" });
  await expect(editor).toBeFocused();
  await editor.fill("It left on Tuesday.");
  // The server can no longer rule out email delivery once the records expire.
  await server.backdateLatest(31 * 24, 0);
  await editor.press("Enter");
  await expect(alice.locator(".compose.editing [role=alert]")).toBeVisible();
  await expect(alice.locator(".compose.editing [role=alert]")).toHaveText(
    "This reply may have gone out by email, so you can no longer edit it.",
  );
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
  await customer.getByRole("button", { name: /^Open chat/ }).click();
  await expect(customer.locator(".log .msg")).toHaveText(["Is anyone there?", "Yes, hello!"]);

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
  const create = alice.getByRole("dialog", { name: "New saved reply" });
  await create.getByRole("textbox", { name: "Shortcut" }).fill("refund");
  const body = create.getByRole("textbox", { name: "Reply text" });
  await body.pressSequentially("You get a ");
  const bold = create.getByRole("button", { name: /^Bold/ });
  await bold.click();
  await body.pressSequentially("full refund");
  await bold.click();
  await body.pressSequentially(" within 30 days.");
  await expect(body.locator("strong")).toHaveText("full refund");
  await create.getByRole("button", { name: "Add saved reply" }).click();
  await expect(create).toHaveCount(0);
  await expect(alice.locator(".item-row", { hasText: "/refund" })).toBeVisible();
  await alice.getByRole("button", { name: "Inbox", exact: true }).click();
  await alice.locator(".row", { hasText: "How do refunds work?" }).click();

  const reply = alice.getByRole("textbox", { name: "Your reply" });
  const insert = alice.getByRole("button", { name: "Insert a saved reply" });
  await reply.fill("Keep my draft.");
  await insert.click();
  const search = alice.getByRole("combobox", { name: "Search saved replies and help articles" });
  await search.fill("30 days");
  await expect(alice.getByRole("option", { name: /refund/ })).toBeVisible();
  await search.press("Escape");
  await expect(reply).toBeFocused();
  await expect(reply).toHaveText("Keep my draft.");
  await reply.fill("");
  await insert.click();
  await search.press("Enter");
  await expect(reply).toHaveText("You get a full refund within 30 days.");
  await reply.fill("");
  // "/" at the start of a word finds the reply by its shortcut only.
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
  await reply.press("End");
  await reply.pressSequentially(" Anything else?");
  await reply.press("Enter");
  await expect(
    customer.locator(".msg", { hasText: "full refund within 30 days. Anything else?" }),
  ).toBeVisible();

  await messageAction(alice, "Anything else?", "Save as reply");
  const draft = alice.getByRole("dialog", { name: "New saved reply" });
  await expect(draft.getByRole("textbox", { name: "Reply text" })).toHaveText(
    "Hi! You get a full refund within 30 days. Anything else?",
  );
  await draft.getByText("Message preview").click();
  await expect(draft.locator(".saved-reply-preview strong")).toHaveText("full refund");
  await expect(draft.getByRole("button", { name: "Share with team" })).toBeDisabled();
  await draft.getByRole("button", { name: "Cancel" }).click();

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

test("the saved reply editor keeps formatting, search and cancellation on a small screen", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "alice@example.com");
  await openSettings(page, "Saved replies");
  await page.setViewportSize({ width: 360, height: 640 });
  const open = page.getByRole("button", { name: "New saved reply" });
  await open.click();
  const dialog = page.getByRole("dialog");
  const shortcut = dialog.getByRole("textbox", { name: "Shortcut" });
  await expect(shortcut).toBeFocused();
  await shortcut.fill("shipping");
  const body = dialog.getByRole("textbox", { name: "Reply text" });
  await body.pressSequentially("Track it");
  await body.press("Enter");
  await body.pressSequentially("Details");
  await expect(dialog).toBeVisible();
  for (const _ of "Details") await body.press("Shift+ArrowLeft");
  await dialog.getByRole("button", { name: /^Link/ }).click();
  const address = dialog.getByRole("textbox", { name: "Link address" });
  await address.fill("example.com/shipping");
  await expect(dialog.getByRole("button", { name: "Add saved reply" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Save link" }).click();
  await expect(body.locator('a[href="https://example.com/shipping"]')).toHaveText("Details");
  await expect(dialog.getByRole("button", { name: "Add saved reply" })).toBeInViewport({
    ratio: 1,
  });
  expect(
    await dialog.locator(".dialog-fields").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await dialog.getByRole("button", { name: "Add saved reply" }).click();
  await expect(dialog).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "Search shortcuts and reply text" });
  await expect(search).toHaveAttribute("placeholder", "Search saved replies");
  await search.fill("unknown-shortcut");
  await expect(page.getByText("No saved replies match your search.")).toBeVisible();
  await open.click();
  await shortcut.fill("delivery");
  await body.pressSequentially("Arrives tomorrow");
  await dialog.getByRole("button", { name: "Add saved reply" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(search).toHaveValue("");
  await expect(page.getByRole("button", { name: "Edit /delivery" })).toBeVisible();
  await search.fill("Track it");
  const edit = page.getByRole("button", { name: "Edit /shipping" });
  await edit.click();
  await expect(body.locator("a")).toHaveText("Details");
  await expect(body.locator("br")).toHaveCount(1);
  await shortcut.fill("discard");
  await body.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(shortcut).toHaveValue("shipping");
  await shortcut.fill("tracking");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(search).toHaveValue("Track it");
  await search.fill("/tracking");
  const remove = page.getByRole("button", { name: "Delete /tracking" });
  await expect(remove.locator("svg")).toBeVisible();
  await remove.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(remove).toBeVisible();
  await remove.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(remove).toHaveCount(0);
  await page.context().close();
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
