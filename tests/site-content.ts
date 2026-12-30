import { hash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { shareName } from "../site/metadata.ts";
import { CONTENT_PAGES, DOCS_PAGES, PUBLIC } from "../site/pages.ts";
import { fileForPath, readPage } from "./site-files.ts";

const contentFile = ({ path }: { path: string }) =>
  `${path.slice(1)}${path.endsWith("/") ? "index" : ""}.html`;
const contentPages = CONTENT_PAGES.map(contentFile);
const docs = DOCS_PAGES.map(contentFile);

test.each(CONTENT_PAGES)("$path has a share image of its own, at 1200x630", (page) => {
  const image = `/img/og/${shareName(page)}.png`;
  expect(image).toMatch(/^\/img\/og\/[a-z0-9-]+\.png$/);
  expect(readPage(contentFile(page))).toContain(
    `<meta property="og:image" content="https://dinghy.chat${image}">`,
  );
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

test("llms.txt links to each content page at its canonical address", () => {
  const index = readFileSync(join(PUBLIC, "llms.txt"), "utf8");
  for (const page of contentPages) {
    const canonical = readPage(page).match(/<link rel="canonical" href="([^"]+)">/)?.[1];
    expect(index, page).toContain(`](${canonical})`);
  }
});

test("each generated page has breadcrumbs, and a page with an FAQ marks up every question", () => {
  const graphOf = (page: string): { "@type": string; [key: string]: unknown }[] =>
    JSON.parse(
      readPage(page).match(/<script type="application\/ld\+json">(.+?)<\/script>/)?.[1] ?? "{}",
    )["@graph"] ?? [];
  for (const page of [...docs, ...contentPages]) {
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
  expect(answers[1]?.acceptedAnswer.text).toContain("free for 14 days");
  expect(answers[2]?.acceptedAnswer.text).toContain("no overage charges");
});

test("readers can subscribe to all posts in publication order, even after an edit", () => {
  const alternate = 'rel="alternate" type="application/rss+xml" href="/blog/feed.xml"';
  const blog = readPage("blog/index.html");
  expect(blog).toContain('href="/blog/feed.xml">Subscribe via RSS</a>');
  expect(readPage("index.html")).toContain(alternate);
  expect(blog).toContain(alternate);
  const items = readPage("blog/feed.xml").match(/<item>[\s\S]*?<\/item>/g) ?? [];
  const posts = CONTENT_PAGES.filter((page) => page.topic);
  expect(items).toHaveLength(posts.length);
  const dates = items.map((item) => item.match(/<pubDate>(.+)<\/pubDate>/)?.[1]);
  expect(dates).toEqual(
    posts
      .map((post) => post.date ?? "")
      .sort()
      .reverse()
      .map((date) => new Date(date).toUTCString()),
  );
  for (const post of posts) {
    const url = `https://dinghy.chat${post.path}`;
    const item = items.find((entry) => entry.includes(`<link>${url}</link>`));
    expect(item).toContain(`<guid>${url}</guid>`);
    expect(item).toContain(`<pubDate>${new Date(post.date ?? "").toUTCString()}</pubDate>`);
    expect(readPage(`${post.path.slice(1)}.html`)).toContain(alternate);
  }
});

test("each blog post has its own thumbnail, share scene and article illustrations", () => {
  const owners = new Map<string, string>();
  for (const page of CONTENT_PAGES) {
    const inline = [
      ...readPage(contentFile(page)).matchAll(/<img class="illustration" src="([^"]+)"/g),
    ];
    if (page.topic) {
      expect(page.image, page.path).toBeTruthy();
      expect(inline.length, page.path).toBeGreaterThan(0);
    }
    const files = [join("site/share-art", `${shareName(page)}.webp`)];
    if (page.image) files.push(join(PUBLIC, "img/illustrations/cards", `${page.image}.webp`));
    for (const [, src] of inline) if (src) files.push(join(PUBLIC, src));
    for (const file of files) {
      const digest = hash("sha256", readFileSync(file));
      const previous = owners.get(digest);
      if (page.topic || previous?.startsWith("/blog/")) {
        expect(previous, `${page.path} reuses ${file} from ${previous}`).toBeUndefined();
      }
      owners.set(digest, page.path);
    }
  }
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
