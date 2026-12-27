import { expect, type Page, test } from "@playwright/test";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import { MESSAGE_MAX } from "../../packages/widget/src/shared.ts";
import { openInbox } from "./chat.ts";
import { openSettings, settingsList } from "./settings.ts";

let server: Awaited<ReturnType<typeof startE2EServer>>;
const email = "writer@example.com";

test.beforeAll(async () => {
  server = await startE2EServer({});
  await server.createOperator(email);
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async ({ page }) => {
  await openInbox(page, server, email);
});

test("Save in the leave dialog keeps a long article once and finishes the move", async ({
  page,
}) => {
  await openSettings(page, "Help articles");
  await page.getByRole("button", { name: "New article" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Long answer");
  const body = "a".repeat(MESSAGE_MAX + 1);
  await page.getByRole("textbox", { name: "Text", exact: true }).fill(body);
  const links = settingsList(page);
  await links.getByRole("link", { name: "Labels", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(links.getByRole("link", { name: "Labels", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await links.getByRole("link", { name: "Help articles" }).click();
  const edit = page.getByRole("button", { name: "Edit Long answer" });
  await expect(edit).toHaveCount(1);
  await edit.click();
  await expect(page.getByRole("textbox", { name: "Text", exact: true })).toHaveText(body);
});

test("discard clears the times of a day closed again after an edit", async ({ page }) => {
  await openSettings(page, "Business hours");
  const saturday = page.getByRole("checkbox", { name: "Open on Saturday" });
  const opens = page.getByLabel("Saturday opens at", { exact: true });
  await saturday.check();
  await opens.fill("10:30");
  await saturday.uncheck();
  await page.getByRole("checkbox", { name: "Use business hours" }).check();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await saturday.check();
  await expect(opens).toHaveValue("09:00");
});

async function newCampaign(page: Page, name: string) {
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  await page.getByRole("button", { name: "New campaign" }).click();
  const title = page.getByLabel("Name", { exact: true });
  await title.fill(name);
  await page.getByLabel("Text", { exact: true }).fill("Hello");
  return title;
}

test("Back checks for edits, empty groups can be removed and a weekly schedule keeps a day", async ({
  page,
}) => {
  const title = await newCampaign(page, "Weekly news");
  await page.locator(".campaign-form .back-link").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stay" }).click();
  await expect(title).toHaveValue("Weekly news");
  const who = page.getByRole("region", { name: "Who gets it" });
  await who.getByRole("button", { name: "Add a group" }).click();
  await who.getByRole("button", { name: "Remove rule" }).click();
  await who.getByRole("button", { name: "Remove group" }).click();
  await expect(who.locator(".condition-group.nested")).toHaveCount(0);
  await page.getByRole("radio", { name: "On a schedule" }).check();
  await page.getByRole("radio", { name: "Every week" }).check();
  const days = page.getByRole("group", { name: "Days", exact: true }).getByRole("checkbox");
  await expect(days.first()).toBeDisabled();
  await days.nth(1).check();
  await days.first().uncheck();
  await expect(days.nth(1)).toBeDisabled();
});

test("Go live waits for an autosave and uses the latest edit", async ({ page }) => {
  const title = await newCampaign(page, "First revision");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator(".campaign-head code")).toHaveText("first-revision");
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const writes: string[] = [];
  await page.route("**/campaigns/*", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      writes.push(request.postDataJSON().name);
      if (writes.length === 1) {
        started.resolve();
        await held.promise;
      }
    }
    await route.continue();
  });
  await title.fill("Second revision");
  await started.promise;
  await title.fill("Launch revision");
  await page.getByRole("button", { name: "Go live" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Go live" }).click();
  held.resolve();
  await expect(page.locator(".campaign-title .chip")).toHaveText("Live");
  await expect(title).toHaveValue("Launch revision");
  expect(writes).toEqual(["Second revision", "Launch revision"]);
  await page.reload();
  await expect(title).toHaveValue("Launch revision");
  await expect(page.locator(".campaign-title .chip")).toHaveText("Live");
});

test("an edit made before the first campaign save returns survives and keeps its key", async ({
  page,
}) => {
  const title = await newCampaign(page, "Original title");
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route("**/campaigns", async (route) => {
    if (route.request().method() === "POST") {
      started.resolve();
      await held.promise;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "Save draft" }).click();
  await started.promise;
  await title.fill("Edited while saving");
  held.resolve();
  await expect(page.locator(".campaign-head code")).toHaveText("original-title");
  await expect(title).toHaveValue("Edited while saving");
  await expect(page.getByText(/^Saved /)).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue("Edited while saving");
  await expect(page.locator(".campaign-head code")).toHaveText("original-title");
});

test("another operator going live blocks an open draft without replacing its edits", async ({
  page,
}) => {
  const title = await newCampaign(page, "Shared draft");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator(".campaign-head code")).toHaveText("shared-draft");
  // An incomplete draft cannot autosave before the other operator starts delivery.
  await title.fill("");
  const campaign = `${server.apiOrigin}/v1/operator/workspaces/${server.workspace.id}/campaigns/by-key/shared-draft`;
  const launch = await page.request.post(`${campaign}/resume`, {
    headers: { origin: server.apiOrigin },
    data: {},
  });
  expect(launch.ok()).toBe(true);
  await expect(page.getByText(/This campaign changed elsewhere/)).toBeVisible();
  await expect(title).toHaveValue("");
  await title.fill("Shared draft");
  await expect(page.locator(".campaign-title .chip")).toHaveText("Live");
  await expect(page.getByText(/This campaign changed elsewhere/)).toHaveCount(0);
});

test("a failed deletion after pausing a live campaign shows the pause and the refusal", async ({
  page,
}) => {
  await newCampaign(page, "Pause on failure");
  await page.getByRole("radio", { name: "From code" }).check();
  await page.getByRole("button", { name: "Go live" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Go live" }).click();
  const status = page.locator(".campaign-title .chip");
  await expect(status).toHaveText("Live");
  await page.route("**/campaigns/*", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 409, json: { error: { code: "campaign_sent" } } })
      : route.continue(),
  );
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete campaign" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete campaign" }).click();
  await expect(status).toHaveText("Paused");
  await expect(page.getByText("Campaign paused.")).toBeVisible();
  await expect(page.getByText(/It sent messages/)).toBeVisible();
});

test("a failed estimate clears the last audience count", async ({ page }) => {
  await newCampaign(page, "Estimate");
  const who = page.getByRole("region", { name: "Who gets it" });
  const count = who.locator(".count-badge");
  await expect(count).toBeVisible();
  await page.route("**/campaigns/estimate", (route) => route.abort());
  await who.getByRole("button", { name: "Add a rule" }).click();
  await expect(page.getByText("Finish the rules to see how many people match.")).toBeVisible();
  await expect(count).toHaveCount(0);
});

test("both analytics reports reload on the next local date", async ({ page }) => {
  const reports = () =>
    Promise.all([
      page.waitForRequest(/\/analytics\?days=30&/),
      page.waitForRequest(/\/visitors\/stats\?days=30&/),
    ]);
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-01T10:00:00Z"));
  const first = reports();
  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  await first;
  const next = reports();
  await page.clock.setFixedTime(new Date("2026-12-02T10:00:00Z"));
  // Force a normal inbox render without waiting for the next inbox event.
  await page.setViewportSize({ width: 1200, height: 900 });
  await next;
});

test("campaign settings can be retried and a pending gap change cannot be submitted twice", async ({
  page,
}) => {
  const path = "**/campaign-settings";
  await page.route(path, (route) => route.abort());
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  const reload = page.locator(".campaign-list").getByRole("button", { name: "Reload" });
  await expect(reload).toBeVisible();
  await page.unroute(path);
  await reload.click();
  await page.locator(".page-actions").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Time between messages" }).click();
  const dialog = page.getByRole("dialog", { name: "Time between messages" });
  const hours = dialog.getByLabel("Hours");
  const save = dialog.getByRole("button", { name: "Save" });
  const held = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    await held.promise;
    await route.abort();
  });
  await hours.fill("3");
  await hours.press("Enter");
  await expect(save).toBeDisabled();
  held.resolve();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(hours).toHaveValue("3");
});

test("Enter during composition does not commit a partial or duplicate token", async ({ page }) => {
  await newCampaign(page, "Tokens");
  const who = page.getByRole("region", { name: "Who gets it" });
  await who.getByRole("button", { name: "Add a rule" }).click();
  await who.getByPlaceholder("Attribute key").fill("city");
  await who.getByRole("button", { name: /^Comparison/ }).click();
  await page.getByRole("option", { name: "is one of" }).click();
  const input = who.getByLabel("Value", { exact: true });
  await input.fill("東");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveValue("東");
  await expect(who.locator(".value-token")).toHaveCount(0);
  await input.fill("東京");
  await input.press("Enter");
  await input.fill("東京");
  await input.press("Enter");
  await expect(who.locator(".value-token")).toHaveText(["東京"]);
});
