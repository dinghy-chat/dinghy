import { type Browser, expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { signedIn, signInOn } from "./links.ts";
import { picture } from "./screenshots.ts";
import { openSettings, settingsList } from "./settings.ts";

const tag = (attributes = "") =>
  `<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" ${attributes} async></script>`;
const page = (attributes = "") => ({
  html: `<!doctype html><title>Host</title><h1>Host</h1>${tag(attributes)}`,
});

// What a new workspace saves, so each test starts from it.
const DEFAULTS = {
  primary: null,
  accent: null,
  position: "right",
  theme: "auto",
  launcher: "bubble",
  radius: 16,
  emailAsk: "after_first",
  sound: true,
  transcript: true,
  headerFaces: "online",
  headerFaceCount: 3,
  headerDot: true,
  headerStatus: "presence",
  language: "visitor",
} as const;

let server: Awaited<ReturnType<typeof startE2EServer>>;

test.beforeAll(async () => {
  server = await startE2EServer(
    {
      "/plain": page(),
      "/tagged": page('data-accent="#ff0000" data-position="right" data-launcher="boat"'),
      "/spanish": page('data-locale="es"'),
    },
    { emailAvailable: true },
  );
  await server.createOperator("owner@example.com");
  await server.createOperator("maya@example.com", { role: "member" });
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async () => {
  await server.setWidgetSettings(DEFAULTS);
  await server.setBusinessHours(null);
});

const OFFICE_DAY: [string, string][] = [["09:00", "17:00"]];
const PARIS_OFFICE = {
  timeZone: "Europe/Paris",
  week: {
    mon: OFFICE_DAY,
    tue: OFFICE_DAY,
    wed: OFFICE_DAY,
    thu: OFFICE_DAY,
    fri: OFFICE_DAY,
    sat: [],
    sun: [],
  },
};

/** A new visitor's page, in a context of its own, so no answer comes from the cache. */
async function visit(browser: Browser, path = "/plain", options = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const visitor = await context.newPage();
  await visitor.goto(`${server.hostOrigin}${path}`);
  return visitor;
}

const launcher = (visitor: Page) => visitor.getByRole("button", { name: "Open chat" });
const hostStyle = (visitor: Page, name: string) =>
  visitor.locator("dinghy-chat").evaluate((host, property) => {
    return (host as HTMLElement).style.getPropertyValue(property);
  }, name);
/** The panel's paper, under its header's color: the last stop of its background's gradient. */
const paper = (visitor: Page) =>
  visitor.locator(".panel").evaluate((element) =>
    getComputedStyle(element)
      .backgroundImage.match(/rgb\([^)]*\)/g)
      ?.at(-1),
  );

test("the loader draws the launcher with the saved look", async ({ browser }) => {
  await server.setWidgetSettings({
    launcher: "bubble",
    accent: "#1f6bff",
    position: "left",
    radius: 4,
  });
  const visitor = await visit(browser);
  await expect(launcher(visitor)).toHaveClass("launcher bubble");
  expect(await hostStyle(visitor, "--d-accent")).toBe("#1f6bff");
  expect(await hostStyle(visitor, "--d-radius")).toBe("4px");
  await expect(visitor.locator("dinghy-chat")).toHaveAttribute("data-side", "left");
  await visitor.context().close();
});

test("the loader draws a square with the saved corners, and a label with the chat's title", async ({
  browser,
}) => {
  await server.setWidgetSettings({ launcher: "square", radius: 4 });
  const square = await visit(browser);
  await expect(launcher(square)).toHaveClass("launcher square");
  expect(await launcher(square).evaluate((button) => getComputedStyle(button).borderRadius)).toBe(
    "4px",
  );
  await square.context().close();

  // The title is text, never markup.
  await server.setWidgetSettings({ launcher: "label", title: "<i>Ask</i> us" });
  const label = await visit(browser);
  await expect(launcher(label)).toHaveClass("launcher label");
  await expect(launcher(label).locator("svg")).toBeVisible();
  await expect(launcher(label).locator("b")).toHaveText("<i>Ask</i> us");
  await label.context().close();

  // With no saved title, the label shows the chat's own.
  await server.setWidgetSettings({ title: null });
  const fallback = await visit(browser);
  await expect(launcher(fallback).locator("b")).toHaveText("Chat with us");
  await fallback.context().close();
});

test("the tag's attributes win over the saved look", async ({ browser }) => {
  await server.setWidgetSettings({ launcher: "bubble", accent: "#1f6bff", position: "left" });
  const visitor = await visit(browser, "/tagged");
  await expect(launcher(visitor)).toHaveClass("launcher boat");
  expect(await hostStyle(visitor, "--d-accent")).toBe("#ff0000");
  await expect(visitor.locator("dinghy-chat")).toHaveAttribute("data-side", "right");
  await visitor.context().close();
});

test("with no answer, the launcher draws from the tag and the defaults", async ({ browser }) => {
  await server.setWidgetSettings({ launcher: "bubble" });
  const context = await browser.newContext();
  const visitor = await context.newPage();
  await visitor.route("**/appearance", (route) => route.abort());
  await visitor.goto(`${server.hostOrigin}/plain`);
  await expect(launcher(visitor)).toHaveClass("launcher bubble");
  await launcher(visitor).click();
  await expect(visitor.locator(".head b")).toHaveText("Chat with us");
  await context.close();
});

test("a workspace whose widget is off draws nothing", async ({ browser }) => {
  const context = await browser.newContext();
  const visitor = await context.newPage();
  await visitor.route("**/appearance", (route) =>
    route.fulfill({
      status: 404,
      headers: { "access-control-allow-origin": "*" },
      json: { error: { code: "not_found", message: "This does not exist." } },
    }),
  );
  const answered = visitor.waitForResponse((response) => response.url().endsWith("/appearance"));
  await visitor.goto(`${server.hostOrigin}/plain`);
  await answered;
  await visitor.waitForTimeout(200);
  await expect(visitor.locator("dinghy-chat")).toHaveCount(0);
  await context.close();
});

test.describe("the theme", () => {
  const PAPER_DARK = "rgb(20, 38, 59)";
  const PAPER_LIGHT = "rgb(255, 255, 255)";

  test("dark gives the chat its dark colors on a light device", async ({ browser }) => {
    await server.setWidgetSettings({ theme: "dark" });
    const visitor = await visit(browser, "/plain", { colorScheme: "light" });
    await launcher(visitor).click();
    await expect(visitor.locator("dinghy-chat")).toHaveAttribute("data-theme", "dark");
    expect(await paper(visitor)).toBe(PAPER_DARK);
    await visitor.context().close();
  });

  test("auto follows the device, and light stays light on a dark one", async ({ browser }) => {
    const dark = await visit(browser, "/plain", { colorScheme: "dark" });
    await launcher(dark).click();
    expect(await paper(dark)).toBe(PAPER_DARK);
    await dark.context().close();

    await server.setWidgetSettings({ theme: "light" });
    const light = await visit(browser, "/plain", { colorScheme: "dark" });
    await launcher(light).click();
    expect(await paper(light)).toBe(PAPER_LIGHT);
    await light.context().close();
  });
});

test("the optional email prompt lets a visitor keep typing their next message", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "after_first" });
  const page = await visit(browser);
  await launcher(page).click();
  const input = page.getByRole("textbox", { name: "Your message" });
  await input.fill("First message");
  await input.press("Enter");
  await expect(page.getByRole("textbox", { name: "Your email" })).toBeVisible();
  await expect(input).toBeFocused();
  await page.keyboard.type("Second draft");
  await expect(input).toHaveValue("Second draft");
  await page.context().close();
});

test("before the first message, the email takes the message box's place until it is given", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "before_first" });
  const visitor = await visit(browser);
  await launcher(visitor).click();
  const email = visitor.getByRole("textbox", { name: "Your email" });
  await expect(email).toBeVisible();
  await expect(visitor.getByText("Leave your email so we can reply")).toBeVisible();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toHaveCount(0);
  await email.fill("visitor@example.com");
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByRole("log").getByRole("status")).toHaveText(
    "We'll email replies to visitor@example.com",
  );
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expect(email).toHaveCount(0);
  // The server holds the email, so the next page, where the chat stays open, does not ask again.
  await visitor.reload();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expect(email).toHaveCount(0);
  await visitor.context().close();
});

test("when the team never emails replies, the chat asks for the email and promises none", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "before_first" });
  await server.setReplyEmailDelay(0);
  const visitor = await visit(browser);
  await launcher(visitor).click();
  await expect(visitor.getByRole("status").first()).toHaveText("Away, we reply here");
  await expect(visitor.getByText("Leave your email so we can reach you.")).toBeVisible();
  await expect(visitor.getByText(/replies by email|so we can reply/)).toHaveCount(0);
  await picture(visitor, "email-never");
  await visitor.getByRole("textbox", { name: "Your email" }).fill("visitor@example.com");
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByRole("log").getByRole("status")).toHaveText(
    "Email saved: visitor@example.com",
  );
  await server.setReplyEmailDelay(5);
  await visitor.context().close();
});

test("outside business hours, the header says when the team is back and asks for the email first", async ({
  browser,
}) => {
  await server.setBusinessHours(PARIS_OFFICE);
  // Monday 21:00 in Paris, for a visitor in New York.
  const context = await browser.newContext({ timezoneId: "America/New_York" });
  const visitor = await context.newPage();
  await visitor.clock.setFixedTime(new Date("2026-11-16T20:00:00Z"));
  await visitor.goto(`${server.hostOrigin}/plain`);
  await launcher(visitor).click();
  await expect(visitor.getByRole("status").first()).toHaveText("Away, we reply here and by email");
  // Tuesday 09:00 in Paris is 03:00 in New York.
  await expect(visitor.getByText("We're back Tuesday at 3:00 AM")).toBeVisible();
  // The email setting says after the first message, and outside hours it comes first.
  await expect(visitor.getByText("Leave your email so we can reply")).toBeVisible();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toHaveCount(0);
  await context.close();
});

const SLOW_SEND_MS = 300;

test("outside business hours, a visitor who already chatted gets the email form after the messages", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "off" });
  await server.setBusinessHours(PARIS_OFFICE);
  const visitor = await (await browser.newContext()).newPage();
  // Monday 11:00 in Paris: open, and with emails off nothing asks for one.
  await visitor.clock.setFixedTime(new Date("2026-11-16T10:00:00Z"));
  await visitor.goto(`${server.hostOrigin}/plain`);
  await launcher(visitor).click();
  const box = visitor.getByRole("textbox", { name: "Your message" });
  // A slow send, as on a busy machine.
  await visitor.route("**/messages", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_SEND_MS));
    await route.continue();
  });
  await box.fill("Hello");
  await box.press("Enter");
  await expect(visitor.getByText("Hello")).toBeVisible();
  // The line shows before the server has it, and a reload during the send would abort it.
  await expect(visitor.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(visitor.getByRole("textbox", { name: "Your email" })).toHaveCount(0);
  // Monday 21:00 in Paris, on the next page, where the chat stays open.
  await visitor.clock.setFixedTime(new Date("2026-11-16T20:00:00Z"));
  await visitor.reload();
  await expect(visitor.getByRole("textbox", { name: "Your email" })).toBeVisible();
  await expect(box).toBeVisible();
  await visitor.context().close();
});

test("an owner turns on business hours in Settings, and the widget follows", async ({
  browser,
}) => {
  const context = await browser.newContext({ timezoneId: "UTC" });
  const owner = await context.newPage();
  await signInOn(owner, server, "owner@example.com");
  await openSettings(owner, "Business hours");
  // Before a first save: the browser's zone, and weekdays from 9 to 5.
  const zone = owner.getByRole("combobox", { name: "Time zone", exact: true });
  await expect(zone).toHaveValue("UTC");
  await zone.fill("Lisbon");
  await zone.press("Enter");
  await expect(zone).toHaveValue("Europe/Lisbon");
  await zone.fill("utc");
  await zone.press("Enter");
  await expect(zone).toHaveValue("UTC");
  await expect(owner.getByLabel("Monday opens at", { exact: true })).toHaveValue("09:00");
  await expect(owner.getByLabel("Saturday opens at", { exact: true })).toHaveCount(0);
  // A break splits the day, and a day closed by its switch opens again with the same hours.
  await owner.getByRole("button", { name: "Add a break on Monday" }).click();
  await expect(owner.getByLabel("Monday closes at", { exact: true }).first()).toHaveValue("12:00");
  await expect(owner.getByLabel("Monday opens at", { exact: true }).nth(1)).toHaveValue("13:00");
  await owner.getByRole("checkbox", { name: "Open on Monday" }).uncheck();
  await expect(owner.getByLabel("Monday opens at", { exact: true })).toHaveCount(0);
  await owner.getByRole("checkbox", { name: "Open on Monday" }).check();
  await expect(owner.getByLabel("Monday opens at", { exact: true }).nth(1)).toHaveValue("13:00");
  await owner.getByRole("checkbox", { name: "Use business hours" }).check();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    owner.getByText("Saved. New pages of your site follow these hours within 5 minutes."),
  ).toBeVisible();

  const visitorContext = await browser.newContext({ timezoneId: "UTC" });
  const visitor = await visitorContext.newPage();
  // A Saturday.
  await visitor.clock.setFixedTime(new Date("2026-11-21T12:00:00Z"));
  await visitor.goto(`${server.hostOrigin}/plain`);
  await launcher(visitor).click();
  await expect(visitor.getByText("We're back Monday at 9:00 AM")).toBeVisible();
  await visitorContext.close();
  await context.close();
});

test("weekly hours stay visible while editing a closing time", async ({ browser }) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Business hours");
  await owner.getByRole("checkbox", { name: "Use business hours" }).check();
  const closes = owner.getByLabel("Monday closes at", { exact: true });
  // A 24-hour clock passes through 02:00 when typing 23 over 17. This hides the preview.
  await closes.fill("02:00");
  await expect(owner.getByRole("heading", { name: "Next opening" })).toBeHidden();
  await closes.fill("23:00");
  await expect(owner.getByRole("heading", { name: "Next opening" })).toBeVisible();
  await expect(closes).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Unsaved changes")).toBeHidden();
  await owner.reload();
  await expect(closes).toHaveValue("23:00");
  await owner.context().close();
});

test("business hours show one tooltip for the hovered or focused day action", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Business hours");
  const add = owner.getByRole("button", { name: "Add a break on Tuesday" });
  const copy = owner.getByRole("button", { name: "Copy Tuesday to every day" });
  const tip = owner.locator(".tooltip");
  await add.hover();
  await expect(tip).toHaveText("Add a break on Tuesday");
  await expect(owner.locator(".day-actions .tip-text")).toHaveCount(0);
  await copy.hover();
  await expect(tip).toHaveText("Copy Tuesday to every day");
  await owner.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await add.focus();
  await owner.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await expect(tip).toHaveText("Copy Tuesday to every day");
  await owner.context().close();
});

test("business hours use the shared clock for each range and the calendar for holidays", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Business hours");
  const opens = owner.getByLabel("Monday opens at", { exact: true });
  const button = owner.getByRole("button", { name: "Monday opens at · Open picker" });
  const popup = owner.getByRole("dialog");
  await button.click();
  await popup.getByRole("group", { name: "Hours" }).getByText("08").click();
  await popup.getByRole("group", { name: "Minutes" }).getByText("37").click();
  await expect(opens).toHaveValue("09:00");
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(opens).toHaveValue("08:37");
  await expect(button).toBeFocused();
  await owner.getByRole("button", { name: "Add a break on Monday" }).click();
  await owner.setViewportSize({ width: 375, height: 812 });
  const closes = owner.getByRole("button", { name: "Monday closes at · Open picker" }).last();
  await closes.click();
  await expect(popup).toBeInViewport({ ratio: 1 });
  await owner.keyboard.press("ArrowDown");
  await owner.keyboard.press("Escape");
  await expect(owner.getByLabel("Monday closes at", { exact: true }).last()).toHaveValue("17:00");
  await closes.click();
  await popup.getByRole("group", { name: "Hours" }).getByText("00").click();
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(owner.getByLabel("Monday closes at", { exact: true }).last()).toHaveValue("00:00");
  const holiday = owner.getByLabel("Holiday closures", { exact: true });
  await holiday.fill("2028-02-28");
  await owner.getByRole("button", { name: "Holiday closures · Open picker" }).click();
  await popup.getByRole("button", { name: /February 29/ }).click();
  await expect(holiday).toHaveValue("2028-02-29");
  await owner.getByRole("button", { name: "Add date" }).click();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    owner.getByText("Saved. New pages of your site follow these hours within 5 minutes."),
  ).toBeVisible();
  await owner.reload();
  await expect(opens.first()).toHaveValue("08:37");
  await expect(owner.getByLabel("Monday closes at", { exact: true }).last()).toHaveValue("00:00");
  await expect(owner.getByRole("button", { name: "Remove 2028-02-29" })).toBeVisible();
  await owner.context().close();
});

test("business hours keep a draft, copy a day and save holiday closures before leaving", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Business hours");
  const team = settingsList(owner).getByRole("link", { name: "Team" });
  const dialog = owner.getByRole("alertdialog");
  await owner.getByRole("checkbox", { name: "Use business hours" }).check();
  await owner.getByRole("button", { name: "Copy Monday to every day" }).click();
  await expect(owner.getByLabel("Sunday opens at", { exact: true })).toHaveValue("09:00");
  await team.click();
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(owner.getByLabel("Sunday opens at", { exact: true })).toHaveValue("09:00");
  await owner.getByLabel("Holiday closures", { exact: true }).fill("2026-12-25");
  await owner.getByRole("button", { name: "Add date" }).click();
  await expect(owner.getByText(/^Workspace ·/)).toBeVisible();
  await expect(owner.getByText(/^Visitor ·/)).toBeVisible();
  await team.click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner).toHaveURL(/settings\/team/);
  const business = settingsList(owner).getByRole("link", { name: "Business hours" });
  await business.click();
  await owner.getByRole("button", { name: "Remove 2026-12-25" }).click();
  await team.click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await business.click();
  await expect(owner.getByRole("button", { name: "Remove 2026-12-25" })).toBeVisible();
  await owner.context().close();
});

test("a French browser gets the chat in French, and the server learns its language", async ({
  browser,
}) => {
  const visitor = await visit(browser, "/plain", { locale: "fr-FR" });
  await launcher(visitor).click();
  await expect(visitor.getByText("Discutez avec nous")).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Fermer le chat" })).toBeVisible();
  const box = visitor.getByRole("textbox", { name: "Votre message" });
  await expect(box).toHaveAttribute("placeholder", "Écrivez un message...");
  const report = visitor.waitForRequest((request) => request.url().endsWith("/context"));
  await box.fill("Bonjour");
  await box.press("Enter");
  expect((await report).postDataJSON()).toEqual({ locale: "fr" });
  // The loader names the launcher in English, and the chat names it in French once it runs.
  await visitor.getByRole("button", { name: "Fermer le chat" }).click();
  await expect(visitor.getByRole("button", { name: "Ouvrir le chat" })).toBeVisible();
  await visitor.context().close();
});

test("on a small phone, the header shows the whole away text", async ({ browser }) => {
  const visitor = await visit(browser, "/plain", {
    locale: "pt-BR",
    viewport: { width: 320, height: 640 },
  });
  await visitor.route("**/presence", (route) =>
    route.fulfill({
      json: { online: false, members: [], canEmail: true, emailReplies: true, replySeconds: null },
    }),
  );
  await launcher(visitor).click();
  const status = visitor.locator(".scene").getByRole("status");
  await expect(status).toHaveText("Estamos ausentes. Respondemos por aqui e por e-mail");
  await picture(visitor, "header-portuguese");
  const isCut = await status.evaluate(
    (line) => line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight,
  );
  expect(isCut).toBe(false);
  await visitor.context().close();
});

test("a returning French visitor's language reaches the server only once the French texts load", async ({
  browser,
}) => {
  const visitor = await visit(browser, "/plain", { locale: "fr-FR" });
  await launcher(visitor).click();
  const box = visitor.getByRole("textbox", { name: "Votre message" });
  const firstReport = visitor.waitForRequest((request) => request.url().endsWith("/context"));
  await box.fill("Bonjour");
  await box.press("Enter");
  await firstReport;
  // The next page loads its French texts slowly, and its report must not say English first.
  await visitor.route("**/fr.json", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const reports: unknown[] = [];
  visitor.on("request", (request) => {
    if (request.url().endsWith("/context")) reports.push(request.postDataJSON());
  });
  const report = visitor.waitForRequest((request) => request.url().endsWith("/context"));
  await visitor.reload();
  await report;
  await expect(visitor.getByRole("textbox", { name: "Votre message" })).toBeVisible();
  expect(reports).toEqual([{ locale: "fr" }]);
  await visitor.context().close();
});

test("the tag's data-locale wins over the browser's language, and a fixed one over both", async ({
  browser,
}) => {
  const spanish = await visit(browser, "/spanish", { locale: "fr-FR" });
  await launcher(spanish).click();
  await expect(spanish.getByRole("textbox", { name: "Tu mensaje" })).toBeVisible();
  await spanish.context().close();
  await server.setWidgetSettings({ language: "en" });
  const english = await visit(browser, "/plain", { locale: "fr-FR" });
  await launcher(english).click();
  await expect(english.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await english.context().close();
});

test("before the first message, a failed save keeps the email form and its error", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "before_first" });
  const visitor = await visit(browser);
  // The first save makes the visitor, and then the server refuses the email.
  await visitor.route("**/me", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const refused = await route.fetch({ postData: JSON.stringify({ email: "not an email" }) });
    await route.fulfill({ response: refused });
  });
  await launcher(visitor).click();
  // By its type, as an error takes the label's place.
  const email = visitor.locator("input[type=email]");
  await email.fill("visitor@example.com");
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByText("Enter a valid email.")).toBeVisible();
  await expect(email).toBeVisible();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toHaveCount(0);

  // A lost answer keeps it too, and the next save opens the message box.
  await visitor.unroute("**/me");
  await visitor.route("**/me", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByText("Not saved. Try again.")).toBeVisible();
  await expect(email).toBeVisible();
  await visitor.unroute("**/me");
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toBeVisible();
  await expect(email).toHaveCount(0);
  await visitor.context().close();
});

test("before the first message, a visitor with a token waits for the server, and asks if it fails", async ({
  browser,
}) => {
  await server.setWidgetSettings({ emailAsk: "before_first" });
  const visitor = await visit(browser);
  // A refused save leaves a token and no email.
  await visitor.route("**/me", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const refused = await route.fetch({ postData: JSON.stringify({ email: "not an email" }) });
    await route.fulfill({ response: refused });
  });
  await launcher(visitor).click();
  await visitor.locator("input[type=email]").fill("visitor@example.com");
  await visitor.getByRole("button", { name: "Save" }).click();
  await expect(visitor.getByText("Enter a valid email.")).toBeVisible();

  // On the next page, the server's answer about the email is held back.
  await visitor.unroute("**/me");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await visitor.route("**/me", async (route) => {
    await held;
    await route.abort();
  });
  await visitor.reload();
  // A reload reopens the chat only once the server answers, so the visitor opens it.
  await launcher(visitor).click();
  await expect(visitor.getByRole("region", { name: "Chat with us" })).toBeVisible();
  await expect(visitor.locator("input[type=email]")).toHaveCount(0);
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toHaveCount(0);
  // With no answer, it asks for the email, and still not for a message.
  release();
  await expect(visitor.locator("input[type=email]")).toBeVisible();
  await expect(visitor.getByRole("textbox", { name: "Your message" })).toHaveCount(0);
  await visitor.context().close();
});

test("a returning visitor's unread count shows on the launcher, even before the look arrives", async ({
  browser,
}) => {
  const visitor = await visit(browser);
  await launcher(visitor).click();
  const message = visitor.getByRole("textbox", { name: "Your message" });
  await message.fill("Anyone there?");
  await message.press("Enter");
  await expect(visitor.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await visitor.keyboard.press("Escape");
  await server.reply("We are here.");

  // The look waits until the chat knows the count.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await visitor.route("**/appearance", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await visitor.reload();
  await expect
    .poll(() =>
      visitor.evaluate(
        () => (globalThis as { Dinghy?: { state: { unread: number } } }).Dinghy?.state.unread,
      ),
    )
    .toBe(1);
  release();
  await expect(visitor.getByRole("button", { name: "Open chat (1)" })).toBeVisible();
  await visitor.context().close();
});

test("the chat always shows the Live chat by Dinghy line, as a plain link", async ({ browser }) => {
  const visitor = await visit(browser);
  await launcher(visitor).click();
  const line = visitor.getByRole("link", { name: "Live chat by Dinghy" });
  await expect(line).toHaveAttribute("href", "https://dinghy.chat");
  await expect(line).toHaveAttribute("rel", "noopener");
  await visitor.context().close();
});

test("Appearance keeps the chat button in view and previews colors before saving", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await owner.setViewportSize({ width: 1440, height: 720 });
  await openSettings(owner, "Appearance");
  const stage = owner.locator(".preview-stage");
  const launcher = stage.locator(".launcher");
  const controls = owner.locator(".appearance-controls");
  const status = controls.getByRole("group", { name: "Team availability" });
  const theme = controls.getByRole("group", { name: "Show the chat on a light or dark device" });
  await expect(status).toBeVisible();
  expect((await status.boundingBox())?.y).toBe((await theme.boundingBox())?.y);
  await expect(launcher).toBeInViewport({ ratio: 1 });
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(launcher).toBeInViewport({ ratio: 1 });
  await owner.setViewportSize({ width: 1440, height: 720 });
  const form = owner.locator(".widget-form");
  const trigger = form.getByRole("button", { name: "Accent color", exact: true });
  await trigger.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await expect(stage.locator(".head")).toBeInViewport({ ratio: 1 });
  await expect(launcher).toBeInViewport({ ratio: 1 });
  await trigger.click();
  const picker = owner.getByRole("dialog", { name: "Accent color" });
  await picker.getByRole("button", { name: "#1f6bff" }).click();
  await expect(launcher).toHaveCSS("background-color", "rgb(31, 107, 255)");
  const code = form.getByRole("textbox", { name: "Accent color as a hex code" });
  await expect(code).toHaveValue("#1f6bff");
  await picker.locator(".color-plane").click();
  await expect(code).not.toHaveValue("#1f6bff");
  await picker.getByRole("slider", { name: "Saturation" }).press("Home");
  await picker.getByRole("slider", { name: "Brightness" }).press("End");
  await expect(code).toHaveValue("#ffffff");
  await picker.getByRole("slider", { name: "Saturation" }).press("End");
  await expect(code).not.toHaveValue("#ffffff");
  await picker.getByRole("button", { name: "Done" }).click();
  await expect(trigger).toBeFocused();
  await form.getByRole("radio", { name: "Label" }).check();
  await expect(stage.locator(".launcher.label")).toBeInViewport({ ratio: 1 });
  await form.getByRole("radio", { name: "Boat" }).check();
  await expect(stage.locator(".launcher.boat")).toBeInViewport({ ratio: 1 });
  await owner.context().close();
});

test("an owner changes the color, theme and launcher in Appearance, and the site shows them", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const owner = await context.newPage();
  await signInOn(owner, server, "owner@example.com");
  await openSettings(owner, "Appearance");
  const form = owner.locator(".widget-form");
  const save = form.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();

  await form.getByRole("textbox", { name: "Accent color as a hex code" }).fill("#1f6bff");
  // An auto theme shows the visitor's device, which the operator picks.
  const device = owner.getByRole("group", { name: "Show the chat on a light or dark device" });
  await device.getByRole("radio", { name: "Dark" }).check();
  await expect(owner.locator(".preview-stage [data-theme]")).toHaveAttribute("data-theme", "dark");
  await form.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Light" }).check();
  await expect(device).toHaveCount(0);
  await expect(owner.locator(".preview-stage [data-theme]")).toHaveAttribute("data-theme", "light");
  await form.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Dark" }).check();
  await form.getByRole("radio", { name: "Label" }).check();
  // The preview changes before the save, and shows the open chat and its button together.
  const preview = owner.locator(".preview-stage [data-theme]");
  await expect(preview.locator(".panel")).toBeVisible();
  await expect(preview.locator(".launcher.label")).toContainText("Chat with us");
  await save.click();
  await expect(
    owner.getByText("Saved. New pages of your site show this within 5 minutes."),
  ).toBeVisible();
  await expect(save).toBeDisabled();

  const visitor = await visit(browser);
  await expect(launcher(visitor)).toHaveClass("launcher label");
  expect(await hostStyle(visitor, "--d-accent")).toBe("#1f6bff");
  await launcher(visitor).click();
  await expect(visitor.locator("dinghy-chat")).toHaveAttribute("data-theme", "dark");
  await visitor.context().close();
  await context.close();
});

test("an owner sets the widget's language in Appearance, and the preview and the site follow", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const owner = await context.newPage();
  await signInOn(owner, server, "owner@example.com");
  await openSettings(owner, "Appearance");
  await owner.getByRole("button", { name: "Language Visitor's language" }).click();
  await owner.getByRole("option", { name: "Spanish" }).click();
  const preview = owner.locator(".preview-stage [data-theme]");
  await expect(preview.getByRole("button", { name: "Enviar" })).toBeVisible();
  await owner.locator(".widget-form").getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    owner.getByText("Saved. New pages of your site show this within 5 minutes."),
  ).toBeVisible();

  const visitor = await visit(browser);
  await launcher(visitor).click();
  await expect(visitor.getByRole("textbox", { name: "Tu mensaje" })).toBeVisible();
  await visitor.context().close();
  await context.close();
});

test("Back with unsaved Appearance changes asks first, and Stay keeps them and the address", async ({
  browser,
}) => {
  const owner = await signedIn(browser, server, "owner@example.com");
  await openSettings(owner, "Team");
  await settingsList(owner).getByRole("link", { name: "Appearance" }).click();
  const title = owner.locator(".widget-form").getByRole("textbox", { name: "Chat title" });
  await title.fill("Unsaved");
  const dialog = owner.getByRole("alertdialog", { name: "Leave without saving?" });

  await owner.goBack();
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(owner).toHaveURL(/\/settings\/appearance\?/);
  await expect(title).toHaveValue("Unsaved");

  await owner.goBack();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(owner).toHaveURL(/\/settings\/team\?/);
  await expect(
    owner.locator(".settings-pane").getByRole("heading", { name: "Team" }),
  ).toBeVisible();
  await owner.context().close();
});

test("Appearance asks before another page or view drops unsaved changes", async ({ browser }) => {
  const context = await browser.newContext();
  const owner = await context.newPage();
  await signInOn(owner, server, "owner@example.com");
  await openSettings(owner, "Appearance");
  const list = settingsList(owner);
  const title = owner.locator(".widget-form").getByRole("textbox", { name: "Chat title" });
  await title.fill("Unsaved");
  const dialog = owner.getByRole("alertdialog", { name: "Leave without saving?" });

  await list.getByRole("link", { name: "Team" }).click();
  await expect(dialog).toContainText("Discarding changes restores the last saved settings.");
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(list.getByRole("link", { name: "Appearance" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(title).toHaveValue("Unsaved");

  await owner.getByRole("button", { name: "Inbox" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(list).toHaveCount(0);

  // Nothing was saved, and with no change the pages switch without asking.
  await openSettings(owner, "Appearance");
  await expect(title).toHaveValue("");
  await list.getByRole("link", { name: "Team" }).click();
  await expect(list.getByRole("link", { name: "Team" })).toHaveAttribute("aria-current", "page");
  await expect(dialog).toHaveCount(0);
  await context.close();
});

/** Counts the chime's notes: a stand-in for Web Audio, so a test hears nothing and can count. */
function countNotes() {
  const page = window as unknown as { notes: number };
  page.notes = 0;
  class FakeAudio {
    state = "suspended";
    currentTime = 0;
    destination = {};
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    createOscillator() {
      page.notes += 1;
      return { frequency: { value: 0 }, connect: (node: unknown) => node, start() {}, stop() {} };
    }
    createGain() {
      const ramp = () => {};
      return {
        gain: {
          setValueAtTime: ramp,
          linearRampToValueAtTime: ramp,
          exponentialRampToValueAtTime: ramp,
        },
        connect() {},
      };
    }
  }
  Object.assign(window, { AudioContext: FakeAudio });
}

const notes = (visitor: Page) =>
  visitor.evaluate(() => (window as unknown as { notes: number }).notes);

test("a live reply chimes while the chat is closed, and not while it is open", async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(countNotes);
  const visitor = await context.newPage();
  await visitor.goto(`${server.hostOrigin}/plain`);
  // The launcher's click starts the audio.
  await launcher(visitor).click();
  const box = visitor.getByRole("textbox", { name: "Your message" });
  await box.fill("Can you hear me?");
  await box.press("Enter");
  await expect(visitor.locator(".state")).toHaveCount(0);

  await visitor.getByRole("button", { name: "Close chat" }).click();
  await server.reply("A reply while closed");
  await expect.poll(() => notes(visitor)).toBe(3);

  await launcher(visitor).click();
  await expect(visitor.getByText("A reply while closed")).toBeVisible();
  // Past the 2 seconds between chimes, so only the open chat keeps this one quiet.
  await visitor.waitForTimeout(2100);
  await server.reply("A reply while open");
  await expect(visitor.getByText("A reply while open")).toBeVisible();
  expect(await notes(visitor)).toBe(3);
  await context.close();
});

test("with the sound off, a reply makes no chime", async ({ browser }) => {
  await server.setWidgetSettings({ sound: false });
  const context = await browser.newContext();
  await context.addInitScript(countNotes);
  const visitor = await context.newPage();
  await visitor.goto(`${server.hostOrigin}/plain`);
  await launcher(visitor).click();
  const box = visitor.getByRole("textbox", { name: "Your message" });
  await box.fill("Quiet please");
  await box.press("Enter");
  await expect(visitor.locator(".state")).toHaveCount(0);
  await visitor.getByRole("button", { name: "Close chat" }).click();
  await server.reply("A quiet reply");
  await expect(launcher(visitor).locator(".badge")).toHaveText("1");
  expect(await notes(visitor)).toBe(0);
  await context.close();
});

test("the owner picks the header's faces in Appearance, and the widget follows", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const context = await browser.newContext();
  const owner = await context.newPage();
  await signInOn(owner, server, "owner@example.com");
  await openSettings(owner, "Appearance");
  const form = owner.locator(".widget-form");
  /** Picks a choice in the Faces dropdown. */
  const faces = async (choice: string) => {
    await form.getByRole("button", { name: /^Faces/ }).click();
    await owner
      .getByRole("listbox", { name: "Faces" })
      .getByRole("option", { name: choice })
      .click();
  };
  const save = form.getByRole("button", { name: "Save", exact: true });
  const saved = owner.getByText("Saved. New pages of your site show this within 5 minutes.");

  // Members you choose, in the owner's order: Maya first.
  await faces("Members you choose");
  await expect(form.getByText("No members yet.")).toBeVisible();
  for (const email of ["owner@example.com", "maya@example.com"]) {
    await form.getByRole("button", { name: "Add a member" }).click();
    await owner.getByRole("menuitem", { name: email }).click();
  }
  await form.getByRole("button", { name: "Move maya@example.com up" }).click();
  // The preview shows the order at once, with two sample members online.
  const previewFaces = owner.locator(".preview-stage [data-theme]").locator(".faces > span");
  await expect(previewFaces).toHaveText(["M", "O"]);
  await expect(previewFaces.locator("i")).toHaveCount(2);
  await save.click();
  await expect(saved).toBeVisible();

  // The owner is online and Maya is not, so only the owner's face has a dot.
  let visitor = await visit(browser);
  await launcher(visitor).click();
  const shown = visitor.locator(".faces > span");
  await expect(shown).toHaveText(["M", "O"]);
  await expect(shown.nth(0).locator("i")).toHaveCount(0);
  await expect(shown.nth(1).locator("i")).toHaveCount(1);
  await visitor.context().close();

  // Online now shows only who is online: the owner.
  await faces("Online now");
  await save.click();
  await expect(saved).toBeVisible();
  visitor = await visit(browser);
  await launcher(visitor).click();
  await expect(visitor.getByText("Online", { exact: true })).toBeVisible();
  await expect(visitor.locator(".faces > span")).toHaveText(["O"]);
  await visitor.context().close();

  // None hides the faces, and with them the count and the dots.
  await faces("None");
  await expect(form.getByRole("slider", { name: "How many faces" })).toHaveCount(0);
  await save.click();
  await expect(saved).toBeVisible();
  visitor = await visit(browser);
  await launcher(visitor).click();
  await expect(visitor.getByText("Online", { exact: true })).toBeVisible();
  await expect(visitor.locator(".faces")).toHaveCount(0);
  await visitor.context().close();
  await context.close();
});
