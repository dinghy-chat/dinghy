import { createHash } from "node:crypto";
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import type { ArticleHeading } from "../../../../packages/widget/src/article-markdown.ts";
import { textOn } from "../../../../packages/widget/src/launcher.ts";
import { directionOf, homePath, languageTag, localeName } from "./addresses.ts";
import type { Frame, ShownArticle, ShownCollection } from "./content.ts";
import { filled, siteText, wordsLocale } from "./text.ts";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** One help center as one request reached it. */
export interface Site {
  frame: Frame;
  /** The address that search engines use, with no slash at its end. */
  base: string;
  /** The server's own address, which has the widget. */
  publicOrigin: string;
  isSearchable: boolean;
  logoUrl: string | null;
  /** The address of a page here, from its path. */
  link(path: string): string;
}

/** The hash of the page's own files, so a release changes their addresses. */
export interface AssetVersions {
  css: string;
  js: string;
}

export interface Crumb {
  name: string;
  path: string;
}

export interface Shell {
  locale: string;
  /** The page's own title, before the help center's name. */
  title: string;
  description?: string;
  /** The page's path, or null for one that no search engine should keep, such as a search. */
  path: string | null;
  type?: "website" | "article";
  crumbs?: Crumb[];
  /** This page in its languages. A language without it goes to its home page. */
  translations?: { locale: string; path: string }[];
  /** The Markdown copy's path, for agents. */
  markdownPath?: string;
  /** The home page, whose search is large. */
  isHome?: boolean;
  query?: string;
  main: Html;
}

const DEFAULT_BRAND = "#0b2239";

/** The team's color as a style element, whose hash the page's policy names. */
function brandStyle(primary: string | null) {
  const brand = primary ?? DEFAULT_BRAND;
  const css = `:root{--brand:${brand};--on-brand:${textOn(brand)}}`;
  return { css, hash: createHash("sha256").update(css).digest("base64") };
}

export function pagePolicy(site: Site, frames: string[], uploadsOrigin: string | undefined) {
  const { publicOrigin, frame } = site;
  const files = uploadsOrigin === undefined ? "" : ` ${uploadsOrigin}`;
  return [
    "default-src 'none'",
    `script-src 'self' ${publicOrigin}`,
    `style-src 'self' 'sha256-${brandStyle(frame.primary).hash}'`,
    // An image that an import could not copy stays at its old address.
    `img-src 'self' https: data:`,
    `connect-src 'self' ${publicOrigin}${files}`,
    `media-src 'self' ${publicOrigin}`,
    ...(frames.length > 0 ? [`frame-src ${frames.join(" ")}`] : []),
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** JSON inside a script element. `<` could end the element. */
const jsonLd = (value: unknown) => raw(JSON.stringify(value).replace(/</g, "\\u003c"));

export function pageHtml(site: Site, versions: AssetVersions, page: Shell): Html {
  const { frame, base, link } = site;
  const { center } = frame;
  const { locale, path, translations = [] } = page;
  const t = siteText(locale);
  const isIndexed = site.isSearchable && path !== null;
  const fullTitle = page.title === center.name ? center.name : `${page.title} | ${center.name}`;
  const canonical = path === null ? null : base + path;
  const inOther = new Map(translations.map((one) => [one.locale, one.path]));
  const logo = site.logoUrl === null ? "" : html`<img src="${site.logoUrl}" alt="">`;
  const lang = (code: string) => languageTag(code);
  // The home page's title is the name, so its bar shows the logo alone.
  const brand = page.isHome
    ? html`<span class="brand">${logo}</span>`
    : html`<a class="brand" href="${link(homePath(locale))}">${logo}<span>${center.name}</span></a>`;
  const search = html`<form class="search" role="search" action="${link(`/${locale}/search/`)}"><input type="search" name="q" value="${page.query ?? ""}" maxlength="200" required placeholder="${t.searchLabel}" aria-label="${t.searchLabel}"><button>${t.search}</button></form>`;
  const crumbs = page.crumbs ?? [];
  const isChatOn = frame.access === "active";
  return html`<!doctype html>
<html lang="${lang(locale)}" dir="${directionOf(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${fullTitle}</title>
${page.description ? html`<meta name="description" content="${page.description}">` : ""}
${isIndexed ? "" : html`<meta name="robots" content="noindex">`}
${canonical === null ? "" : html`<link rel="canonical" href="${canonical}">`}
${
  translations.length > 1
    ? translations.map(
        (one) =>
          html`<link rel="alternate" hreflang="${lang(one.locale)}" href="${base}${one.path}">`,
      )
    : ""
}
${
  translations.length > 1 && inOther.has(center.defaultLocale)
    ? html`<link rel="alternate" hreflang="x-default" href="${base}${inOther.get(center.defaultLocale)}">`
    : ""
}
${page.markdownPath === undefined ? "" : html`<link rel="alternate" type="text/markdown" href="${base}${page.markdownPath}">`}
<meta property="og:title" content="${page.title}">
<meta property="og:site_name" content="${center.name}">
<meta property="og:type" content="${page.type ?? "website"}">
${page.description ? html`<meta property="og:description" content="${page.description}">` : ""}
${canonical === null ? "" : html`<meta property="og:url" content="${canonical}">`}
${site.logoUrl === null ? "" : html`<meta property="og:image" content="${site.logoUrl}"><link rel="icon" href="${site.logoUrl}">`}
<style>${raw(brandStyle(frame.primary).css)}</style>
<link rel="stylesheet" href="${link(`/_/site.css?v=${versions.css}`)}">
${
  crumbs.length > 1
    ? html`<script type="application/ld+json">${jsonLd({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: crumbs.map((crumb, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: crumb.name,
          item: base + crumb.path,
        })),
      })}</script>`
    : ""
}
${isChatOn ? html`<script src="${site.publicOrigin}/widget/loader.js" data-key="${frame.publicKey}" data-locale="${wordsLocale(locale)}" async></script>` : ""}
<script src="${link(`/_/site.js?v=${versions.js}`)}" defer></script>
</head>
<body>
<a class="skip" href="#main">${page.title}</a>
<header>
<div class="wrap">
<div class="bar">
${brand}
${
  frame.locales.length > 1
    ? html`<nav class="languages" aria-label="${t.language}"><details><summary>${localeName(locale)}</summary><ul>${frame.locales.map(
        (one) =>
          html`<li><a href="${link(inOther.get(one) ?? homePath(one))}" hreflang="${lang(one)}" lang="${lang(one)}"${one === locale ? raw(' aria-current="true"') : ""}>${localeName(one)}</a></li>`,
      )}</ul></details></nav>`
    : ""
}
</div>
${page.isHome ? html`<div class="hero"><h1>${page.title}</h1>${search}</div>` : search}
</div>
</header>
<main class="wrap" id="main">
${
  crumbs.length > 1
    ? html`<nav class="crumbs" aria-label="${t.categories}"><ol>${crumbs.map((crumb, index) =>
        index === crumbs.length - 1
          ? html`<li aria-current="page">${crumb.name}</li>`
          : html`<li><a href="${link(crumb.path)}">${crumb.name}</a></li>`,
      )}</ol></nav>`
    : ""
}
${page.main}
</main>
<footer><div class="wrap"><span>${center.name}</span>${page.markdownPath === undefined ? "" : html`<a href="${link(page.markdownPath)}">${t.asMarkdown}</a>`}<a href="https://dinghy.chat/" rel="nofollow">${t.by}</a></div></footer>
</body>
</html>`;
}

const countText = (locale: string, count: number) =>
  count === 1
    ? siteText(locale).oneArticle
    : filled(siteText(locale).manyArticles, { n: String(count) });

export const articleList = (site: Site, articles: ShownArticle[]): Html =>
  html`<ul class="list">${articles.map(
    (one) =>
      html`<li><a href="${site.link(one.path)}"><strong>${one.title}</strong>${one.description === "" ? "" : html`<span>${one.description}</span>`}</a></li>`,
  )}</ul>`;

/** The home page: the categories, then the articles that are in none. */
export function homeMain(
  site: Site,
  locale: string,
  collections: ShownCollection[],
  loose: ShownArticle[],
): Html {
  const t = siteText(locale);
  const total = (one: ShownCollection) =>
    collections.reduce(
      (sum, other) => sum + (other.id === one.id || other.parentId === one.id ? other.articles : 0),
      0,
    );
  const top = collections.filter((one) => one.parentId === null);
  if (top.length === 0 && loose.length === 0) return html`<p>${t.empty}</p>`;
  return html`${
    top.length === 0
      ? ""
      : html`<h2 class="section">${t.categories}</h2><ul class="cards">${top.map(
          (one) =>
            html`<li><a href="${site.link(one.path)}"><strong>${one.name}</strong>${one.description === "" ? "" : html`<span>${one.description}</span>`}<span>${countText(locale, total(one))}</span></a></li>`,
        )}</ul>`
  }${loose.length === 0 ? "" : html`<h2 class="section">${t.articles}</h2>${articleList(site, loose)}`}`;
}

/** A category: its own articles, then each section with its articles. */
export function collectionMain(
  site: Site,
  collection: ShownCollection,
  sections: ShownCollection[],
  articles: ShownArticle[],
): Html {
  const own = articles.filter((one) => one.collectionId === collection.id);
  return html`<h1 class="title">${collection.name}</h1>${collection.description === "" ? "" : html`<p class="about">${collection.description}</p>`}${own.length === 0 ? "" : articleList(site, own)}${sections.map(
    (section) =>
      html`<h2 class="section"><a href="${site.link(section.path)}">${section.name}</a></h2>${articleList(
        site,
        articles.filter((one) => one.collectionId === section.id),
      )}`,
  )}`;
}

/** A shorter article needs no list of its headings. */
const TOC_MIN = 3;

export interface ArticleMain {
  locale: string;
  articleId: string;
  title: string;
  description: string;
  bodyHtml: string;
  headings: ArticleHeading[];
  updatedAt: Date;
  /** Other articles of its category, with the category's name. */
  more: { name: string; articles: ShownArticle[] } | null;
  hasVoted: boolean;
}

export function articleMain(site: Site, page: ArticleMain): Html {
  const t = siteText(page.locale);
  const toc = page.headings.filter((one) => one.level <= 3 && one.text !== "");
  const hasToc = toc.length >= TOC_MIN;
  const date = new Intl.DateTimeFormat(wordsLocale(page.locale), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(page.updatedAt);
  const isChatOn = site.frame.access === "active";
  return html`<div class="page${hasToc ? " has-toc" : ""}">
<article>
<h1 class="title">${page.title}</h1>
${page.description === "" ? "" : html`<p class="about">${page.description}</p>`}
<p class="meta"><time datetime="${page.updatedAt.toISOString()}">${filled(t.updated, { date })}</time></p>
<div class="body">${raw(page.bodyHtml)}</div>
<div class="after" id="after">
${
  page.hasVoted
    ? html`<p class="vote" role="status">${t.thanks}</p>`
    : html`<form class="vote" method="post" action="${site.link("/_/vote")}"><input type="hidden" name="article" value="${page.articleId}"><strong>${t.didItHelp}</strong><button class="button" name="helped" value="yes">${t.yes}</button><button class="button" name="helped" value="no">${t.no}</button></form>`
}
${isChatOn ? html`<p class="stuck" hidden><strong>${t.stuck}</strong><button class="button" type="button">${t.chat}</button></p>` : ""}
</div>
${page.more === null ? "" : html`<section class="more"><h2>${filled(t.more, { name: page.more.name })}</h2>${articleList(site, page.more.articles)}</section>`}
</article>
${hasToc ? html`<nav class="toc" aria-labelledby="toc"><h2 id="toc">${t.onThisPage}</h2><ul>${toc.map((one) => html`<li${one.level === 3 ? raw(' class="deep"') : ""}><a href="#${one.id}">${one.text}</a></li>`)}</ul></nav>` : ""}
</div>`;
}

export function searchMain(
  site: Site,
  locale: string,
  query: string,
  articles: ShownArticle[],
): Html {
  const t = siteText(locale);
  return articles.length === 0
    ? html`<h1 class="title">${filled(t.noResults, { q: query })}</h1><p class="about">${t.noResultsHelp}</p><p><a href="${site.link(homePath(locale))}">${t.back}</a></p>`
    : html`<h1 class="title">${filled(t.results, { q: query })}</h1><br>${articleList(site, articles)}`;
}

export const missingMain = (site: Site, locale: string): Html => {
  const t = siteText(locale);
  return html`<h1 class="title">${t.notFound}</h1><p class="about">${t.notFoundHelp}</p><p><a href="${site.link(homePath(locale))}">${t.back}</a></p>`;
};

/** The page while the workspace is suspended or unpaid. */
export const closedPage = (locale: string): Html => {
  const { closed } = siteText(locale);
  return html`<!doctype html><html lang="${wordsLocale(locale)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${closed}</title><p>${closed}</p></html>`;
};
