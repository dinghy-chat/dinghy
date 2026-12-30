/**
 * The Site workflow builds the homepage from site/home/ and the other pages from
 * docs/, site/static/ and site/content/. Run `bun run docs:build` before previewing the site locally.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALL_PAGES, CONTENT_PAGES, DOCS_PAGES, frontMatter, GROUPS, ILLUSTRATIONS,
  isIndex, OWNED_DIRS, type Page, PUBLIC, REPO, rewriteLink, SITE,
} from "./pages.ts";
import { escape, plain, render, type Rendered } from "./markdown.ts";
import { head, staticHead } from "./metadata.ts";
import { homeStylesheet, stylesheet } from "./styles.ts";
import { docNext, nextStep, type Step } from "./next-steps.ts";
import { buildDemo } from "../apps/operator/build.ts";
import { UPDATES, type UpdateKind } from "../apps/operator/src/updates.ts";

const fileFor = (path: string) => join(PUBLIC, path.endsWith("/") ? `${path}index.html` : `${path}.html`);

const ICON_CHEVRON =
  '<svg width="18" height="18" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path class="duo" d="M208,96l-80,80L48,96Z"/><path d="M215.39,92.94A8,8,0,0,0,208,88H48a8,8,0,0,0-5.66,13.66l80,80a8,8,0,0,0,11.32,0l80-80A8,8,0,0,0,215.39,92.94ZM128,164.69,67.31,104H188.69Z"/></svg>';

const MONTHS = "January February March April May June July August September October November December".split(" ");
const longDate = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return `${MONTHS[(month ?? 1) - 1]} ${day}, ${year}`;
};

function homePart(file: string): string {
  return readFileSync(join("site/home", file), "utf8").trimEnd().replace(
    /^ *<!-- include ([a-z-]+\.html) -->$/gm,
    (_, part: string) => homePart(part),
  );
}

export const HOME = homePart("index.html") + "\n";

function homeFragment(pattern: RegExp): string {
  const match = HOME.match(pattern);
  if (!match) throw new Error(`Missing homepage markup for ${pattern}`);
  return match[0].replaceAll('href="#', 'href="/#');
}

const HEADER = homeFragment(/  <header class="site-header">[\s\S]*?<\/header>/);
const SITE_FOOTER = homeFragment(/  <footer class="site-footer"[\s\S]*?<\/footer>/);

function header(page: Page): string {
  const section =
    page.kind === "docs" ? "/docs/" : page.group === "Blog" ? "/blog/" : page.group === "Compare" ? "/compare/" : page.path;
  const current = page.path === section ? "page" : "location";
  return HEADER.replaceAll(`href="${section}"`, `href="${section}" aria-current="${current}"`);
}

function footer(path: string): string {
  const github = path.startsWith("/docs/") ? `\n        <a href="${REPO}">GitHub</a>` : "";
  const support = path === "/support" ? "" : '\n        <a href="/support">Support</a>';
  return `  <footer>
    <div class="sand">
      <div class="wrap sand-row">
        <a class="maker" href="https://x.com/JulienCoulaud" target="_blank" rel="noopener"><img src="/img/julien.webp" width="32" height="32" alt=""><span>Made by <b>@JulienCoulaud</b></span></a>${github}${support}
        <a class="sand-mail" href="mailto:hello@dinghy.chat">hello@dinghy.chat</a>
      </div>
    </div>
  </footer>`;
}

/** The docs sidebar, with a link to the changelog, which is a content page. */
function pageList(current: Page): string {
  const groups = [...new Set(DOCS_PAGES.map((page) => page.group))];
  const lists = groups
    .map((group) => {
      const links = DOCS_PAGES.filter((page) => page.group === group)
        .map((page) => {
          const here = page === current ? ' aria-current="page"' : "";
          return `<li><a href="${page.path}"${here}>${page.nav}</a></li>`;
        })
        .join("\n          ");
      const title = group ? `\n        <p class="docs-group">${group}</p>` : "";
      return `${title}\n        <ul>\n          ${links}\n        </ul>`;
    })
    .join("");
  return `${lists}\n        <p class="docs-group">Updates</p>\n        <ul>\n          <li><a href="/changelog/">What's new</a></li>\n        </ul>`;
}

const BAND = (heading: string, lede: string, meta: string, extra = "") => `    <section class="docs-band${extra ? ` ${extra}` : ""}" data-hero data-pause-offscreen>
      <div class="docs-grid docs-band-grid">
        <div class="docs-band-text">
          ${heading}
          ${lede ? `<p class="lede">${lede}</p>` : ""}${meta}
        </div>
      </div>
      <div class="water docs-water" data-scene="band" aria-hidden="true">
        <canvas data-water-back></canvas>
        <div class="water-boats" data-boats></div>
        <canvas data-water-front></canvas>
      </div>
    </section>`;

const STATIC_PAGES = ["/demo", "/about", "/terms", "/privacy", "/support", "/404"];

function buildStatic(path: string): string {
  const file = `site/static${path}.html`;
  const { meta, body } = frontMatter(readFileSync(file, "utf8"));
  const { title, description, heading, updated } = meta;
  if (!title || !description) throw new Error(`${file} needs a title and description`);
  const lede = updated ? `${description} Last updated on ${updated}.` : description;
  const main = heading ? `  <main id="main" class="reading-page">
${BAND(`<h1>${escape(heading)}</h1>`, escape(lede), "")}

    <div class="wrap legal-body">
      <article class="doc legal-doc">
${body.trimEnd()}
      </article>
    </div>
  </main>` : body.trimEnd();
  return `${staticHead(path, title, description)}
<body${path === "/demo" ? ' class="demo-page"' : ""}>
  <a class="skip-link" href="#main">Skip to the content</a>

${HEADER}

${main}${path === "/demo" ? "" : `\n\n${footer(path)}`}
</body>
</html>
`;
}

/** A content page's title, from its Markdown, for the cards that link to it. */
export function headingOf(page: Page): string {
  const { body } = frontMatter(readFileSync(page.file, "utf8"));
  return (body.match(/^# (.+)$/m)?.[1] ?? page.nav).replace(/[`*_]/g, "");
}

const minutesToRead = (page: Page) => {
  const { body } = frontMatter(readFileSync(page.file, "utf8"));
  return Math.max(1, Math.round(body.split(/\s+/).length / 230));
};

/** The pages of a group, in reading order. Blog posts go newest first. */
function groupPages(group: string): Page[] {
  const pages = CONTENT_PAGES.filter((page) => page.group === group && !isIndex(page));
  return group === "Blog"
    ? pages.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.order - a.order)
    : pages;
}

const KIND_TEXT: Record<UpdateKind, string> = {
  feature: "New feature",
  improvement: "Improvement",
  fix: "Fix",
};

/** The operator app's What's new, newest first, for the changelog page. */
function updatesList(): string {
  const months = Map.groupBy(UPDATES, (update) => update.date.slice(0, 7));
  const links: string[] = [];
  const sections: string[] = [];
  for (const [month, entries] of months) {
    const name = longDate(`${month}-01`).replace(" 1,", "");
    links.push(`<a href="#month-${month}">${name}</a>`);
    sections.push(`<h2 id="month-${month}">${name}</h2>`);
    for (const update of entries) {
      const docs = update.docs ? `<p><a href="/docs/${update.docs}">Read the docs</a></p>` : "";
      sections.push(`<section class="update" id="${update.id}">
          <h3><a class="heading-link" href="#${update.id}">${escape(update.title)}</a></h3>
          <p class="doc-meta"><time datetime="${update.date}">${longDate(update.date)}</time> · ${KIND_TEXT[update.kind]}</p>
          <p>${escape(update.text)}</p>${docs}
        </section>`);
    }
  }
  return `<nav class="jump-links" aria-label="Months">${links.join("")}</nav>\n${sections.join("\n")}`;
}

const CARD_ACTION: Record<string, string> = {
  Compare: "Compare",
  "Free tools": "Open the tool",
  Templates: "Get the templates",
  "Use cases": "See how",
  "Install guides": "Open the guide",
  "Switch to Dinghy": "Read the guide",
  Blog: "Read the post",
  "Why Dinghy": "Read more",
};

/** The size of every card illustration, which site/public/img/illustrations/cards holds at one size. */
const CARD_IMAGE = [600, 400] as const;

function cards(pages: Page[], from?: Page): string {
  const items = pages
    .map((page) => {
      const title = page.group === "Install guides" || page.kind === "docs" ? page.nav : headingOf(page);
      const kicker =
        page.group === "Blog" && page.date
          ? `${longDate(page.date)} · ${minutesToRead(page)} min read`
          : from && from.group !== page.group
            ? (Object.hasOwn(CARD_ACTION, page.group) ? page.group : "")
            : "";
      const logo = page.logo
        ? `\n          <img class="card-logo" src="/img/logos/${page.logo}.svg" width="28" height="28" alt="">`
        : "";
      const image = page.image
        ? `\n          <span class="card-image"><img src="${ILLUSTRATIONS}cards/${page.image}.webp" width="${CARD_IMAGE[0]}" height="${CARD_IMAGE[1]}" alt="" loading="lazy"></span>`
        : "";
      const top = `${image}${logo}${kicker ? `\n          <span class="card-kicker">${escape(kicker)}</span>` : ""}`;
      const stat = page.stat
        ? `<span class="card-stat"><span>${escape(page.stat)}</span>${/^(\$|Free)/.test(page.stat) ? '<span class="card-stat-us">Dinghy $9</span>' : ""}</span>`
        : "";
      return `<a class="card" href="${page.path}"${page.topic ? ` data-topic="${escape(page.topic)}"` : ""}>
${top}
          <span class="card-title">${escape(title)}</span>
          <span class="card-text">${escape(page.card ?? page.description ?? "")}</span>${stat}
          <span class="card-go">${CARD_ACTION[page.group] ?? "Read"}<span aria-hidden="true"> &rarr;</span></span>
        </a>`;
    })
    .join("\n        ");
  return `<div class="cards">\n        ${items}\n      </div>`;
}

/** Lead with the next task. Blog posts stay within their topic unless the author picks a guide. */
function related(page: Page): Page[] {
  const topic = page.topic;
  if (topic) {
    if (page.related) return page.related.map((path) => {
      const match = ALL_PAGES.find((other) => other.path === path);
      if (!match) throw new Error(`Missing related page ${path}`);
      return match;
    });
    return groupPages("Blog").filter((other) => other !== page && other.topic === topic);
  }
  const pool = page.group === "Why Dinghy"
    ? CONTENT_PAGES.filter((other) => other.group === page.group || other.path === "/compare/" || other.path === "/for/")
    : groupPages(page.group);
  const at = pool.indexOf(page);
  return [...pool.slice(at + 1), ...pool.slice(0, Math.max(at, 0))];
}

function nextStepCard(step: Step): string {
  const [title, detail, action, href] = step;
  return `<aside class="story-cta" aria-label="Next step">
        <div><p class="story-cta-title">${escape(title)}</p><p>${escape(detail)}</p></div>
        <a class="btn btn-navy" href="${escape(href)}">${escape(action)}</a>
      </aside>`;
}

/** The three steps to leave another tool, under a page that compares it with Dinghy. */
function moveCard(guide: Page): string {
  return `<aside class="story-cta move-card" aria-label="Next step">
        <p class="story-cta-title">Switch from ${escape(guide.nav)} in 3 steps</p>
        <ol>
          <li><b>Import your data</b>You need: ${escape(guide.card ?? "")}</li>
          <li><b>Swap the widget</b>Remove the ${escape(guide.nav)} code from your site and paste the Dinghy tag.</li>
          <li><b>Test both directions</b>Send a message from a private window, and answer it from the inbox.</li>
        </ol>
        <a class="btn btn-navy" href="${escape(guide.path)}">See the switching steps</a>
      </aside>`;
}

const toolLogo = (page: Page) => page.path.slice("/compare/".length).replace("tawk-to", "tawkto");

function versusPrices(page: Page, { name, prices }: NonNullable<Page["versus"]>): string {
  const rows = prices
    .map(({ size, price }) => `<tr><th scope="row">${escape(size)}</th><td>$9</td><td>${escape(price)}</td></tr>`)
    .join("\n            ");
  return `<table class="versus-prices">
          <caption>What you pay each month</caption>
          <thead><tr><td></td>
            <th scope="col"><img src="/favicon.svg" width="34" height="34" alt="">Dinghy</th>
            <th scope="col"><svg width="34" height="34" aria-hidden="true"><use href="/img/import-tools.svg#${toolLogo(page)}"/></svg>${escape(name)}</th></tr></thead>
          <tbody>
            ${rows}
          </tbody>
        </table>`;
}

function versusBand(page: Page, versus: NonNullable<Page["versus"]>, title: string, meta: string): string {
  return `<div class="versus${versus.prices.length ? "" : " versus-text-only"}">
          <div>
            ${title}
            <p class="lede">${escape(versus.verdict)}</p>
            <div class="versus-actions">
              <a class="btn btn-navy btn-large" href="https://app.dinghy.chat/signup">Start free trial</a>
              <a class="btn btn-white btn-large" href="/compare/">Compare all prices</a>
            </div>${meta}
          </div>
          ${versus.prices.length ? versusPrices(page, versus) : ""}
        </div>`;
}

/** Puts the "Pick Dinghy if" and "Pick the other if" lists side by side. */
const pairPicks = (html: string) =>
  html.replace(
    /(<h2 id="pick-dinghy-if">[\s\S]*?<\/ul>)\s*(<h2 id="pick-[\s\S]*?<\/ul>)/,
    '<div class="picks"><section>$1</section><section>$2</section></div>',
  );

function blogFeed(): string {
  const items = groupPages("Blog").map((post) => {
    const url = escape(SITE + post.path);
    if (!post.date || !Number.isFinite(Date.parse(post.date))) throw new Error(`${post.file} needs a publication date`);
    return `    <item>
      <title>${escape(headingOf(post))}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <pubDate>${new Date(post.date).toUTCString()}</pubDate>
      <description>${escape(post.description ?? "")}</description>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>The Dinghy blog</title>
    <link>${SITE}/blog/</link>
    <atom:link href="${SITE}/blog/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Practical advice for small support teams and notes on building open-source live chat.</description>
    <language>en</language>
${items.join("\n")}
  </channel>
</rss>
`;
}

function blogIndex(): string {
  const posts = groupPages("Blog");
  const topics = [...new Set(posts.map((page) => page.topic))];
  const buttons = ["Latest", ...topics].map((topic) => {
    if (!topic) throw new Error("Every blog post needs a topic");
    return `<button type="button" aria-pressed="${topic === "Latest"}">${escape(topic)}</button>`;
  });
  return `<div class="blog-topics" role="group" aria-label="Filter posts" hidden>${buttons.join("")}</div>
    <p class="visually-hidden" data-post-count role="status"></p>
    ${cards(posts)}`;
}

function contents(links: string): string {
  return `<details class="contents"><summary>On this page ${ICON_CHEVRON}</summary>
    <nav aria-label="Page sections"><ol>${links}</ol></nav></details>`;
}

function sectionLinks(doc: Rendered): string {
  return doc.sections.map(({ id, text }) => `<li><a href="#${id}">${escape(text)}</a></li>`).join("\n");
}

const logoTile = (page: Page) =>
  page.logo
    ? `<span class="band-logo"><img src="/img/logos/${page.logo}.svg" width="36" height="36" alt=""></span>\n          `
    : "";

/** A blog post, comparison, use case or guide: one reading column, then what to read next. */
function buildStory(page: Page): { html: string; images: string[] } {
  const doc = render(page);
  const description = page.description ?? plain(doc.lede);
  const index = isIndex(page);
  const pricing = page.path === "/pricing";
  const wide = index || ["Compare", "Free tools", "Templates"].includes(page.group);
  let meta = "";
  if (page.group === "Blog" && !index && page.date)
    meta = `<a href="https://x.com/JulienCoulaud">Julien Coulaud</a> · ${longDate(page.date)} · ${minutesToRead(page)} min read`;
  if (page.topic && page.updated && page.updated !== page.date) meta += ` · Updated ${longDate(page.updated)}`;
  if (page.priceChecked) meta += `${meta ? " · " : ""}Prices checked ${longDate(page.priceChecked)}`;
  const metaLine = meta ? `\n          <p class="doc-meta">${meta}</p>` : "";
  const parent = page.path.slice(0, page.path.lastIndexOf("/") + 1);
  const trail = !index && parent !== "/"
    ? `<a class="back-link" href="${parent}">← ${page.topic ? "All posts" : page.group}</a>`
    : "";
  const showContents = !index && !pricing && doc.sections.length >= 5 && !["Templates", "Free tools"].includes(page.group);
  const intro = index && page.group === "Blog" ? escape(description) : doc.lede;
  let body = pairPicks(doc.html.trim()).replace("<!-- blog -->", blogIndex);
  body = body.replace("<!-- updates -->", updatesList);
  body = body.replace(/<!-- home ([a-z-]+\.html) -->/g, (_, file: string) => homePart(file));
  body = body.replace(/<!-- pages(?: (\d+)-(\d+))? -->/g, (_, from?: string, to?: string) =>
    cards(
      groupPages(page.group).filter(
        (other) => from === undefined || (other.order >= Number(from) && other.order <= Number(to)),
      ),
    ),
  );
  const guidePath = page.path.replace("/compare/", "/switch/").replace(/-(pricing|alternatives)$/, "");
  const guide = page.group === "Compare" && !index
    ? CONTENT_PAGES.find((other) => other.path === guidePath)
    : undefined;
  const step = guide ? undefined : nextStep(page.path, page.topic ?? page.group);
  const destination = step?.[3].split("#")[0];
  const next = index || pricing ? [] : related(page).filter((other) => other.path !== destination).slice(0, 3);
  const nextBlock = next.length
    ? `\n      <section class="story-next" aria-labelledby="next-title">
        <h2 id="next-title">Keep reading</h2>
        ${cards(next, page)}
      </section>`
    : "";
  const title = `${trail}${logoTile(page)}\n          <h1>${doc.title}</h1>`;
  const band = page.versus
    ? BAND(versusBand(page, page.versus, title, metaLine), "", "", "story-band")
    : BAND(title, intro, metaLine, "story-band");
  const html = `${head(page, doc, description)}
<body>
  <a class="skip-link" href="#main">Skip to the content</a>

${header(page)}

  <main id="main" class="${pricing ? "pricing-page" : wide ? "collection-page" : "reading-page"}">
${band}

    <div class="story${page.path === "/blog/" ? " blog-index" : ""}">
      ${showContents ? contents(sectionLinks(doc)) : ""}
      <article class="${pricing ? "pricing-content" : "doc story-doc"}">
${body}
      </article>
${guide ? moveCard(guide) : step ? nextStepCard(step) : ""}${nextBlock}
    </div>
    <p class="visually-hidden" role="status" data-copy-status></p>
  </main>

${SITE_FOOTER}
</body>
</html>
`;
  return { html, images: doc.images };
}

function buildPage(page: Page): { html: string; images: string[] } {
  if (page.kind === "content") return buildStory(page);
  const next = docNext[page.path];
  const doc = render(page);
  const description = page.description ?? plain(doc.lede);
  const toc = sectionLinks(doc);
  const home = page.path === "/docs/";
  const html = `${head(page, doc, description)}
<body>
  <a class="skip-link" href="#main">Skip to the content</a>

${header(page)}

  <main id="main" class="docs-page">
${BAND(`<h1>${doc.title}</h1>`, page.description ? escape(page.description) : doc.lede, "")}

    <div class="docs-grid docs-body${home ? " docs-home" : ""}">
      <details class="docs-menu">
        <summary><span class="docs-menu-label">Docs</span><b>${page.nav}</b>${ICON_CHEVRON}</summary>
        <nav aria-label="Docs pages">${pageList(page)}
        </nav>
      </details>
      <nav class="docs-side" aria-label="Docs">${pageList(page)}
      </nav>
      <article class="doc">
${toc ? contents(toc) : ""}
${doc.html.trim()}${next ? `
        <a class="doc-next" href="${escape(next[1])}">${escape(next[0])} <span aria-hidden="true">→</span></a>` : ""}
      </article>
      <aside class="docs-toc" aria-label="On this page">
        <p class="docs-group">On this page</p>
        <ol>
          ${toc}
        </ol>
      </aside>
    </div>
    <p class="visually-hidden" role="status" data-copy-status></p>
  </main>

${footer(page.path)}
</body>
</html>
`;
  return { html, images: doc.images };
}

/** A doc's Markdown with its relative links made absolute, as a file outside the site reads them. */
function absoluteLinks(markdown: string, page: Page): string {
  return markdown.replace(/(\]\()([^)\s]+)\)/g, (_match, open: string, href: string) => {
    const target = rewriteLink(href, page);
    return `${open}${target.startsWith("/") ? SITE + target : target})`;
  });
}

/** A doc as Markdown, with its page's address and absolute links, for an agent to read. */
function docMarkdown(page: Page): string {
  const [title = "", ...rest] = readFileSync(page.file, "utf8").split("\n");
  const body = absoluteLinks(rest.join("\n").trim(), page);
  return `${title}\n\nSource: ${SITE}${page.path}\n\n${body}\n`;
}

/** Where a doc's Markdown is served: its page's address plus `.md`, and `/docs/index.md` for the docs home. */
const markdownPathFor = (page: Page) => (page.path.endsWith("/") ? `${page.path}index.md` : `${page.path}.md`);

/** Every doc in sidebar order, in one Markdown file, as llmstxt.org suggests for llms-full.txt. */
function llmsFull(): string {
  const docs = DOCS_PAGES.map(docMarkdown);
  const header = `# Dinghy docs, in full

> Dinghy is a small, open-source live support chat. This file holds every page of its docs, from ${REPO}/tree/main/docs. The short index is ${SITE}/llms.txt.
`;
  return [header, ...docs].join("\n---\n\n");
}

/** Every page on the site, for search engines. The 404 page is left out. */
function sitemap(): string {
  const entries = [
    ...["/", ...STATIC_PAGES].filter((path) => path !== "/404").map((path) => ({ path, updated: undefined as string | undefined })),
    ...ALL_PAGES.map((page) => ({ path: page.path, updated: page.updated })),
  ]
    .map(({ path, updated }) => {
      const lastmod = updated ? `<lastmod>${updated}</lastmod>` : "";
      return `  <url><loc>${SITE}${path}</loc>${lastmod}</url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

/** llms.txt: site/llms.md, which already points to the docs, with a link to every content page before its Optional section. */
function llms(): string {
  const [intro = "", optional] = readFileSync("site/llms.md", "utf8").trim().split("\n## Optional\n");
  const lists = GROUPS.map(([, group]) => {
    const links = CONTENT_PAGES.filter((page) => page.group === group)
      .map((page) => `- [${page.nav}](${SITE}${page.path}): ${page.description}`)
      .join("\n");
    return `## ${group}\n\n${links}`;
  });
  const tail = optional === undefined ? [] : [`## Optional\n${optional}`];
  return `${[intro.trim(), ...lists, ...tail].join("\n\n")}\n`;
}

export function buildSite(): Map<string, string | Buffer> {
  const files = new Map<string, string | Buffer>();
  files.set(fileFor("/"), HOME);
  for (const path of STATIC_PAGES) files.set(fileFor(path), buildStatic(path));
  files.set(join(PUBLIC, "css/site.css"), stylesheet());
  files.set(join(PUBLIC, "css/home.css"), homeStylesheet());
  files.set(join(PUBLIC, "img/import-tools.svg"), readFileSync("apps/operator/public/import-tools.svg"));
  for (const page of ALL_PAGES) {
    const { html, images } = buildPage(page);
    files.set(fileFor(page.path), html);
    for (const image of images) files.set(join(PUBLIC, image), readFileSync(image));
  }
  files.set(join(PUBLIC, "blog/feed.xml"), blogFeed());
  files.set(join(PUBLIC, "sitemap.xml"), sitemap());
  files.set(join(PUBLIC, "llms.txt"), llms());
  files.set(join(PUBLIC, "llms-full.txt"), llmsFull());
  for (const page of DOCS_PAGES) files.set(join(PUBLIC, markdownPathFor(page)), docMarkdown(page));
  return files;
}

export function writeSite(): number {
  for (const dir of OWNED_DIRS) rmSync(dir, { recursive: true, force: true });
  const files = buildSite();
  for (const [path, contents] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  return files.size;
}

/** Writes the inbox that /demo shows in a frame. The app asks for its files under /assets/. */
export async function writeDemo(): Promise<void> {
  const outdir = join(PUBLIC, "assets");
  rmSync(outdir, { recursive: true, force: true });
  await buildDemo(outdir);
}

if (import.meta.main) {
  await writeDemo();
  console.log(`Wrote ${writeSite()} files and the demo to ${PUBLIC}.`);
}
