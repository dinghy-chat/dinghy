import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { inboxFilter } from "./filters.ts";
import { signedIn } from "./links.ts";
import { openSettings, openSettingsList, settingsList } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;

/** Every page of Settings, by its name in the list, its address and its heading. */
const PAGES = [
  { name: "Profile", path: "profile", heading: "Profile" },
  { name: "Notifications", path: "notifications", heading: "Notifications" },
  { name: "Workspace", path: "workspace", heading: "Workspace" },
  { name: "Team", path: "team", heading: "Team" },
  { name: "Saved replies", path: "saved-replies", heading: "Saved replies" },
  { name: "Labels", path: "labels", heading: "Labels" },
  { name: "Automations", path: "automations", heading: "Automations" },
  { name: "Import", path: "import", heading: "Import" },
  { name: "History", path: "history", heading: "History" },
  { name: "Appearance", path: "appearance", heading: "Appearance" },
  { name: "Help articles", path: "articles", heading: "Help articles" },
  { name: "Business hours", path: "business-hours", heading: "Business hours" },
  { name: "Install", path: "install", heading: "Install" },
  { name: "Bots, API & webhooks", path: "developers", heading: "Bots, API & webhooks" },
];
const MEMBER_PAGES = ["Profile", "Notifications", "Team", "Saved replies", "Appearance"];

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator("owner@example.com");
  await server.createOperator("member@example.com", { role: "member" });
});

test.afterAll(async () => {
  await server.stop();
});

/** The open page's title: a level-2 heading in the Settings pane. */
const pageTitle = (page: Page, name: string) =>
  page.locator(".settings-pane").getByRole("heading", { name, exact: true, level: 2 });

test("the grouped list opens each page, by a click and by its address", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  const list = await openSettingsList(page);
  await expect(list.getByRole("heading", { level: 3 })).toHaveText([
    "You",
    "Workspace",
    "Chat widget",
    "Developers",
  ]);
  await expect(list.getByRole("link")).toHaveText(PAGES.map((one) => one.name));
  // The list has its own title.
  await expect(list.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();

  for (const one of PAGES) {
    await list.getByRole("link", { name: one.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/settings/${one.path}\\?workspace=`));
    await expect(pageTitle(page, one.heading)).toBeVisible();
    await expect(list.locator('[aria-current="page"]')).toHaveText(one.name);
  }
  for (const one of PAGES) {
    await page.goto(`${server.apiOrigin}/settings/${one.path}`);
    await expect(pageTitle(page, one.heading)).toBeVisible();
    await expect(list.getByRole("link", { name: one.name, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }

  // Back and Forward move between pages, and the sidebar leaves Settings.
  await list.getByRole("link", { name: "Team", exact: true }).click();
  await list.getByRole("link", { name: "Install", exact: true }).click();
  await page.goBack();
  await expect(pageTitle(page, "Team")).toBeVisible();
  await page.goForward();
  await expect(pageTitle(page, "Install")).toBeVisible();
  await page.goBack();
  await expect(pageTitle(page, "Team")).toBeVisible();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page).toHaveURL(`${server.apiOrigin}/`);
  await expect(list).toHaveCount(0);
  await page.goBack();
  await expect(pageTitle(page, "Team")).toBeVisible();
  await page.context().close();
});

test("the sidebar keeps Inbox, Contacts, Visitors, Analytics, Campaigns and Settings, and Profile opens from the user menu", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await expect(page.getByRole("navigation", { name: "Main menu" }).getByRole("button")).toHaveText([
    "Inbox",
    "Contacts",
    "Visitors",
    "Analytics",
    "Campaigns",
    "Settings",
  ]);
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/settings\/profile\?workspace=/);
  await expect(pageTitle(page, "Profile")).toBeVisible();
  await page.context().close();
});

test("only collapsed sidebar labels need hover tips", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.setViewportSize({ width: 1440, height: 900 });
  const inbox = page
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("button", { name: "Inbox", exact: true });
  const tip = page.locator(".tooltip");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await inbox.hover();
  await expect(tip).toHaveText("Inbox");
  await page.getByRole("button", { name: "Help", exact: true }).hover();
  await expect(tip).toHaveText("Help");
  await page.getByRole("button", { name: "What's new" }).hover();
  await expect(tip).toContainText("What's new");
  await page.getByRole("button", { name: "Your account" }).hover();
  await expect(tip).toContainText("Your account");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await inbox.hover();
  await expect(inbox).not.toHaveAttribute("title");
  await expect(inbox).not.toHaveAttribute("data-tip");
  await expect(tip).toHaveCount(0);
  await page.context().close();
});

test("appearance and business hours only offer chat replies without visitor mail", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Appearance");
  const preview = page.locator(".preview-stage");
  for (const name of ["Online", "Away", "Closed"]) {
    await page
      .getByRole("group", { name: "Team availability" })
      .getByRole("radio", { name })
      .check();
    await expect(preview.locator(".compose")).toBeVisible();
    await expect(preview.locator("input[type=email]")).toHaveCount(0);
    if (name !== "Online")
      await expect(preview.locator(".scene small").first()).toHaveText("Away, we reply here");
  }
  await settingsList(page).getByRole("link", { name: "Business hours" }).click();
  await expect(page.getByText(/Outside these hours, visitors see your away message/)).toBeVisible();
  await page.context().close();
});

test("a member sees only their own pages, and the team and the widget read-only", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "member@example.com");
  const list = await openSettingsList(page);
  await expect(list.getByRole("link")).toHaveText(MEMBER_PAGES);
  await expect(list.getByRole("heading", { level: 3 })).toHaveText([
    "You",
    "Workspace",
    "Chat widget",
  ]);
  await list.getByRole("link", { name: "Team" }).click();
  await expect(page.getByRole("button", { name: "Invite someone" })).toHaveCount(0);
  await list.getByRole("link", { name: "Appearance" }).click();
  await expect(page.getByText("Only owners and admins can change the widget.")).toBeVisible();
  // An address of a page they cannot see opens their first page instead.
  await page.goto(`${server.apiOrigin}/settings/install`);
  await expect(pageTitle(page, "Profile")).toBeVisible();
  await expect(page.getByText("Install by hand")).toHaveCount(0);
  await page.context().close();
});

test("the Team page has the Invite button, and no other page does", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Team");
  const invite = page.locator(".page-head").getByRole("button", { name: "Invite someone" });
  await expect(invite).toBeVisible();
  await invite.click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "Invite someone" }),
  ).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await settingsList(page).getByRole("link", { name: "Workspace" }).click();
  await expect(page.getByRole("button", { name: "Invite someone" })).toHaveCount(0);
  await page.context().close();
});

test("Team keeps the role and actions in view with and without the settings list", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await openSettings(page, "Team");
  const role = page.getByRole("button", { name: "Role: member@example.com" });
  const actions = page.getByRole("button", { name: "Actions for member@example.com" });
  const remove = page.getByRole("button", { name: "Remove member@example.com" });
  for (const width of [320, 820]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(role).toBeInViewport({ ratio: 1 });
    await expect(actions).toBeInViewport({ ratio: 1 });
    await expect(remove).toBeInViewport({ ratio: 1 });
  }
  await page.context().close();
});

test("renaming the workspace shows the new name in the sidebar, here and in another tab", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  const other = await page.context().newPage();
  await other.goto(server.apiOrigin);
  const otherHeading = other.getByRole("heading", { name: "Harbor Labs", level: 1 });
  await openSettings(page, "Workspace");
  const field = page.getByRole("textbox", { name: "Workspace name" });
  const before = await field.inputValue();
  const save = page.locator(".page-row", { has: field }).getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await field.fill("   ");
  await expect(save).toBeDisabled();

  await field.fill("Harbor Labs");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Saved.");
  await expect(page.locator(".side .ws-name")).toHaveText("Harbor Labs");
  await expect(page.getByRole("heading", { name: "Harbor Labs", level: 1 })).toBeAttached();
  await expect(otherHeading).toBeAttached();

  await field.fill(before);
  await save.click();
  await expect(page.locator(".side .ws-name")).toHaveText(before);
  await page.context().close();
});

test("on a phone the list is its own screen, and each page opens with a way back", async ({
  browser,
}) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.setViewportSize({ width: 390, height: 780 });
  const list = await openSettingsList(page);
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(list).toBeVisible();
  await expect(back).toBeHidden();
  for (const one of PAGES) {
    await list.getByRole("link", { name: one.name, exact: true }).click();
    await expect(pageTitle(page, one.heading)).toBeVisible();
    await expect(list).toBeHidden();
    // Nothing on the page scrolls sideways, once a page that loads its form has it.
    const overflows = () =>
      page
        .locator(".settings-pane .page")
        .evaluate((element) => element.scrollWidth > element.clientWidth);
    await expect.poll(overflows, { message: one.name }).toBe(false);
    await back.click();
    await expect(list).toBeVisible();
    await expect(page).toHaveURL(/\/settings\?workspace=/);
  }
  await page.context().close();
});

test("a Settings link names its workspace, which wins over the one remembered", async ({
  browser,
}) => {
  await server.createOperator("links@example.com");
  const other = await server.createSecondWorkspace("Harbor", "links@example.com");
  const page = await signedIn(browser, server, "links@example.com");
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  // The last workspace in use is E2E, so an address with no workspace would open it.
  await page.goto(`${server.apiOrigin}/?workspace=${server.workspaceId()}`);
  await expect(switcher).toHaveAccessibleName("Workspace: E2E");

  await page.goto(`${server.apiOrigin}/settings/team?workspace=${other.id}`);
  await expect(switcher).toHaveAccessibleName("Workspace: Harbor");
  await expect(pageTitle(page, "Team")).toBeVisible();
  await settingsList(page).getByRole("link", { name: "Install", exact: true }).click();
  await expect(page).toHaveURL(`${server.apiOrigin}/settings/install?workspace=${other.id}`);
  await page.context().close();
});

test("Back brings back the Inbox's filters with their list", async ({ browser }) => {
  const page = await signedIn(browser, server, "owner@example.com");
  await page.goto(`${server.apiOrigin}/?view=closed&who=mine`);
  await expect(await inboxFilter(page, "Closed")).toBeChecked();
  await expect(await inboxFilter(page, "Mine")).toBeChecked();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await (await inboxFilter(page, "Open")).check();
  await (await inboxFilter(page, "All")).check();
  await expect(page).toHaveURL(`${server.apiOrigin}/`);

  await page.goBack();
  await expect(settingsList(page)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${server.apiOrigin}/?view=closed&who=mine`);
  await expect(await inboxFilter(page, "Closed")).toBeChecked();
  await expect(await inboxFilter(page, "Mine")).toBeChecked();
  await expect(page.getByText("Nothing is assigned to you.")).toBeVisible();
  await page.context().close();
});
