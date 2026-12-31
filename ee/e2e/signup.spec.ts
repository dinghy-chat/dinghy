// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { subscription } from "../../apps/server/src/db/schema.ts";
import { DAY_MS } from "../../apps/server/src/time.ts";
import type { DinghyApi } from "../../packages/widget/src/shared.ts";
import { openLink } from "../../tests/e2e/links.ts";
import { countNotes, notes } from "../../tests/e2e/notes.ts";
import { openSettings } from "../../tests/e2e/settings.ts";
import { startCloudE2EServer } from "../server/test/e2e-cloud.ts";
import { LARGER_PRICES } from "../server/test/fake-stripe.ts";

type Server = Awaited<ReturnType<typeof startCloudE2EServer>>;

/** The account step: the email only, then the link that comes back to it. */
async function createAccount(
  page: Page,
  server: Server,
  email: string,
  { index = 0, button = "Get started" } = {},
) {
  await page.goto(server.apiOrigin);
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveCount(0);
  await expect(page.getByLabel("Workspace name")).toHaveCount(0);
  await expect(page.getByLabel(/password/i)).toHaveCount(0);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-up link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await openLink(page, await server.linkTo(email, index), button);
}

async function choose(page: Page, question: RegExp, answer: string) {
  await page.getByRole("button", { name: question }).click();
  await page.getByRole("option", { name: answer, exact: true }).click();
}

async function onboard(page: Page, workspaceName: string, first = true) {
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  await page.getByLabel("Your name").fill("Nora");
  await page.getByLabel("Workspace name").fill(workspaceName);
  if (first) {
    await choose(page, /How did you find Dinghy/, "AI assistant");
    await choose(page, /Which AI assistant/, "Claude");
  } else {
    await expect(page.getByRole("button", { name: /How did you find Dinghy/ })).toHaveCount(0);
  }
  // Early signup creates the workspace at once, and with billing on, it goes on to Stripe.
  await page.getByRole("button", { name: /^(Create workspace|Start free trial)$/ }).click();
}

async function signUp(page: Page, server: Server, workspaceName: string) {
  await createAccount(page, server, `nora-${Date.now()}@example.com`);
  await onboard(page, workspaceName);
}

async function signIn(page: Page, server: Server, email: string) {
  await openLink(page, await server.signInLink(email));
}

/** Deletes the signed-in account from the screen it is on, with the link that `index` emails. */
async function deleteAccount(page: Page, server: Server, email: string, index: number) {
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Email me the link" }).click();
  await expect(
    page.getByText(`We sent a confirmation link to ${email}`, { exact: false }),
  ).toBeVisible();
  await openLink(page, await server.linkTo(email, index), "Delete my account");
  await expect(page.getByRole("heading", { name: "Your account was deleted." })).toBeVisible();
}

/** The fake Checkout page's session, and the workspace it pays for. */
async function onCheckout(page: Page, server: Server) {
  const stripe = server.stripe;
  if (stripe === null) throw new Error("Billing is off");
  await expect(page.getByRole("heading", { name: "Fake Checkout" })).toBeVisible();
  expect(page.url().startsWith(`${stripe.billing.apiBase}/pay/`)).toBe(true);
  const sessionId = page.url().split("/").at(-1) ?? "";
  const workspaceId = stripe.sessions.get(sessionId)?.params.get("client_reference_id") ?? "";
  return { sessionId, workspaceId };
}

test.describe("with billing on", () => {
  let server: Server;

  test.beforeAll(async () => {
    server = await startCloudE2EServer({ billing: true });
  });

  test.afterAll(async () => {
    await server.stop();
  });

  test("sign up, start the free trial, and land in the inbox @smoke", async ({ page }) => {
    await signUp(page, server, "Harbor Shop");
    const { sessionId, workspaceId } = await onCheckout(page, server);

    // Stripe sends the browser back before its webhook arrives.
    await page.goto(`${server.apiOrigin}/billing/return?workspace=${workspaceId}`);
    await expect(page.getByText("This takes a few seconds.")).toBeVisible();
    await server.startTrial(sessionId);
    await expect(page.getByRole("heading", { name: "Harbor Shop" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");

    await openSettings(page, "Billing");
    const plan = page.getByRole("region", { name: "Cloud", exact: true });
    await expect(plan).toContainText("14 days left");
    await expect(plan).toContainText("Add a payment method to keep the chat on your site");
    await expect(plan).toContainText("Then 5 GB");
    await expect(page.getByText("0 MB of 1 GB")).toBeVisible();
    await plan.getByRole("button", { name: "Add a payment method" }).click();
    await expect(page.getByRole("heading", { name: "Fake billing portal" })).toBeVisible();

    // The first payment gives the plan's storage and an invoice, also on a page that is open.
    const streaming = page.waitForResponse((response) => response.url().includes("/stream"));
    await page.goto(`${server.apiOrigin}/settings/billing?workspace=${workspaceId}`);
    await streaming;
    await expect(page.getByText("0 MB of 1 GB")).toBeVisible();
    await server.payTrial(workspaceId);
    await expect(page.getByText("0 MB of 5 GB")).toBeVisible();
    await expect(page.getByRole("table")).toContainText("$9");
  });

  test("a trial's last days ask for a payment method, and an ended trial asks to subscribe", async ({
    page,
  }) => {
    await signUp(page, server, "Last Days");
    const { sessionId, workspaceId } = await onCheckout(page, server);
    await server.startTrial(sessionId);
    const endsIn = (days: number) => {
      const end = new Date(Date.now() + days * DAY_MS);
      return server.owner
        .update(subscription)
        .set({ trialEndsAt: end, currentPeriodEnd: end })
        .where(eq(subscription.workspaceId, workspaceId));
    };
    const inbox = `${server.apiOrigin}/?workspace=${workspaceId}`;
    const banner = page.getByRole("status").filter({ hasText: "Your free trial" });

    await endsIn(4);
    const billing = page.waitForResponse((response) => response.url().endsWith("/billing"));
    await page.goto(inbox);
    await billing;
    await expect(page.getByRole("heading", { name: "Last Days" })).toBeVisible();
    await expect(banner).toHaveCount(0);

    await endsIn(2);
    await page.goto(inbox);
    await expect(banner).toContainText("Your free trial ends on");
    await openSettings(page, "Billing");
    await expect(page.getByRole("region", { name: "Cloud", exact: true })).toContainText(
      "2 days left",
    );
    await page.goto(inbox);
    await banner.getByRole("button", { name: "Add a payment method" }).click();
    await expect(page.getByRole("heading", { name: "Fake billing portal" })).toBeVisible();

    await server.endSubscription(workspaceId);
    await server.runLifecycle();
    await page.goto(inbox);
    await expect(banner).toContainText("Your free trial has ended");
    await banner.getByRole("button", { name: "Subscribe" }).click();
    await page.getByRole("button", { name: "Pay on Stripe" }).click();
    expect((await onCheckout(page, server)).workspaceId).toBe(workspaceId);
  });

  test("a pricing link carries the plan through email, checkout and billing", async ({ page }) => {
    const email = `plus-${Date.now()}@example.com`;
    await page.goto(`${server.apiOrigin}/signup?plan=plus&from=pricing`);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-up link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await openLink(page, await server.linkTo(email, 0), "Get started");
    await expect(page.getByRole("radio", { name: /Cloud Plus/ })).toBeChecked();
    const contact = page.getByRole("link", { name: "Contact us" });
    await expect(contact).toHaveAttribute("href", "mailto:hello@dinghy.chat");
    await page.getByRole("radio", { name: /Cloud Business/ }).check();
    await expect(page.getByRole("checkbox", { name: /Email me tomorrow/ })).toHaveCount(0);
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    const question = /How did you find Dinghy/;
    const source = page.getByRole("button", { name: question });
    await expect(source).toHaveText("Select an answer");
    await page.getByLabel("Your name").fill("Nora");
    await page.getByLabel("Workspace name").fill("Big Shop");
    const submit = page.getByRole("button", { name: "Start free trial" });
    await submit.click();
    await expect(page.getByRole("alert")).toHaveText("Choose how you found Dinghy.");
    await expect(source).toBeFocused();
    await source.press("ArrowDown");
    await expect(page.getByRole("option")).toHaveCount(9);
    await page.keyboard.press("r");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await choose(page, /Which subreddit/, "r/selfhosted");
    await choose(page, question, "Ad");
    await expect(page.getByRole("button", { name: /Where did you see the ad/ })).toHaveText(
      "Skip this question",
    );
    await choose(page, question, "Other");
    await page.getByLabel("Tell us more").fill("A meetup");
    await choose(page, question, "Friend or colleague");
    await expect(page.getByLabel("Tell us more")).toHaveCount(0);
    await choose(page, question, "AI assistant");
    await expect(page.getByRole("button", { name: /Which AI assistant/ })).toHaveText(
      "Skip this question",
    );
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(submit).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      await source.click();
      await expect(page.getByRole("listbox")).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("option", { name: "Other", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await page.keyboard.press("Escape");
    }
    const creation = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/v1/operator/workspaces",
    );
    await choose(page, /Which AI assistant/, "Claude");
    await submit.click();
    await page.setViewportSize({ width: 1280, height: 720 });
    const signup = (await creation).postDataJSON();
    expect(signup).not.toHaveProperty("productUpdates");
    expect(signup).toMatchObject({
      signupSource: "pricing",
      discovery: { source: "ai", detail: "Claude" },
      reminderPlan: "business",
    });
    const { sessionId, workspaceId } = await onCheckout(page, server);
    expect(server.stripe?.sessions.get(sessionId)?.params.get("line_items[0][price]")).toBe(
      LARGER_PRICES.business,
    );
    await server.completeCheckout(sessionId);
    await page.goto(`${server.apiOrigin}/?workspace=${workspaceId}`);
    await openSettings(page, "Billing");
    const plan = page.getByRole("region", { name: "Cloud Business" });
    await expect(plan).toContainText("$39");
    await expect(plan.getByRole("link", { name: "Contact us" })).toBeVisible();
    await expect(plan).toContainText("More than 50 teammates or 100 GB?");
    await expect(page.getByText("1 of 50", { exact: true })).toBeVisible();
    await expect(page.getByText("0 MB of 100 GB")).toBeVisible();
    await plan.getByText("Compare Cloud plans").click();
    await expect(plan.getByText("15 teammates · 25 GB of files")).toBeVisible();
    await page.getByRole("link", { name: "Notifications", exact: true }).click();
    const tips = page.getByRole("checkbox", { name: "Extra Dinghy tips" });
    await expect(tips).toBeVisible();
    await expect(tips).not.toBeChecked();
    await tips.click();
    await expect(tips).toBeChecked();
    await page.reload();
    await expect(tips).toBeChecked();
    await tips.click();
    await expect(tips).not.toBeChecked();
  });

  test("a full team shows the owner the next price before asking for another invite", async ({
    page,
  }) => {
    await signUp(page, server, "Full Shop");
    const { sessionId, workspaceId } = await onCheckout(page, server);
    await server.completeCheckout(sessionId);
    for (const name of ["amy", "bob", "cam", "dan"]) {
      const invite = await page.request.post(
        `${server.apiOrigin}/v1/operator/workspaces/${workspaceId}/invites`,
        {
          headers: { origin: server.apiOrigin },
          data: { email: `${name}@example.com`, role: "member" },
        },
      );
      expect(invite.ok()).toBe(true);
    }
    await page.goto(`${server.apiOrigin}/settings/team?workspace=${workspaceId}`);
    await expect(page.getByText(/15 teammates for \$19 a month/)).toBeVisible();
    await page.getByRole("link", { name: "Compare Cloud plans" }).click();
    await expect(page.getByText("15 teammates · 25 GB of files")).toBeVisible();
    await page.getByRole("button", { name: "Change plan" }).click();
    await expect(page.getByRole("heading", { name: "Fake billing portal" })).toBeVisible();
    const portal = server.stripe?.portals.get(page.url().split("/").at(-1) ?? "");
    expect(portal?.get("configuration")).toBe("bpc_plans");
    expect(portal?.get("flow_data[type]")).toBe("subscription_update");
    expect(portal?.get("flow_data[after_completion][type]")).toBe("redirect");
    expect(portal?.get("flow_data[after_completion][redirect][return_url]")).toBe(
      `${server.apiOrigin}/settings/billing?workspace=${workspaceId}`,
    );
    const id = portal?.get("flow_data[subscription_update][subscription]");
    expect(server.stripe?.subscriptions.get(id ?? "")?.metadata.workspace_id).toBe(workspaceId);
  });

  test("an abandoned Checkout leaves the workspace waiting, with a way back to the trial", async ({
    page,
  }) => {
    await signUp(page, server, "Left Behind");
    await onCheckout(page, server);
    await page.goto(server.apiOrigin);
    await expect(page.getByRole("heading", { name: "Start your free trial" })).toBeVisible();
    const steps = page.getByRole("region", { name: "How the free trial works" });
    await expect(steps).toContainText("Your first payment is $9 plus any tax.");
    await page.getByRole("radio", { name: /Cloud Plus/ }).check();
    await expect(steps).toContainText("Your first payment is $19 plus any tax.");
    await page.getByRole("button", { name: "Start free trial" }).click();
    await onCheckout(page, server);
  });

  test("an owner who never paid deletes the workspace from the payment screen, then the account", async ({
    page,
  }) => {
    const email = `nora-${Date.now()}@example.com`;
    await createAccount(page, server, email);
    await onboard(page, "Never Paid");
    await onCheckout(page, server);
    await page.goto(server.apiOrigin);
    await expect(page.getByRole("heading", { name: "Start your free trial" })).toBeVisible();

    await page.getByRole("button", { name: "Delete workspace" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByLabel("Type Never Paid to confirm").fill("Never Paid");
    await dialog.getByRole("button", { name: "Delete the workspace" }).click();

    // With no workspace left, the onboarding is where the account's delete is.
    await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
    await deleteAccount(page, server, email, 1);
  });

  test("an unpaid second workspace keeps a way back to the paid one", async ({ page }) => {
    await signUp(page, server, "Paid Shop");
    const { sessionId } = await onCheckout(page, server);
    await server.startTrial(sessionId);
    await page.goto(server.apiOrigin);
    await expect(page.getByRole("heading", { name: "Paid Shop" })).toBeVisible();

    // The same account starts a second workspace and leaves before paying.
    const second = await page.request.post(`${server.apiOrigin}/v1/operator/workspaces`, {
      headers: { origin: server.apiOrigin },
      data: { name: "Nora", workspaceName: "Unpaid Shop" },
    });
    expect(second.status()).toBe(200);
    const { workspaceId } = (await second.json()) as { workspaceId: string };
    await page.goto(`${server.apiOrigin}/?workspace=${workspaceId}`);
    await expect(page.getByRole("heading", { name: "Activate your workspace" })).toBeVisible();
    await page.getByRole("button", { name: "Open Paid Shop" }).click();
    // With two workspaces, the rail shows a picker instead of one name.
    const picked = page.getByRole("button", { name: /^Workspace:/ });
    await expect(picked).toHaveAccessibleName("Workspace: Paid Shop");
    // The choice is remembered, so a reload does not go back to the payment screen.
    await page.goto(server.apiOrigin);
    await expect(picked).toHaveAccessibleName("Workspace: Paid Shop");
  });
});

test.describe("with no Stripe keys", () => {
  let server: Server;

  test.beforeAll(async () => {
    server = await startCloudE2EServer();
  });

  test.afterAll(async () => {
    await server.stop();
  });

  test("a self-hosted install shows no billing", async ({ page }) => {
    await page.goto(server.apiOrigin);
    await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Create an account" })).toHaveCount(0);
    // A self-hosted server's screens belong to its team, so the logo does not go to dinghy.chat.
    await expect(page.getByRole("link", { name: "Back to dinghy.chat" })).toHaveCount(0);
    expect((await page.request.get(`${server.apiOrigin}/signup`)).status()).toBe(404);
  });

  test("an operator with no workspace is asked for an invite, not onboarded", async ({ page }) => {
    const email = `lone-${Date.now()}@example.com`;
    await server.createOperator(email, { member: false });
    await signIn(page, server, email);
    await expect(
      page.getByText(
        "You are not in a workspace on this server. Ask a workspace's owner for an invite.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
    const create = await page.request.post(`${server.apiOrigin}/v1/operator/workspaces`, {
      headers: { origin: server.apiOrigin },
      data: { name: "Nora", workspaceName: "X" },
    });
    expect(create.status()).toBe(404);
  });

  test("an operator with no workspace can still delete their account", async ({ page }) => {
    const email = `lone-${Date.now()}@example.com`;
    await server.createOperator(email, { member: false });
    await signIn(page, server, email);
    await deleteAccount(page, server, email, 0);
  });
});

test.describe("with early signup and no Stripe keys", () => {
  let server: Server;

  test.beforeAll(async () => {
    server = await startCloudE2EServer({ early: true, welcome: true });
  });

  test.afterAll(async () => {
    await server.stop();
  });

  test("on the cloud, the logo on the account screens goes back to dinghy.chat", async ({
    page,
  }) => {
    for (const path of ["/", "/signup"]) {
      await page.goto(`${server.apiOrigin}${path}`);
      await expect(page.getByRole("link", { name: "Back to dinghy.chat" })).toHaveAttribute(
        "href",
        "https://dinghy.chat",
      );
    }
  });

  test("sign up, land in the inbox with the founder's welcome, reply, and see no install code yet @smoke", async ({
    page,
  }) => {
    const email = `nora-${Date.now()}@example.com`;
    await page.addInitScript(countNotes);
    await page.goto(server.apiOrigin);
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await expect(page.locator(".card .note")).toHaveText(/live chat for your website/);
    await expect(page.getByText(/pay|Stripe/i)).toHaveCount(0);
    await createAccount(page, server, email);
    await expect(page.getByText(/pay|Stripe/i)).toHaveCount(0);
    await onboard(page, "Early Shop");

    await expect(page.getByRole("heading", { name: "Early Shop" })).toBeVisible();
    // A wide screen shows the long line, with the email.
    await expect(page.getByRole("status").locator(".long-text")).toHaveText(
      `Visitor chat is not available yet. We'll email ${email} when you can activate this workspace.`,
    );
    // The welcome chat opens by itself, with no click.
    await expect(page.getByText("Welcome chat with the founder")).toBeVisible();
    await expect(
      page.getByText("Hi, I'm Julien, the founder of Dinghy.", { exact: false }),
    ).toHaveCount(2);
    // The founder is a contact of the workspace, so the panel beside the chat shows them.
    await expect(page.locator(".visitor-panel")).toBeVisible();
    const reply = page.getByRole("textbox", { name: "Your reply" });
    await reply.fill("Thanks, got it!");
    await reply.press("Enter");
    await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
    await expect(page.getByText("Thanks, got it!").last()).toBeVisible();

    // Chat with us pulses until a first click, and opens the same chat in Dinghy's own widget. For
    // the owner, the widget comes with the app, closed, so a campaign can reach them.
    await page.getByRole("button", { name: "Contacts", exact: true }).click();
    const contact = page.getByRole("button", { name: "Chat with us" });
    const widget = page.locator("dinghy-chat");
    const box = widget.getByRole("textbox");
    await expect(contact).toHaveClass(/pulsing/);
    await expect(widget).toHaveCount(1);
    await expect(box).toHaveCount(0);
    await contact.click();
    await expect(contact).not.toHaveClass(/pulsing/);
    await expect(widget.getByText("Hi, I'm Julien, the founder of Dinghy.")).toBeVisible();
    await expect(widget.getByText("Thanks, got it!")).toBeVisible();
    await expect(box).toHaveValue("");
    await expect(page).toHaveURL(/\/contacts/);
    await box.fill("Can I import my old chats?");
    await box.press("Enter");
    await expect(widget.getByText("Can I import my old chats?")).toBeVisible();
    await contact.click();
    await expect(box).toHaveCount(0);
    // The closed widget hears the founder's reply and leaves the sound to the inbox.
    await server.answerSupport("Yes, you can.", { welcome: true });
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { Dinghy: DinghyApi }).Dinghy.state.unread),
      )
      .toBe(1);
    expect(await notes(page)).toBe(0);

    // What the owner wrote in the widget is their reply in the inbox.
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    await page.locator(".row", { hasText: "Julien from Dinghy" }).click();
    await expect(
      page.locator(".stage").getByText("Can I import my old chats?").last(),
    ).toBeVisible();

    await openSettings(page, "Install");
    await expect(
      page.getByText("Visitor chat is not available for this workspace yet.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByText("/widget/loader.js", { exact: false })).toHaveCount(0);
    // The banner is on every page.
    await expect(page.getByRole("status").locator(".long-text")).toBeVisible();
  });

  test("someone without a welcome chat gets a private one, with a dot for a new reply", async ({
    page,
  }) => {
    const email = `omar-${Date.now()}@example.com`;
    await server.createOperator(email);
    await signIn(page, server, email);
    const contact = page.getByRole("button", { name: "Chat with us", exact: true });
    const widget = page.locator("dinghy-chat");
    const box = widget.getByRole("textbox");
    await expect(contact).toHaveClass(/pulsing/);
    await expect(widget).toHaveCount(0);
    await contact.click();
    await expect(box).toBeVisible();
    await expect(widget.getByText("Hi, I'm Julien")).toHaveCount(0);
    await box.fill("Can I import my old chats?");
    await box.press("Enter");
    await expect.poll(() => server.supportVisitors()).toEqual([{ name: email, email }]);
    await contact.click();
    await expect(box).toHaveCount(0);

    // After a reload the widget comes with the app, so a reply shows on the button.
    await page.reload();
    await expect(widget).toHaveCount(1);
    await expect(contact).not.toHaveClass(/pulsing/);
    await server.answerSupport("Yes, from Crisp and Intercom.");
    await page.getByRole("button", { name: "Chat with us, with a new reply" }).click();
    await expect(widget.getByText("Yes, from Crisp and Intercom.")).toBeVisible();
    await expect(contact).toBeVisible();

    // Signing out takes the open chat away from the next person in this browser.
    await page.getByRole("button", { name: "Your account" }).click();
    await page.getByText("Sign out", { exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in to Dinghy" })).toBeVisible();
    await expect(box).toHaveCount(0);
  });

  test("an account that left after the first step finishes onboarding at its next sign-in", async ({
    page,
    context,
  }) => {
    const email = `nora-${Date.now()}@example.com`;
    await createAccount(page, server, email);
    await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
    await context.clearCookies();

    await signIn(page, server, email);
    await onboard(page, "Late Shop");
    await expect(page.getByRole("heading", { name: "Late Shop" })).toBeVisible();
    await expect(page.locator(".row", { hasText: "Julien from Dinghy" })).toBeVisible();
  });

  test("an existing account that signs up again gets a sign-in link to its inbox", async ({
    page,
    context,
  }) => {
    const email = `nora-${Date.now()}@example.com`;
    await createAccount(page, server, email);
    await onboard(page, "First Shop");
    await expect(page.getByRole("heading", { name: "First Shop" })).toBeVisible();
    await context.clearCookies();

    // The welcome came after the workspace. Then the same answer as a new email gets, and the
    // email is the sign-in page's own link.
    await expect.poll(() => server.mail.filter((one) => one.to === email).length).toBe(2);
    await createAccount(page, server, email, { index: 2, button: "Sign in" });
    const sent = server.mail.filter((one) => one.to === email);
    expect(sent.map((one) => one.subject)).toEqual([
      "Finish signing up for Dinghy",
      "First Shop is ready",
      "Your Dinghy sign-in link",
    ]);
    expect(sent[1]?.text.startsWith("Hi Nora,")).toBe(true);
    expect(sent[1]?.text).not.toMatch(/opens soon|coming/i);
    // The widget does not run before the cloud opens, so the welcome does not ask for it.
    expect(sent[1]?.text).not.toContain("widget");
    expect(sent[2]?.text).not.toContain("sign up");
    const picked = page.getByRole("button", { name: /^Workspace:/ });
    await expect(picked).toHaveAccessibleName(/^Workspace: First Shop/);
    // On Dinghy Cloud the switcher starts another workspace, at the signup's second step.
    await picked.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByText("Pause all bots")).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Create a workspace" }).click();
    // With a workspace already, the setup has Cancel, which goes back to it, and no sign-out.
    await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
    // The inbox writes its own address once more before the signup screen replaces it.
    await expect(page).toHaveURL((url) => url.pathname === "/signup");
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(picked).toHaveAccessibleName(/^Workspace: First Shop/);
    await picked.click();
    await page.getByRole("menuitem", { name: "Create a workspace" }).click();
    await onboard(page, "Second Shop", false);
    await expect(page.getByRole("button", { name: /^Workspace: Second Shop/ })).toBeVisible();
  });
});
