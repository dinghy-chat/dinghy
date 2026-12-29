import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { writeDemo, writeSite } from "../site/build-docs.ts";
import { PUBLIC } from "../site/pages.ts";
import worker, { prefersMarkdown } from "../site/worker.ts";
import { fileForPath, filesUnder, readPage } from "./site-files.ts";

import "./site-content.ts";

// The generated pages are built, not committed, so the tests check the pages the Markdown makes now.
writeSite();
await writeDemo();
/** Dinghy's own chat, the one script from another origin, as its opening tag. */
const WIDGET_TAG =
  '<script src="https://app.dinghy.chat/widget/loader.js" data-key="wk_f2dce993672e6c0e4e08e116323ffe7e" async>';

const pages = filesUnder(PUBLIC)
  .filter((file) => file.endsWith(".html"))
  .map((file) => relative(PUBLIC, file))
  // The demo's own app shell, which only the frame on /demo loads.
  .filter((file) => file !== "assets/index.html");
function hasId(html: string, id: string): boolean {
  return new RegExp(`\\sid="${id}"`).test(html);
}

function attributeValues(html: string, attribute: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${attribute}="([^"]*)"`, "g"))].map(
    (match) => match[1] ?? "",
  );
}

const headerOf = (html: string) =>
  html.match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0] ?? "";
const homeHeader = headerOf(readPage("index.html"));

test("the homepage has the short navigation", () => {
  expect(homeHeader).toContain('aria-controls="main-nav"');
  // The menu's button is an icon, so its name is its label.
  expect(homeHeader).toMatch(/aria-label="Menu"[^>]*><svg/);
  expect([...new Set(attributeValues(homeHeader, "href"))]).toEqual([
    "/",
    "/pricing",
    "/compare/",
    "/docs/",
    "/blog/",
    "https://github.com/dinghy-chat/dinghy",
    "https://app.dinghy.chat",
    "https://app.dinghy.chat/signup",
  ]);
});

test.each(pages)("%s has working links, navigation and metadata", (page) => {
  const html = readPage(page);
  expect(headerOf(html).replace(/ aria-current="(page|location)"/g, "")).toBe(homeHeader);
  if (page !== "support.html" && page !== "demo.html") expect(html).toContain('href="/support"');

  const targets = [...attributeValues(html, "href"), ...attributeValues(html, "src")].filter(
    (target) => !/^(https?:|mailto:)/.test(target),
  );
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    const [path = "", id] = target.split("#");
    const file = path ? fileForPath(path) : join(PUBLIC, page);
    expect(file, `${target} has no file`).toBeDefined();
    if (id && file) expect(hasId(readFileSync(file, "utf8"), id), `${target} has no id`).toBe(true);
  }

  const tags = html.match(/<(script|link|img)\b[^>]*>/g) ?? [];
  const loaded = tags.filter((tag) => !/rel="canonical"/.test(tag) && tag !== WIDGET_TAG);
  for (const tag of loaded) expect(tag).not.toMatch(/\s(src|href)="https?:/);

  // On the demo page the chat's button would cover the demo's own Send button.
  expect(html.split(`${WIDGET_TAG}</script>`)).toHaveLength(page === "demo.html" ? 1 : 2);
  expect(html.split('<script src="/js/analytics.js" async></script>')).toHaveLength(2);

  expect(html).not.toMatch(/\sstyle=/);
  expect(html).not.toMatch(/<style/);
  expect(html).not.toMatch(/\son[a-z]+=/);
  expect(html).not.toMatch(/<script(?![^>]*\s(src=|type="application\/ld\+json"))/);

  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g))
    JSON.parse(json ?? "");

  expect(html).toMatch(/<title>[^<]+<\/title>/);
  expect(html).toMatch(/<meta name="description" content="[^"]+">/);
  expect(html).toMatch(/<link rel="canonical" href="https:\/\/dinghy\.chat\/[^"]*">/);
  const image = html.match(
    /<meta property="og:image" content="https:\/\/dinghy\.chat(\/[^"]+)">/,
  )?.[1];
  expect(image).toBeDefined();
  expect(html).toContain(`<meta name="twitter:image" content="https://dinghy.chat${image}">`);

  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  const skips = levels.filter((level, index) => level > (levels[index - 1] ?? 0) + 1);
  expect(skips).toEqual([]);
});

const docs = pages.filter((page) => page.startsWith("docs/"));
const pageUrl = (page: string) =>
  `https://dinghy.chat/${page.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;

const headers = readFileSync(join(PUBLIC, "_headers"), "utf8");

test("_headers sets the CSP, which allows Dinghy's chat and PostHog, and caches fonts for a year", () => {
  expect(headers).toContain(
    "Content-Security-Policy: default-src 'none'; script-src 'self' https://app.dinghy.chat https://eu-assets.i.posthog.com; style-src 'self'; img-src 'self' data: https://app.dinghy.chat https://img.dinghychat.com; font-src 'self'; connect-src https://app.dinghy.chat https://img.dinghychat.com https://eu.i.posthog.com https://eu-assets.i.posthog.com; worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  expect(headers).toMatch(/\/fonts\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
});

test("the demo's inbox can connect to nothing, as its page says", () => {
  const rule = headers.split("\n/assets/*\n")[1] ?? "";
  expect(rule).toMatch(/^ {2}! Content-Security-Policy\n/);
  expect(rule).toContain("connect-src 'none'");
  // PostHog's replay of the page around it would record what the frame shows.
  const analytics = readFileSync(join(PUBLIC, "js/analytics.js"), "utf8");
  expect(analytics).toContain('RECORDS_REPLAY = !location.pathname.startsWith("/demo")');
  expect(analytics).toContain("disable_session_recording: !RECORDS_REPLAY");
});

const textFiles = filesUnder("site").filter(
  (file) =>
    !file.startsWith(join(PUBLIC, "assets")) &&
    !file.includes(".wrangler") &&
    /\.(html|css|js|toml|txt|svg|md|xml)$|_headers$/.test(file),
);

test("the site copy has no banned words", () => {
  const violations = textFiles.filter((file) => {
    const text = readFileSync(file, "utf8");
    return (
      text.toLowerCase().includes("fee per seat") ||
      (!file.endsWith("OFL.txt") && text.includes("—"))
    );
  });
  expect(violations).toEqual([]);
});

test("the self-hosting page installs and upgrades to the release in compose.yaml", () => {
  const release = readFileSync("compose.yaml", "utf8").match(
    /ghcr\.io\/dinghy-chat\/dinghy:([\d.]+)/,
  )?.[1];
  expect(release).toBeDefined();
  const page = readPage("docs/self-hosting.html");
  expect(page).toContain(`git clone -b v${release} https://github.com/dinghy-chat/dinghy.git`);
  const versions = page.match(/\bv\d+\.\d+\.\d+\b/g) ?? [];
  expect(versions.length).toBeGreaterThanOrEqual(2);
  for (const version of versions) expect(version).toBe(`v${release}`);
});

test("each doc in the sidebar has its page, and its code blocks name a language", () => {
  const sidebar = readPage("docs/index.html").match(/<nav class="docs-side"[\s\S]*?<\/nav>/)?.[0];
  const links = attributeValues(sidebar ?? "", "href");
  expect(links.length).toBeGreaterThanOrEqual(9);
  for (const href of links) expect(href).toMatch(/^\//);
  for (const page of docs) {
    const html = readPage(page);
    const labels = [...html.matchAll(/<div class="terminal-bar"><span>([^<]+)<\/span>/g)];
    for (const [, label] of labels) expect(label, page).not.toBe("Code");
    if (labels.some(([, label]) => label !== "Text"))
      expect(html, page).toMatch(/<span class="(code|term)-[a-z]+/);
  }
});

test("the homepage's first screen offers Cloud, the demo, self-hosting and the agent prompt", () => {
  const hero = readPage("index.html").match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
  // The inbox drawing takes its icons from the page, as links to #i-name.
  const links = attributeValues(hero, "href").filter((href) => !href.startsWith("#i-"));
  expect(links).toEqual(["https://app.dinghy.chat/signup", "/demo", "/docs/self-hosting"]);
  expect(hero).toMatch(/<button class="[^"]*" type="button" data-copy="agent-prompt"/);
  // Crisp's price never stands alone: Dinghy's is in the same line.
  expect(hero).toMatch(/<p class="lede">[^<]*\$45[^<]*\$9\./);
});

test("the old self-host address moves to the docs", () => {
  expect(readFileSync(join(PUBLIC, "_redirects"), "utf8")).toMatch(
    /^\/self-host \/docs\/self-hosting 301$/m,
  );
});

test("/openapi.json goes to the API description of Dinghy Cloud, which llms.txt links too", () => {
  const address = "https://app.dinghy.chat/v1/openapi.json";
  expect(readFileSync(join(PUBLIC, "_redirects"), "utf8")).toContain(
    `\n/openapi.json ${address} 302\n`,
  );
  expect(readFileSync(join(PUBLIC, "llms.txt"), "utf8")).toContain(`](${address})`);
});

test("each docs page is short enough for an agent to read in one go", () => {
  const PAGE_MAX_CHARACTERS = 100_000;
  for (const page of pages.filter((page) => page.startsWith("docs/"))) {
    const text = readPage(page)
      .replace(/<(script|svg)[\s\S]*?<\/\1>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    expect(text.length, page).toBeLessThan(PAGE_MAX_CHARACTERS);
  }
});

test("the homepage and the About page give the company's address", () => {
  const organization = readPage("index.html").match(
    /<script type="application\/ld\+json">([^\n]*"Organization".*?)<\/script>/,
  )?.[1];
  const { address, contactPoint } = JSON.parse(organization ?? "{}");
  expect(contactPoint.email).toBe("hello@dinghy.chat");
  const about = readPage("about.html");
  expect(about).toContain(
    '<meta property="og:image" content="https://dinghy.chat/img/og/about.png">',
  );
  for (const part of [address.streetAddress, address.addressLocality, address.postalCode])
    expect(about).toContain(part);
});

describe("the site's Worker", () => {
  /** Serves the built files as Cloudflare does, for the paths these tests ask for. */
  const ASSETS = {
    async fetch(request: Request): Promise<Response> {
      const file = fileForPath(new URL(request.url).pathname);
      if (file === undefined) return new Response(null, { status: 404 });
      const type = file.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain";
      return new Response(readFileSync(file), { headers: { "content-type": type } });
    },
  };
  const get = (path: string, accept: string) =>
    worker.fetch(new Request(`https://dinghy.chat${path}`, { headers: { accept } }), { ASSETS });

  test("the homepage answers Markdown or HTML, as the client asks", async () => {
    const markdown = await get("/", "text/markdown");
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(markdown.headers.get("vary")).toBe("Accept");
    expect(await markdown.text()).toBe(readPage("llms.txt"));
    const html = await get("/", "text/html,*/*;q=0.8");
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("vary")).toBe("Accept");
    expect(await html.text()).toBe(readPage("index.html"));
  });

  test("a missing page answers 404 in both forms, with links in the Markdown", async () => {
    const markdown = await get("/no-such-page", "text/markdown");
    expect(markdown.status).toBe(404);
    expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await markdown.text()).toContain("](https://dinghy.chat/llms.txt)");
    const html = await get("/no-such-page", "text/html");
    expect(html.status).toBe(404);
    expect(html.headers.get("vary")).toBe("Accept");
    expect(await html.text()).toBe(readPage("404.html"));
  });

  test.each([
    [null, false],
    ["*/*", false],
    ["text/html, text/markdown;q=0.5", false],
    ["text/markdown;q=0", false],
    ["text/markdown", true],
    ["text/markdown, text/html, */*", true],
    ["text/html;q=0.8, text/markdown", true],
  ])("Accept %s: Markdown is %s", (accept, expected) => {
    expect(prefersMarkdown(accept)).toBe(expected);
  });
});

test("llms-full.txt holds every doc, with its page's address", () => {
  const full = readFileSync(join(PUBLIC, "llms-full.txt"), "utf8");
  expect(full.startsWith("# Dinghy docs, in full\n")).toBe(true);
  for (const page of docs) {
    expect(full, page).toContain(`\n\nSource: ${pageUrl(page)}\n`);
  }
  expect(full).not.toMatch(/\]\((?!https?:|mailto:|#)/);
});

test("each doc page has its Markdown at the same address plus .md", () => {
  for (const page of docs) {
    const markdown = readFileSync(join(PUBLIC, page.replace(/\.html$/, ".md")), "utf8");
    expect(markdown, page).toMatch(/^# /);
    expect(markdown, page).toContain(`\n\nSource: ${pageUrl(page)}\n`);
    expect(markdown, page).not.toMatch(/\]\((?!https?:|mailto:|#)/);
  }
});

test("the sitemap lists every page, and robots.txt points to it", () => {
  const sitemap = readFileSync(join(PUBLIC, "sitemap.xml"), "utf8");
  for (const page of pages.filter((page) => page !== "404.html")) {
    expect(sitemap, page).toContain(`<loc>${pageUrl(page)}</loc>`);
  }
  expect(readFileSync(join(PUBLIC, "robots.txt"), "utf8")).toContain(
    "Sitemap: https://dinghy.chat/sitemap.xml",
  );
});

test.each(["index.html", "docs/operator-guide.html", "support.html", "pricing.html"])(
  "%s links to Dinghy Chat in both stores",
  (page) => {
    const links = attributeValues(readPage(page), "href");
    expect(links).toContain("https://apps.apple.com/app/id6836451908");
    expect(links).toContain("https://play.google.com/store/apps/details?id=chat.dinghy.operator");
  },
);

const cloudPlans = [
  ["cloud", "Cloud", 9, 5, 5],
  ["plus", "Cloud Plus", 19, 15, 25],
  ["business", "Cloud Business", 39, 50, 100],
] as const;

test.each(cloudPlans)(
  "%s signup and structured offer match the plan limits",
  (key, name, price, team, storage) => {
    const url = `https://app.dinghy.chat/signup?plan=${key}`;
    for (const page of ["index.html", "pricing.html"]) {
      const card = readPage(page)
        .split('<div class="plan-card')
        .find((part) => part.includes(`href="${url}"`));
      expect(card, page).toContain(`<h3>${name}</h3>`);
      expect(card, page).toContain(`$${price} <span>a month per workspace</span>`);
      expect(card, page).toContain(`<li>${team} teammates</li>`);
      expect(card, page).toContain(`<li>${storage} GB of files</li>`);
    }
    const application = readPage("index.html").match(
      /<script type="application\/ld\+json">([^\n]*"SoftwareApplication".*?)<\/script>/,
    )?.[1];
    const { offers } = JSON.parse(application ?? "{}");
    expect(offers).toHaveLength(4);
    expect(offers).toContainEqual(
      expect.objectContaining({
        name: `Dinghy ${name}`,
        price: String(price),
        priceCurrency: "USD",
        url,
        description: expect.stringContaining(`${team} teammates and ${storage} GB`),
      }),
    );
  },
);

test.each([
  ["pricing", "what-if-my-team-has-more-than-5-people"],
  ["open-source-live-chat", "why-i-made-another-one"],
  ["compare/gorgias-pricing", "what-1-3-and-5-people-pay"],
  ["blog/bring-your-own-ai-agent", "your-agent-connects-through-mcp-or-the-api"],
])("%s keeps links to renamed sections working", (page, id) => {
  expect(readPage(`${page}.html`)).toContain(`id="${id}"`);
});

test("the homepage and pricing page agree on prices, limits and destinations", () => {
  expect(readPage("compare/index.html")).toContain("$9 a month for up to 5 people");
  expect(readPage("compare/index.html")).toContain("5 GB of files kept 12 months");
  expect(readPage("index.html")).toContain('href="/pricing">How billing and plan limits work');
  for (const page of ["index.html", "pricing.html"]) {
    const plans = readPage(page).split('<div class="plan-cards">')[1]?.split("</section>")[0];
    expect(plans, page).toContain("Free");
    expect(plans, page).toContain('href="mailto:hello@dinghy.chat">Contact us</a>');
    expect(plans, page).toContain('class="btn btn-navy" href="/docs/self-hosting"');
  }
});

test("the pricing page explains both Cloud limits and the tools index goes straight to calculators", () => {
  const pricing = readPage("pricing.html");
  expect(pricing).toContain("Need more than 50 teammates or 100 GB of storage?");
  expect(pricing).toContain("workspace owner chooses a plan");
  expect(pricing).toContain("Billing</strong> and selects a new plan in Stripe");
  expect(pricing).toContain("never upgrades your plan automatically");
  expect(pricing).toContain("Chat attachments expire after 12 months");
  expect(pricing).toContain("pending invitations count");
  expect(pricing).toContain("Text chat keeps working");
  expect(pricing).toContain("no overage charges");
  expect(readPage("tools/index.html")).toMatch(
    /<article class="doc story-doc">\s*<h2 id="calculators">/,
  );
});

test("every indexed page has a unique title, description and matching canonical URL", () => {
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const page of pages) {
    const html = readPage(page);
    if (page === "404.html") {
      expect(html).toContain('<meta name="robots" content="noindex">');
      continue;
    }
    const url = pageUrl(page);
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? "";
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1] ?? "";
    expect(titles.has(title), page).toBe(false);
    expect(descriptions.has(description), page).toBe(false);
    titles.add(title);
    descriptions.add(description);
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain(`<meta property="og:url" content="${url}">`);
    expect(html).toContain(`<meta property="og:title" content="${title}">`);
    expect(html).toContain(`<meta property="og:description" content="${description}">`);
    for (const image of html.match(/<img\b[^>]*>/g) ?? []) {
      expect(image, page).toMatch(/ width="\d+"/);
      expect(image, page).toMatch(/ height="\d+"/);
    }
  }
});
