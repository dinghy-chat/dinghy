import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { writeDemo, writeSite } from "../site/build-docs.ts";
import { shareName } from "../site/metadata.ts";
import { CONTENT_PAGES } from "../site/pages.ts";
import worker, { prefersMarkdown } from "../site/worker.ts";
import { fileForPath, filesUnder, PUBLIC, readPage } from "./site-files.ts";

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

describe.each(pages)("%s", (page) => {
  const html = readPage(page);

  test("each internal link and source resolves", () => {
    const targets = [...attributeValues(html, "href"), ...attributeValues(html, "src")].filter(
      (target) => !/^(https?:|mailto:)/.test(target),
    );
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      const [path = "", id] = target.split("#");
      const file = path ? fileForPath(path) : join(PUBLIC, page);
      expect(file, `${target} has no file`).toBeDefined();
      if (id && file)
        expect(hasId(readFileSync(file, "utf8"), id), `${target} has no id`).toBe(true);
    }
  });

  test("it loads scripts, styles and fonts only from this site, and Dinghy's own chat", () => {
    const tags = html.match(/<(script|link|img)\b[^>]*>/g) ?? [];
    const loaded = tags.filter((tag) => !/rel="canonical"/.test(tag) && tag !== WIDGET_TAG);
    for (const tag of loaded) expect(tag).not.toMatch(/\s(src|href)="https?:/);
  });

  // On the demo page the chat's button would cover the demo's own Send button.
  test("it has Dinghy's chat once, except on the demo page", () => {
    expect(html.split(`${WIDGET_TAG}</script>`)).toHaveLength(page === "demo.html" ? 1 : 2);
  });

  test("it loads the site analytics once", () => {
    expect(html.split('<script src="/js/analytics.js" async></script>')).toHaveLength(2);
  });

  test("it has no inline style or handler, which the CSP would block", () => {
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/<style/);
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).not.toMatch(/<script(?![^>]*\s(src=|type="application\/ld\+json"))/);
  });

  test("its structured data parses", () => {
    for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g))
      expect(() => JSON.parse(json ?? "")).not.toThrow();
  });

  test("its head is complete", () => {
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]+">/);
    expect(html).toMatch(/<link rel="canonical" href="https:\/\/dinghy\.chat\/[^"]*">/);
    const image = html.match(
      /<meta property="og:image" content="https:\/\/dinghy\.chat(\/[^"]+)">/,
    )?.[1];
    expect(image).toBeDefined();
    expect(html).toContain(`<meta name="twitter:image" content="https://dinghy.chat${image}">`);
  });

  test("it has one h1, and no heading skips a level", () => {
    const levels = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    const skips = levels.filter((level, index) => level > (levels[index - 1] ?? 0) + 1);
    expect(skips).toEqual([]);
  });
});

const contentPages = CONTENT_PAGES.map(
  ({ path }) => `${path.slice(1)}${path.endsWith("/") ? "index" : ""}.html`,
);

test.each(contentPages)("%s has a share image of its own, at 1200x630", (page) => {
  const image =
    readPage(page).match(
      /<meta property="og:image" content="https:\/\/dinghy\.chat(\/[^"]+)">/,
    )?.[1] ?? "";
  expect(image).toMatch(/^\/img\/og\/[a-z0-9-]+\.png$/);
  const png = readFileSync(join(PUBLIC, image));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});

test("every content page has a scene for its share image", () => {
  const missing = CONTENT_PAGES.map(shareName).filter(
    (name) => !existsSync(join("site/share-art", `${name}.webp`)),
  );
  expect(missing).toEqual([]);
});

test("the share image exists", () => {
  expect(existsSync(join(PUBLIC, "og.png"))).toBe(true);
});

test("_headers sets the CSP, which allows Dinghy's chat and PostHog, and caches fonts for a year", () => {
  const headers = readFileSync(join(PUBLIC, "_headers"), "utf8");
  expect(headers).toContain(
    "Content-Security-Policy: default-src 'none'; script-src 'self' https://app.dinghy.chat https://eu-assets.i.posthog.com; style-src 'self'; img-src 'self' data: https://app.dinghy.chat https://img.dinghychat.com; font-src 'self'; connect-src https://app.dinghy.chat https://img.dinghychat.com https://eu.i.posthog.com https://eu-assets.i.posthog.com; worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  expect(headers).toMatch(/\/fonts\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
});

test("the demo's inbox can connect to nothing, as its page says", () => {
  const headers = readFileSync(join(PUBLIC, "_headers"), "utf8");
  const rule = headers.split("\n/assets/*\n")[1] ?? "";
  expect(rule).toMatch(/^ {2}! Content-Security-Policy\n/);
  expect(rule).toContain("connect-src 'none'");
  // PostHog's replay of the page around it would record what the frame shows.
  expect(readFileSync(join(PUBLIC, "js/analytics.js"), "utf8")).toContain(
    'disable_session_recording: location.pathname.startsWith("/demo")',
  );
});

const textFiles = filesUnder("site").filter(
  (file) =>
    !file.startsWith(join(PUBLIC, "assets")) &&
    !file.includes(".wrangler") &&
    /\.(html|css|js|toml|txt|svg|md|xml)$|_headers$/.test(file),
);

test.each(textFiles.map((file) => relative("site", file)))("%s has no banned words", (file) => {
  const text = readFileSync(join("site", file), "utf8");
  expect(text.toLowerCase()).not.toContain("fee per seat");
  if (!file.endsWith("OFL.txt")) expect(text).not.toContain("—");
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
  const docs = pages.filter((page) => page.startsWith("docs/"));
  const sidebar = readPage("docs/index.html").match(/<nav class="docs-side"[\s\S]*?<\/nav>/)?.[0];
  const links = attributeValues(sidebar ?? "", "href");
  expect(links.length).toBeGreaterThanOrEqual(9);
  for (const href of links) expect(fileForPath(href), href).toBeDefined();
  for (const page of docs) {
    const html = readPage(page);
    const labels = [...html.matchAll(/<div class="terminal-bar"><span>([^<]+)<\/span>/g)];
    for (const [, label] of labels) expect(label, page).not.toBe("Code");
    if (labels.some(([, label]) => label !== "Text"))
      expect(html, page).toMatch(/<span class="(code|term)-[a-z]+/);
  }
});

const headerOf = (page: string) =>
  readPage(page).match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0] ?? "";

test.each(pages)("%s has the same short navigation as the homepage", (page) => {
  const header = headerOf(page).replace(/ aria-current="(page|location)"/g, "");
  expect(header).toBe(headerOf("index.html"));
  expect(header).toContain('aria-controls="main-nav"');
  expect([...new Set(attributeValues(header, "href"))]).toEqual([
    "/",
    "/pricing",
    "/compare/",
    "/docs/",
    "/blog/",
    "https://github.com/dinghy-chat/dinghy",
    "https://app.dinghy.chat",
    "https://app.dinghy.chat/signup",
  ]);
  // The demo page holds the inbox and no footer.
  if (page !== "support.html" && page !== "demo.html")
    expect(readPage(page)).toContain('href="/support"');
  if (page.startsWith("docs/"))
    expect(readPage(page)).toContain('href="https://github.com/dinghy-chat/dinghy"');
});

test("the homepage's first screen offers Cloud, the agent prompt and self-hosting", () => {
  const hero = readPage("index.html").match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
  // The inbox drawing takes its icons from the page, as links to #i-name.
  const links = attributeValues(hero, "href").filter((href) => !href.startsWith("#i-"));
  expect(links).toEqual(["https://app.dinghy.chat/signup", "/docs/self-hosting"]);
  expect(hero).toMatch(/<button class="btn [^"]*" type="button" data-copy="agent-prompt"/);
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
  for (const page of pages.filter((page) => page.startsWith("docs/"))) {
    const path = `/${page.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
    expect(full, page).toContain(`\n\nSource: https://dinghy.chat${path}\n`);
  }
  expect(full).not.toMatch(/\]\((?!https?:|mailto:|#)/);
});

test("each doc page has its Markdown at the same address plus .md", () => {
  for (const page of pages.filter((page) => page.startsWith("docs/"))) {
    const path = `/${page.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
    const markdown = readFileSync(join(PUBLIC, page.replace(/\.html$/, ".md")), "utf8");
    expect(markdown, page).toMatch(/^# /);
    expect(markdown, page).toContain(`\n\nSource: https://dinghy.chat${path}\n`);
    expect(markdown, page).not.toMatch(/\]\((?!https?:|mailto:|#)/);
  }
});

test("the sitemap lists every page, and robots.txt points to it", () => {
  const sitemap = readFileSync(join(PUBLIC, "sitemap.xml"), "utf8");
  for (const page of pages.filter((page) => page !== "404.html")) {
    const path = `/${page.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
    expect(sitemap, `${path} is not in the sitemap`).toContain(
      `<loc>https://dinghy.chat${path}</loc>`,
    );
  }
  expect(readFileSync(join(PUBLIC, "robots.txt"), "utf8")).toContain(
    "Sitemap: https://dinghy.chat/sitemap.xml",
  );
});

/** The pages written in HTML. The others are built from Markdown. */
const staticPages = new Set([
  "index.html",
  "404.html",
  "about.html",
  "demo.html",
  "privacy.html",
  "terms.html",
  "support.html",
]);

test("llms.txt links to each content page at its canonical address", () => {
  const index = readFileSync(join(PUBLIC, "llms.txt"), "utf8");
  for (const page of pages.filter((file) => !staticPages.has(file) && !file.startsWith("docs/"))) {
    const canonical = readPage(page).match(/<link rel="canonical" href="([^"]+)">/)?.[1];
    expect(index, page).toContain(`](${canonical})`);
  }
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
    const pricing = readPage("pricing.html");
    const card = pricing.split('<div class="plan-card').find((part) => part.includes(url));
    expect(card).toContain(`<h3>${name}</h3>`);
    expect(card).toContain(`$${price} <span>a month per workspace</span>`);
    expect(card).toContain(`<li>${team} teammates</li>`);
    expect(card).toContain(`<li>${storage} GB of files</li>`);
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

test("each generated page has breadcrumbs, and a page with an FAQ marks up every question", () => {
  const graphOf = (page: string): { "@type": string; [key: string]: unknown }[] =>
    JSON.parse(
      readPage(page).match(/<script type="application\/ld\+json">(.+?)<\/script>/)?.[1] ?? "{}",
    )["@graph"] ?? [];
  for (const page of pages.filter((page) => !staticPages.has(page))) {
    const breadcrumbs = graphOf(page).find((node) => node["@type"] === "BreadcrumbList");
    const trail = (breadcrumbs?.itemListElement ?? []) as { item: string }[];
    expect(trail[0]?.item, page).toBe("https://dinghy.chat/");
    expect(trail.at(-1)?.item, page).toBe(
      readPage(page).match(/<link rel="canonical" href="([^"]+)">/)?.[1],
    );
    for (const { item } of trail)
      expect(fileForPath(item.replace("https://dinghy.chat", "")), item).toBeDefined();
  }
  const faq = graphOf("compare/intercom-pricing.html").find((node) => node["@type"] === "FAQPage");
  const questions = (faq?.mainEntity ?? []) as { name: string; acceptedAnswer: { text: string } }[];
  const markdown = readFileSync("site/content/compare/intercom-pricing.md", "utf8");
  expect(questions.map((question) => question.name)).toEqual(
    [...(markdown.split("\n## FAQ\n")[1] ?? "").matchAll(/^### (.+)$/gm)].map((match) => match[1]),
  );
  expect(questions[0]?.acceptedAnswer.text).toMatch(/^Essential is \$29 a seat a month/);

  const pricing = graphOf("pricing.html").find((node) => node["@type"] === "FAQPage");
  const answers = pricing?.mainEntity as typeof questions;
  expect(answers.map((answer) => answer.name)).toEqual(
    [
      ...(readPage("pricing.html").split('class="plan-questions"').at(-1) ?? "").matchAll(
        /<summary>(.*?)<\/summary>/g,
      ),
    ].map((match) => match[1]?.replace(/<[^>]+>/g, "")),
  );
  expect(answers[1]?.acceptedAnswer.text).toContain("no overage charges");
});

test("every post appears in its topic and links back to the blog", () => {
  const blog = readPage("blog/index.html");
  expect(blog).toContain('"@type":"CollectionPage"');
  for (const post of CONTENT_PAGES.filter(
    (page) => page.group === "Blog" && page.path !== "/blog/",
  )) {
    expect(post.topic).toBeTruthy();
    expect(blog).toContain(`href="${post.path}" data-topic="${post.topic}"`);
    expect(blog).toContain(`>${post.topic}</button>`);
    const html = readPage(`${post.path.slice(1)}.html`);
    expect(html).toContain('class="back-link" href="/blog/"');
    expect(html).toContain('"author":{"@type":"Person"');
    expect(html).toContain('class="story-cta"');
  }
  expect(readPage("tools/uptime-calculator.html")).toContain('"@type":"WebApplication"');
});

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
    for (const detail of [
      "$9",
      "Free",
      "5 teammates",
      "5 GB",
      "15 teammates",
      "25 GB",
      "50 teammates",
      'href="mailto:hello@dinghy.chat">Contact us</a>',
      "100 GB",
      "$19",
      "$39",
      'href="/docs/self-hosting"',
    ]) {
      expect(plans, page).toContain(detail);
    }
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
    const path = page.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
    const url = `https://dinghy.chat/${path}`;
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

test("page metadata distinguishes blog posts, docs and free tools", () => {
  expect(readPage("blog/proactive-live-chat.html")).toContain('"@type":"BlogPosting"');
  expect(readPage("docs/add-to-your-site.html")).toContain('"@type":"TechArticle"');
  expect(readPage("tools/index.html")).toContain('"@type":"CollectionPage"');
  expect(readPage("tools/nps-calculator.html")).toContain('"@type":"Offer","price":"0"');
});

test("comparison buttons go to the right import guide without repeating it under Keep reading", () => {
  for (const file of contentPages.filter(
    (name) => name.startsWith("switch/") && !name.endsWith("/index.html"),
  )) {
    const name = file.slice("switch/".length, -".html".length);
    const html = readPage(`compare/${name}.html`);
    const [main, related] = html.split('<section class="story-next"');
    expect(main, name).toContain(`class="btn btn-navy" href="/switch/${name}"`);
    expect(related, name).not.toContain(`href="/switch/${name}"`);
  }
});

test.each([
  ["templates/canned-responses", "/docs/operator-guide#saved-replies"],
  ["tools/nps-calculator", "/tools/csat-calculator"],
  ["tools/aht-calculator", "/tools/staffing-calculator"],
  ["compare/intercom-pricing", "/switch/intercom"],
  ["blog/proactive-live-chat", "/docs/operator-guide#send-campaigns"],
  ["blog/bring-your-own-ai-agent", "/docs/agents#drafts-first-then-send-directly"],
  ["guides/wordpress", "/docs/add-to-your-site#test-a-message-both-ways"],
])("%s points readers to the next task", (file, href) => {
  const card = readPage(`${file}.html`).match(/<aside class="story-cta\b[\s\S]*?<\/aside>/)?.[0];
  expect(card).toContain(`href="${href}"`);
});
