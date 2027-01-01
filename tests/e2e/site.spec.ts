import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildSite } from "../../site/build-docs.ts";
import { PUBLIC } from "../../site/pages.ts";
import { siteChatTests } from "./site-chat.ts";
import { siteInteractionTests } from "./site-interactions.ts";

const site = "https://dinghy.test";
let pages: ReturnType<typeof buildSite>;

test.beforeAll(() => {
  pages = buildSite();
});

test.use({ reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"] });

// Serve the build in memory, offline.
test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== site || url.pathname === "/js/analytics.js") return route.abort();
    // The inbox in the demo's frame. Only `bun run docs:build` writes it, so a clean checkout has none.
    if (url.pathname.startsWith("/assets/")) return route.abort();
    const path = join(
      PUBLIC,
      url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname,
    );
    const body = pages.get(path) ?? pages.get(`${path}.html`);
    if (body)
      return route.fulfill({ contentType: path.endsWith(".css") ? "text/css" : "text/html", body });
    return route.fulfill({ path });
  });
});

for (const [tool, field, invalid, valid] of [
  ["nps", "promoters", "-1", "42"],
  ["csat", "satisfied", "201", "25"],
  ["staffing", "targetPercent", "100", "75"],
  ["aht", "conversations", "0", "300"],
  ["uptime", "uptime", "100.9", "99.95"],
  ["downtime", "hours", "800", "2"],
] as const) {
  test(`${tool} clears invalid results and restores sharing after correction`, async ({ page }) => {
    const path = tool === "downtime" ? "uptime-calculator?mode=downtime" : `${tool}-calculator`;
    await page.goto(`${site}/tools/${path}`);
    const pane = page.locator(`[data-tool="${tool}"]`);
    const input = pane.locator(`[name="${field}"]`);
    const share = pane.locator('[data-share="link"]');
    await expect(pane.locator("[data-visual]")).not.toBeEmpty();
    await input.fill(invalid);
    await expect(pane.locator("[data-error]")).toBeVisible();
    await expect(
      pane.locator("[data-out]:not(:empty), [data-visual]:not(:empty), [data-verdict]:not(:empty)"),
    ).toHaveCount(0);
    await expect(pane.locator("[data-share]:disabled")).toHaveCount(2);
    await expect(pane.locator("[data-link][href]")).toHaveCount(0);
    if (tool === "csat") await expect(input).toHaveAttribute("aria-invalid", "true");
    await input.fill(valid);
    await expect(pane.locator("[data-visual]")).not.toBeEmpty();
    if (tool === "aht")
      await expect(pane.locator("[data-link]")).toHaveAttribute(
        "href",
        "/tools/staffing-calculator?handleMinutes=5",
      );
    await expect(pane.locator("[data-share]:disabled")).toHaveCount(0);
    await share.click();
    expect(new URL(page.url()).searchParams.get(field)).toBe(valid);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    await page.reload();
    await expect(input).toHaveValue(valid);
    await expect(pane.locator("[data-error]")).toBeHidden();
  });
}

test("calculator links preserve numeric values", async ({ page }) => {
  await page.goto(`${site}/tools/aht-calculator`);
  const chat = page.locator("#aht-chat");
  for (const [input, saved] of [
    ["1e3", "1000"],
    ["1e-8", "0.00000001"],
    [".5", "0.5"],
    ["-0", "0"],
    ["0.0000001", "0.0000001"],
  ] as const) {
    await chat.fill(input);
    await page.locator('[data-share="link"]').click();
    await page.reload();
    await expect(chat).toHaveValue(saved);
  }
});

for (const [tool, name, invalid, valid, message] of [
  ["mailto", "bcc", "bad-address", "a@example.com", "body"],
  ["whatsapp", "phone", "xyz", "07700 900456", "message"],
] as const) {
  test(`${tool} keeps inputs out of the page URL and clears invalid links`, async ({ page }) => {
    const path = `${site}/tools/${tool}-link-generator`;
    await page.goto(`${path}?${message}=old#main`);
    const input = page.locator(`[name="${name}"]`);
    const text = page.locator(`[name="${message}"]`);
    await expect(text).not.toHaveValue("old");
    await expect(page).toHaveURL(`${path}#main`);
    await page.clock.install();
    await input.fill(invalid);
    await expect(page.locator("[data-error]")).toBeVisible();
    await expect(page.locator("[data-copies]:disabled")).toHaveCount(2);
    await expect(page.locator("[data-href]")).not.toHaveAttribute("href");
    await expect(page.locator("[data-out]:not(:empty)")).toHaveCount(0);
    await input.fill(valid);
    await text.fill("Private message");
    await page.clock.fastForward(1000);
    expect(page.url()).toBe(`${path}#main`);
    const link = await page.locator('[data-out="link"]').textContent();
    expect(link).toContain("Private%20message");
    await expect(page.locator("[data-href]")).toHaveAttribute("href", link ?? "");
    for (const kind of ["link", "html"]) {
      await page.locator(`[data-copies="${kind}"]`).click();
      const output = await page.locator(`[data-out="${kind}"]`).textContent();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(output);
      expect(page.url()).toBe(`${path}#main`);
    }
  });
}

test("template indexes lead straight to copyable replies on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  for (const [pageName, count] of [
    ["canned-responses", 60],
    ["customer-service-response-templates", 27],
    ["refund-email-template", 12],
    ["holiday-messages", 22],
  ] as const) {
    await page.goto(`${site}/templates/${pageName}`);
    const replies = page.locator(".terminal-text");
    await expect(replies).toHaveCount(count);
    await expect(page.locator(".reply-fields summary")).toBeVisible();
    await expect(page.locator(".reply-fields ul")).toBeHidden();
    const links = page.locator(".reply-links a");
    expect(await links.count()).toBeGreaterThan(0);
    for (const link of await links.all()) {
      const target = await link.getAttribute("href");
      await expect(
        page.locator(`${target} + .terminal-text, ${target} + h3 + .terminal-text`),
      ).toHaveCount(1);
    }
    const examples = await replies.locator("code").allTextContents();
    if (pageName === "refund-email-template")
      for (const email of examples) expect(email).toMatch(/^Subject: .+\n\n/);
    if (pageName === "holiday-messages")
      for (const message of examples)
        expect(message).toContain("{back on} at {opening time} {time zone}");
  }
});

siteChatTests(site);
siteInteractionTests(site);

test.describe("phone navigation", () => {
  test.use({ viewport: { width: 320, height: 800 } });

  test("topics filter the blog and a reply copies without its label", async ({ page }) => {
    await page.goto(`${site}/blog/`);
    const cards = page.locator(".blog-index .card:visible");
    const count = await cards.count();
    expect(count).toBeGreaterThan(3);
    await page.getByRole("button", { name: "Run support" }).click();
    const filtered = await cards.count();
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThan(count);
    await expect(
      page.locator('.blog-index .card:not([data-topic="Run support"]):visible'),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Latest" }).click();
    await expect(cards).toHaveCount(count);
    await page.locator('.card[href="/blog/customer-service-phrases"]').click();
    await page.waitForLoadState("load");
    await page.locator(".copy-reply").first().click();
    await expect(page.locator(".copy-reply").first()).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      (await page.locator("#reply-1").textContent())?.trim(),
    );
  });

  test("section links close the phone contents and focus the heading", async ({ page }) => {
    await page.goto(`${site}/docs/api`);
    const contents = page.locator(".contents");
    await contents.locator("summary").click();
    const link = contents.locator("a").nth(2);
    const hash = await link.getAttribute("href");
    await link.click();
    await expect(contents).not.toHaveAttribute("open");
    await expect(page.locator(String(hash))).toBeFocused();
    expect(new URL(page.url()).hash).toBe(hash);
  });

  test("the comparison table shows the chosen price and plan limits", async ({ page }) => {
    await page.goto(`${site}/compare/`);
    const select = page.locator("#price-team");
    await expect(select).toHaveValue("3");
    const cells = page
      .locator("[data-team-size] + .doc-table tbody tr")
      .first()
      .locator("td:visible");
    await expect(cells).toHaveCount(3);
    await select.selectOption("5");
    await expect(cells.nth(1)).toHaveAttribute("data-label", "5 people");
    await select.selectOption("0");
    await expect(cells).toHaveCount(5);
  });
});

test("docs start level with both sidebars and below the phone contents menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ["/docs/operator-guide", "/docs/self-hosting", "/docs/"]) {
    await page.goto(site + path);
    const tops = await page
      .locator(".docs-side, .docs-body .doc > .contents + *, .docs-toc")
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    expect(tops).toHaveLength(3);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
  }
  const first = page.locator("#start-here");
  await expect(first).toHaveCSS("padding-top", "0px");
  await expect(first).toHaveCSS("border-top-width", "0px");
  await expect(page.locator("#use-dinghy")).toHaveCSS("border-top-style", "solid");
  await page.setViewportSize({ width: 390, height: 800 });
  const menu = page.locator(".doc > .contents");
  await expect(menu).toBeVisible();
  const bottom = await menu.evaluate((el) => el.getBoundingClientRect().bottom);
  const top = await first.evaluate((el) => el.getBoundingClientRect().top);
  expect(top - bottom).toBeCloseTo(24, 0);
});

test("the desktop menu stays centered between unequal sides", async ({ page }) => {
  for (const path of ["/", "/blog/"]) {
    await page.goto(site + path);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [761, 1024, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const { offset, gap } = await page.locator("#main-nav").evaluate((nav) => {
        const { left, right } = nav.getBoundingClientRect();
        const logo = document.querySelector(".header-bar .logo")?.getBoundingClientRect();
        const actions = document.querySelector(".header-end")?.getBoundingClientRect();
        if (!logo || !actions) throw new Error("Missing header controls");
        return {
          offset: Math.abs((left + right - document.documentElement.clientWidth) / 2),
          gap: Math.min(left - logo.right, actions.left - right),
        };
      });
      expect(offset).toBeLessThan(1);
      expect(gap).toBeGreaterThan(0);
    }
  }
});

test("the still boat and waves stay until the first animation frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const scripts = Promise.withResolvers<void>();
  await page.route("**/js/*.js", async (route) => {
    await scripts.promise;
    await route.fallback();
  });
  await page.goto(`${site}/blog/`, { waitUntil: "commit" });
  const water = page.locator(".docs-water");
  const still = () =>
    water.evaluate((el) =>
      ["::before", "::after"].map((pseudo) => {
        const style = getComputedStyle(el, pseudo);
        return style.content !== "none" && style.backgroundImage !== "none";
      }),
    );
  try {
    await expect(water).toBeVisible();
    expect(await still()).toEqual([true, true]);
  } finally {
    scripts.resolve();
  }
  await expect(water.locator(".boat")).toBeVisible();
  expect(await still()).toEqual([false, false]);
  expect(
    await water
      .locator("[data-water-back]")
      .evaluate(
        (canvas: HTMLCanvasElement) =>
          canvas.getContext("2d")?.getImageData(0, canvas.height - 1, 1, 1).data[3],
      ),
  ).toBe(255);
});

test("the homepage's mockups play, and show their last frame with reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(site);
  const chat = page.locator('.app-chat[data-conv="megan"]');
  await expect(chat.getByText("Thank you so much!")).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/is-animated/);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload();
  await expect(chat.getByText("Thank you so much!")).toBeHidden();
  await expect(chat.getByText("Can you put a card in order 4417?")).toBeVisible();
  await expect(chat.getByText("Is my order stuck? It's a gift.")).toBeVisible();
  const visitors = page.locator(".panel", { hasText: "Live visitors" });
  await visitors.scrollIntoViewIfNeeded();
  await expect(visitors).toHaveClass(/is-playing/);
  await expect(visitors.locator(".visitor-row").last()).toHaveCSS("opacity", "1");
});

test("the homepage and a comparison fit every screen", async ({ page }) => {
  for (const path of ["/", "/compare/crisp"]) {
    await page.goto(site + path);
    for (const width of [320, 390, 768, 1000, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} at ${width}px`).toBe(0);
    }
  }
});

test("the agent prompt's copied note wraps inside its bubble", async ({ page }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(site);
    const button = page.getByRole("button", { name: "Set up with your agent" });
    await button.click();
    const note = button.locator(".tip:not(.tip-selected)");
    await expect(note).toHaveCSS("opacity", "1");
    await expect(page.getByRole("status")).toHaveText("Copied to the clipboard");
    const fits = await note.evaluate((bubble) => bubble.scrollWidth <= bubble.clientWidth);
    expect(fits, `${width}px wide`).toBe(true);
  }
});

test("a refused copy shows the agent prompt, selected, and does not say it was copied", async ({
  page,
}) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("Refused"));
  });
  await page.goto(site);
  const button = page.getByRole("button", { name: "Set up with your agent" });
  await button.click();
  await expect(button.locator(".tip-selected")).toHaveCSS("opacity", "1");
  await expect(button.locator(".tip:not(.tip-selected)")).toHaveCSS("opacity", "0");
  await expect(button.locator(".icon-done")).toBeHidden();
  const prompt = page.locator("#agent-prompt");
  await expect(prompt).toBeVisible();
  expect(await page.evaluate(() => String(getSelection()))).toBe(
    (await prompt.textContent())?.trim(),
  );
});

test("the footer's email address stays clear of the chat button", async ({ page }) => {
  // The button is 60px wide and sits 16px from the right edge of the window.
  const CHAT_BUTTON_SPACE_PX = 76;
  for (const path of ["/", "/docs/"]) {
    await page.goto(site + path);
    for (const width of [900, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const right = await page
        .locator(".sand-mail")
        .evaluate((address) => address.getBoundingClientRect().right);
      expect(width - right, `${path} at ${width}px`).toBeGreaterThanOrEqual(CHAT_BUTTON_SPACE_PX);
    }
  }
});

test("phone navigation without popovers", async ({ page }) => {
  const css = String(pages.get(join(PUBLIC, "css/site.css")));
  await page.route("**/css/site.css", (route) =>
    route.fulfill({
      contentType: "text/css",
      body: css.replaceAll(":popover-open", ":unsupported-popover"),
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${site}/tools/aht-calculator`);
  await page.locator("#main-nav").evaluate((nav) => nav.removeAttribute("popover"));
  const header = page.locator(".site-header");
  for (const name of ["Pricing", "Compare", "Docs", "Blog", "Log in", "Start free trial"]) {
    await expect(header.getByRole("link", { name, exact: true })).toBeInViewport();
  }
  await expect(header.getByRole("button", { name: "Menu" })).toBeHidden();
  await expect(page.locator(".tool-quick")).toHaveCSS("top", "0px");
});

test("the Cloud admin's browser loads no PostHog on the website", async ({ page }) => {
  await page.context().addCookies([{ name: "dinghy_analytics", value: "0", url: site }]);
  await page.route(`${site}/js/analytics.js`, (route) =>
    route.fulfill({ path: join(PUBLIC, "js/analytics.js"), contentType: "text/javascript" }),
  );
  await page.goto(`${site}/pricing`);
  expect(await page.evaluate(() => "posthog" in window)).toBe(false);
  await expect(page.locator('script[src*="posthog.com"]')).toHaveCount(0);
});

test("a page that Back restores starts a new copy in the replay, except the demo", async ({
  page,
}) => {
  await page.route(`${site}/js/analytics.js`, (route) =>
    route.fulfill({ path: join(PUBLIC, "js/analytics.js"), contentType: "text/javascript" }),
  );
  for (const [path, restarts] of [
    ["/pricing", ["stop", "start"]],
    ["/demo", []],
  ] as const) {
    await page.goto(site + path);
    await page.waitForFunction(() => "posthog" in window);
    // Playwright turns Chrome's back/forward cache off, so the test sends the event it causes.
    const calls = await page.evaluate(() => {
      const made: string[] = [];
      Object.assign((window as unknown as { posthog: object }).posthog, {
        stopSessionRecording: () => made.push("stop"),
        startSessionRecording: () => made.push("start"),
      });
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      return made;
    });
    expect(calls, path).toEqual(restarts);
  }
});

test.describe("navigation without JavaScript", () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 800 } });
  test("opens on a phone and fits a small laptop", async ({ page }) => {
    await page.goto(site);
    await expect(page.locator("header").getByRole("link", { name: "Pricing" })).toHaveAttribute(
      "href",
      "/pricing",
    );
    await page.getByRole("button", { name: "Menu" }).click();
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    await expect(nav.getByText("Blog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nav).toBeHidden();
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(nav.getByText("Blog")).toBeVisible();
  });
});

test("titles and content share the same width across public page layouts", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, content, width] of [
    ["/docs/", ".docs-body", 1288],
    ["/blog/", ".blog-index .cards", 1140],
    ["/tools/", ".cards", 1140],
    ["/tools/nps-calculator", ".tool", 1140],
    ["/compare/crisp", ".doc-table", 1140],
    ["/templates/canned-responses", ".story-doc", 1140],
    ["/guides/", ".cards", 1140],
    ["/blog/one-small-server", ".story-doc", 800],
    ["/privacy.html", ".legal-doc", 800],
  ] as const) {
    await page.goto(site + path);
    for (const selector of [".docs-band-text", content]) {
      const bounds = await page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const padding = Number.parseFloat(getComputedStyle(el).paddingLeft);
          return [rect.left + padding, rect.width - 2 * padding];
        });
      expect(bounds, `${path} ${selector}`).toEqual([(1440 - width) / 2, width]);
    }
  }
});

test("pricing keeps every plan and its action in view on a laptop", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(site);
  await expect(page.locator("h1")).toContainText("80% cheaper than Crisp");
  const width = await page.locator(".plan-cards").evaluate((cards) => cards.clientWidth);
  await page.locator("header").getByRole("link", { name: "Pricing" }).click();
  await expect(page).toHaveURL(`${site}/pricing`);
  await expect(page.locator(".plan-cards")).toHaveCSS("width", `${width}px`);
  await expect(page.locator(".docs-band-text")).toHaveCSS("width", `${width}px`);
  const plans = page.getByRole("region", { name: "Hosting plans" });
  for (const name of [
    "Host it yourself",
    "Start free trial of Cloud",
    "Start free trial of Cloud Business",
  ]) {
    await expect(plans.getByRole("link", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
});

test("the public site only fetches the interactive modules used by each page", async ({ page }) => {
  const modules = new Set<string>();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/js/")) modules.add(path);
  });
  for (const path of ["/blog/", "/docs/", "/tools/", "/tools/nps-calculator", "/compare/"]) {
    modules.clear();
    await page.goto(site + path);
    expect(modules.has("/js/dashboard.js"), path).toBe(false);
    expect(modules.has("/js/compare.js"), path).toBe(path === "/compare/");
    expect(modules.has("/js/tools.js"), path).toBe(path === "/tools/nps-calculator");
    expect(modules.has("/js/tool-results.js"), path).toBe(path === "/tools/nps-calculator");
    expect(modules.has("/js/tool-math.js"), path).toBe(path === "/tools/nps-calculator");
    await expect(page.locator(".docs-water .boat")).toBeVisible();
  }
});

test("readers can follow a template through to the saved replies section on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${site}/templates/canned-responses`);
  const button = page.getByRole("link", { name: "Set up saved replies" });
  await expect(button).toHaveCSS("min-height", "44px");
  await button.click();
  await expect(page).toHaveURL(`${site}/docs/operator-guide#saved-replies`);
  await expect(page.locator("#saved-replies")).toBeInViewport();
  await page.locator(".doc-next").click();
  await expect(page).toHaveURL(`${site}/templates/`);
});

test("the first section and later dividers follow the same spacing on support and docs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layouts = [];
  for (const path of ["/support.html", "/docs/", "/tools/"]) {
    await page.goto(site + path);
    const headings = page.locator("article.doc > h2");
    await expect(headings.first()).toHaveCSS("margin-top", "0px");
    await expect(headings.first()).toHaveCSS("border-top-width", "0px");
    layouts.push(
      await headings.nth(1).evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.fontSize, style.marginTop, style.paddingTop, style.borderTop];
      }),
    );
  }
  expect(layouts[1]).toEqual(layouts[0]);
  expect(layouts[2]).toEqual(layouts[0]);
});

test.describe("pricing without JavaScript", () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 800 } });

  test("a phone shows every plan before the expandable answers", async ({ page }) => {
    await page.goto(`${site}/pricing`);
    const plans = page.getByRole("region", { name: "Hosting plans" });
    await expect(plans.getByRole("heading", { level: 2 })).toHaveCount(1);
    await expect(plans.getByRole("heading", { level: 3 })).toHaveText([
      "Your server",
      "Cloud",
      "Cloud Plus",
      "Cloud Business",
    ]);
    for (const price of ["Free open source, no license check", "$9 a month per workspace"]) {
      await expect(plans.getByText(price, { exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(plans.getByRole("link", { name: "Contact us" })).toHaveAttribute(
      "href",
      "mailto:hello@dinghy.chat",
    );
    await plans.getByRole("link", { name: "Host it yourself" }).focus();
    for (const plan of ["cloud", "plus", "business"]) {
      await page.keyboard.press("Tab");
      await expect(
        plans.locator(`a[href="https://app.dinghy.chat/signup?plan=${plan}"]`),
      ).toBeFocused();
    }
    const limits = page.getByText("What happens if I reach a Cloud limit?");
    const answer = page.getByText(/Text chat keeps working/);
    await expect(answer).toBeHidden();
    await limits.click();
    await expect(answer).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(answer).toBeHidden();
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.locator("main").evaluate((el) => el.scrollWidth)).toBe(320);
  });
});
