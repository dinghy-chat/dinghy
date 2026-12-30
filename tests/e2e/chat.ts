import { type Browser, expect, type Page } from "@playwright/test";
import { plainText } from "../../packages/widget/src/markdown.ts";
import { openLink } from "./links.ts";

export const SNIPPET =
  '<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>';

export function setVisibility(page: Page, state: "hidden" | "visible") {
  return page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { get: () => value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

/** The test server's host site, where the widget runs. */
interface HostSite {
  hostOrigin: string;
}

/** Opens the chat on a page of the host site, ready to type. */
export async function openWidget(page: Page, site: HostSite, path = "/plain") {
  await page.goto(`${site.hostOrigin}${path}`);
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page.getByRole("textbox", { name: "Your message" })).toBeVisible();
}

/** Sends a visitor's message in the open chat, and waits until the server took it. */
export async function say(page: Page, text: string) {
  await page.getByRole("textbox", { name: "Your message" }).fill(text);
  await page.getByRole("textbox", { name: "Your message" }).press("Enter");
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  // A blocked send can leave an older retry in the chat. Only stored lines have a sequence.
  const message = page.locator(".msg.mine", { hasText: plainText(text) });
  await expect(page.locator(".entry", { has: message }).last()).toHaveAttribute(
    "data-seq",
    /^\d+$/,
  );
}

export async function widgetPage(browser: Browser, site: HostSite, path = "/plain") {
  const page = await (await browser.newContext()).newPage();
  await openWidget(page, site, path);
  return page;
}

/** A new visitor, in a browser context of their own, who opens the chat on `path` and writes. */
export async function visitor(
  browser: Browser,
  site: HostSite,
  path: string,
  text: string,
): Promise<Page> {
  const page = await widgetPage(browser, site, path);
  await say(page, text);
  return page;
}

/** Sends an operator's reply in the open conversation, and waits until the server took it. */
export async function answer(page: Page, text: string) {
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.fill(text);
  await reply.press("Enter");
  await expect(page.locator(".state", { hasText: "Sending" })).toHaveCount(0);
  await expect(page.locator(".log .retry")).toHaveCount(0);
}

/** Signs in from an emailed link and waits for the inbox of the test workspace. */
export async function openInbox(
  page: Page,
  server: { signInLink(email: string): Promise<string> },
  email: string,
) {
  await openLink(page, await server.signInLink(email));
  await expect(page.getByRole("heading", { name: "E2E", exact: true })).toBeVisible();
}

/** Opens the "…" beside the operator app's bubble that holds this text, and picks an item. */
export async function messageAction(page: Page, text: string, item: string, row = ".bubble-row") {
  const bubble = page.locator(row, { hasText: text });
  await bubble.hover();
  await bubble.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
