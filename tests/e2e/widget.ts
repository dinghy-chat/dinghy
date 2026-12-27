import { expect, type Page } from "@playwright/test";
import type { DinghyApi } from "../../packages/widget/src/shared.ts";

export const launcher = (page: Page) => page.getByRole("button", { name: "Open chat" });
export const input = (page: Page) => page.getByRole("textbox", { name: "Your message" });
export const visitorId = (page: Page) =>
  page.evaluate(() => (window as Window & { Dinghy: DinghyApi }).Dinghy.state.visitorId);

export async function sendInOpenChat(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press("Enter");
  await expect(page.locator(".msg.mine", { hasText: text })).toBeVisible();
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not sent" })).toHaveCount(0);
}
