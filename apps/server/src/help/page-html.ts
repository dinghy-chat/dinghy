import { createHash } from "node:crypto";
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import type {
  HelpDesign,
  HelpHeader,
  HelpLink,
} from "../../../../packages/widget/src/help-design.ts";
import { directionOf, homePath, languageTag, localeName } from "./addresses.ts";
import type { Frame, ShownArticle, ShownCollection } from "./content.ts";
import { designCss, FONTS, textsIn } from "./design.ts";
import { drawingsFor, pageIcon } from "./page-icons.ts";
import { SHARE_SIZE, shareOf, sharePath } from "./share.ts";
import { filled, siteText, wordsLocale } from "./text.ts";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** One help center as one request reached it. */
export interface Site {
  frame: Frame;
  design: HelpDesign;
  /** The address that search engines use, with no slash at its end. */
  base: string;
  /** The server's own address, which has the widget. */
  publicOrigin: string;
  isSearchable: boolean;
  logoUrl: string | null;
  /** The photo behind the home page's search. */
  photoUrl: string | null;
  /** The address of a page here, from its path. */
  link(path: string): string;
  /** The address of one of the pages' own files, from its name. */
  file(name: string): string;
  /** The team looks at a design in the app: the page runs no script and opens no link. */
  isPreview: boolean;
}

export interface Crumb {
  name: string;
  path: string;
}

/** The categories beside the pages of the Guide template, with the articles of the open one. */
export interface Side {
  collections: ShownCollection[];
  openId: string | null;
  articles: ShownArticle[];
  articleId: string | null;
}

export interface Shell {
  locale: string;
  /** The page's own title, before the help center's name. */
  title: string;
  description?: string;
  /** The page's path, or null for one that no search engine should keep, such as a search. */
  path: string | null;
  /** What the picture that shows with the page's link names. A search has none. */
  share?: { id: string; title: string };
  /** An article's dates. */
  dates?: { published: Date | null; updated: Date };
  crumbs?: Crumb[];
  /** This page in its languages. A language without it goes to its home page. */
  translations?: { locale: string; path: string }[];
  /** The Markdown copy's path, for agents. */
  markdownPath?: string;
  /** The home page, whose search is large. */
  isHome?: boolean;
  query?: string;
  side: Side | null;
  main: Html;
}

const isChatOn = (site: Site) => site.frame.access === "active";

/** The header a page has: a photo shows only on a home page with one. */
function headerOf({ design, photoUrl }: Site, isHome: boolean): HelpHeader {
  if (design.header !== "image") return design.header;
  return isHome && photoUrl !== null && design.template !== "guide" ? "image" : "color";
}

const styleOf = ({ design, frame }: Site) => designCss(design, frame.primary);

export function pagePolicy(site: Site, frames: string[], uploadsOrigin: string | undefined) {
  const { publicOrigin } = site;
  const files = uploadsOrigin === undefined ? "" : ` ${uploadsOrigin}`;
  const style = createHash("sha256").update(styleOf(site)).digest("base64");
  return [
    "default-src 'none'",
    `style-src 'self' 'sha256-${style}'`,
    "font-src 'self'",
    // An image that an import could not copy stays at its old address.
    `img-src 'self' https: data:`,
    ...(site.isPreview
      ? ["form-action 'none'"]
      : [
          `script-src 'self' ${publicOrigin}`,
          `connect-src 'self' ${publicOrigin}${files}`,
          `media-src 'self' ${publicOrigin}`,
          "form-action 'self'",
        ]),
    ...(frames.length > 0 ? [`frame-src ${frames.join(" ")}`] : []),
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** JSON inside a script element. `<` could end the element. */
const jsonLd = (value: unknown) => raw(JSON.stringify(value).replace(/</g, "\\u003c"));

/** What the page is, for search engines: where it stands and, for an article, who wrote it when. */
function structuredData(site: Site, page: Shell, imageUrl: string | null): Html {
  const { base, frame, logoUrl } = site;
  const crumbs = page.crumbs ?? [];
  const team = {
    "@type": "Organization",
    name: frame.center.name,
    url: base + homePath(page.locale),
    ...(logoUrl !== null && { logo: logoUrl }),
  };
  const { path, dates } = page;
  const things = [
    ...(path === null || dates === undefined
      ? []
      : [
          {
            "@type": "Article",
            headline: page.title,
            ...(page.description && { description: page.description }),
            ...(imageUrl !== null && { image: imageUrl }),
            ...(dates.published !== null && { datePublished: dates.published.toISOString() }),
            // A draft can wait after its last edit, and no page changed before it was published.
            dateModified: new Date(
              Math.max(dates.updated.getTime(), dates.published?.getTime() ?? 0),
            ).toISOString(),
            inLanguage: languageTag(page.locale),
            mainEntityOfPage: base + path,
            author: team,
            publisher: team,
          },
        ]),
    ...(crumbs.length > 1
      ? [
          {
            "@type": "BreadcrumbList",
            itemListElement: crumbs.map((crumb, index) => ({
              "@type": "ListItem",
              position: index + 1,
              name: crumb.name,
              item: base + crumb.path,
            })),
          },
        ]
      : []),
  ];
  return html`${things.map(
    (thing) =>
      html`<script type="application/ld+json">${jsonLd({ "@context": "https://schema.org", ...thing })}</script>`,
  )}`;
}

/** The picture that a chat or a social network shows with a link to the page. */
function pictureTags(imageUrl: string | null, alt: string, logoUrl: string | null): Html {
  if (imageUrl === null) {
    return logoUrl === null ? html`` : html`<meta property="og:image" content="${logoUrl}">`;
  }
  return html`<meta property="og:image" content="${imageUrl}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="${String(SHARE_SIZE.width)}">
<meta property="og:image:height" content="${String(SHARE_SIZE.height)}">
<meta property="og:image:alt" content="${alt}">
<meta name="twitter:card" content="summary_large_image">`;
}

const linkTo = ({ label, url }: HelpLink) => html`<a href="${url}">${label}</a>`;

function searchForm(site: Site, page: Shell): Html {
  const t = siteText(page.locale);
  return html`<form class="search" role="search" action="${site.link(`/${page.locale}/search/`)}"><button aria-label="${t.search}">${pageIcon("search")}</button><input type="search" name="q" value="${page.query ?? ""}" maxlength="200" required placeholder="${t.searchLabel}" aria-label="${t.searchLabel}"></form>`;
}

function languagesNav(site: Site, page: Shell): Html {
  const { locales } = site.frame;
  if (locales.length < 2) return html``;
  const inOther = new Map(page.translations?.map((one) => [one.locale, one.path]));
  return html`<nav class="languages" aria-label="${siteText(page.locale).language}"><details><summary>${pageIcon("globe")}<span>${localeName(page.locale)}</span></summary><ul>${locales.map(
    (one) =>
      html`<li><a href="${site.link(inOther.get(one) ?? homePath(one))}" hreflang="${languageTag(one)}" lang="${languageTag(one)}"${one === page.locale ? raw(' aria-current="true"') : ""}>${localeName(one)}</a></li>`,
  )}</ul></details></nav>`;
}

/** The line at the top: the name, the team's links, the languages, and on a phone the menu. */
function topLine(site: Site, page: Shell, search: Html | ""): Html {
  const { center } = site.frame;
  const t = siteText(page.locale);
  const { headerLinks, button } = textsIn(site.design, page.locale, center.defaultLocale);
  const categories = page.side?.collections.filter((one) => one.parentId === null) ?? [];
  const hasMenu = headerLinks.length > 0 || button !== null || categories.length > 0;
  return html`<div class="bar"><a class="brand" href="${site.link(homePath(page.locale))}">${site.logoUrl === null ? "" : html`<img src="${site.logoUrl}" alt="">`}<span>${center.name}</span></a>${search}${
    headerLinks.length === 0 ? "" : html`<nav class="links">${headerLinks.map(linkTo)}</nav>`
  }${languagesNav(site, page)}${
    button === null ? "" : html`<a class="button is-main" href="${button.url}">${button.label}</a>`
  }${
    hasMenu
      ? html`<details class="menu"><summary aria-label="${t.menu}">${pageIcon("list")}</summary><nav aria-label="${t.menu}">${categories.map(
          (one) => html`<a href="${site.link(one.path)}">${one.name}</a>`,
        )}${headerLinks.map(linkTo)}${button === null ? "" : linkTo(button)}</nav></details>`
      : ""
  }</div>`;
}

/** The words the team chose above the search, or the language's own. */
export const headlineOf = ({ design, frame }: Site, locale: string): string =>
  textsIn(design, locale, frame.center.defaultLocale).headline || siteText(locale).hello;

function pageHeader(site: Site, page: Shell): Html {
  const { template } = site.design;
  const search = searchForm(site, page);
  if (template === "guide")
    return html`<header class="top">${topLine(site, page, search)}</header>`;
  if (!page.isHome) {
    return template === "spotlight"
      ? html`<header class="slim">${topLine(site, page, "")}<div class="wrap">${search}</div></header>`
      : html`<header class="slim">${topLine(site, page, search)}</header>`;
  }
  const { suggestions } = textsIn(site.design, page.locale, site.frame.center.defaultLocale);
  const photo =
    headerOf(site, true) === "image" ? html`<img class="photo" src="${site.photoUrl}" alt="">` : "";
  return html`<header class="hero">${photo}${topLine(site, page, "")}<div class="wrap"><div class="ask"><h1>${headlineOf(site, page.locale)}</h1>${search}${
    suggestions.length === 0
      ? ""
      : html`<p class="suggestions">${suggestions.map(
          (one) =>
            html`<a href="${site.link(`/${page.locale}/search/`)}?q=${encodeURIComponent(one)}" rel="nofollow">${one}</a>`,
        )}</p>`
  }</div></div></header>`;
}

function sideNav(site: Site, side: Side, t: ReturnType<typeof siteText>): Html {
  const { collections, openId, articles, articleId } = side;
  const inside = (collectionId: string) => {
    const own = articles.filter((one) => one.collectionId === collectionId);
    return own.length === 0
      ? ""
      : html`<ul>${own.map((one) => html`<li><a href="${site.link(one.path)}"${one.id === articleId ? raw(' aria-current="page"') : ""}>${one.title}</a></li>`)}</ul>`;
  };
  return html`<nav class="side" aria-label="${t.categories}">${collections
    .filter((one) => one.parentId === null)
    .map((one) => {
      const isOpen = one.id === openId;
      return html`<div${isOpen ? raw(' class="is-open"') : ""}><a class="top" href="${site.link(one.path)}">${one.name}${pageIcon("caret")}</a>${
        isOpen
          ? html`${inside(one.id)}${collections
              .filter((section) => section.parentId === one.id)
              .map((section) => html`<strong>${section.name}</strong>${inside(section.id)}`)}`
          : ""
      }</div>`;
    })}</nav>`;
}

function pageFooter(site: Site, page: Shell): Html {
  const { center } = site.frame;
  const t = siteText(page.locale);
  const { footerLinks } = textsIn(site.design, page.locale, center.defaultLocale);
  return html`<footer><div class="wrap"><span class="brand">${site.logoUrl === null ? "" : html`<img src="${site.logoUrl}" alt="">`}<span>${center.name}</span></span>${
    footerLinks.length === 0 ? "" : html`<nav>${footerLinks.map(linkTo)}</nav>`
  }<span class="by">${page.markdownPath === undefined ? "" : html`<a href="${site.link(page.markdownPath)}">${t.asMarkdown}</a>`}<a href="https://dinghy.chat/" rel="nofollow">${t.by}</a></span></div></footer>`;
}

export async function pageHtml(site: Site, page: Shell): Promise<string> {
  const { frame, base, link, design, file } = site;
  const { center } = frame;
  const { locale, path, translations = [], isHome = false, side } = page;
  const t = siteText(locale);
  const isIndexed = site.isSearchable && path !== null && !site.isPreview;
  const fullTitle = page.title === center.name ? center.name : `${page.title} | ${center.name}`;
  const canonical = path === null ? null : base + path;
  const inOther = new Map(translations.map((one) => [one.locale, one.path]));
  const crumbs = page.crumbs ?? [];
  const share =
    page.share === undefined || site.isPreview ? null : shareOf(frame, design, page.share);
  const imageUrl = share === null ? null : base + sharePath(share);
  const look = `${design.template} on-${headerOf(site, isHome)}${isHome ? " is-home" : ""}`;
  const main = html`<main id="main">
${
  crumbs.length > 1
    ? html`<nav class="crumbs" aria-label="${t.categories}"><ol>${crumbs.map((crumb, index) =>
        index === crumbs.length - 1
          ? html`<li aria-current="page">${crumb.name}</li>`
          : html`<li><a href="${link(crumb.path)}">${crumb.name}</a>${pageIcon("caret")}</li>`,
      )}</ol></nav>`
    : ""
}
${page.main}
</main>`;
  const body = String(
    await html`<a class="skip" href="#main">${page.title}</a>
${pageHeader(site, page)}
<div class="wrap middle">${side === null ? "" : sideNav(site, side, t)}${main}</div>
${pageFooter(site, page)}`,
  );
  return String(
    await html`<!doctype html>
<html lang="${languageTag(locale)}" dir="${directionOf(locale)}" class="${look}">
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
          html`<link rel="alternate" hreflang="${languageTag(one.locale)}" href="${base}${one.path}">`,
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
<meta property="og:type" content="${page.dates === undefined ? "website" : "article"}">
${page.description ? html`<meta property="og:description" content="${page.description}">` : ""}
${canonical === null ? "" : html`<meta property="og:url" content="${canonical}">`}
${pictureTags(imageUrl, page.title, site.logoUrl)}
${site.logoUrl === null ? "" : html`<link rel="icon" href="${site.logoUrl}">`}
${FONTS[design.font].files.map((name) => html`<link rel="preload" href="${file(`${name}.woff2`)}" as="font" type="font/woff2" crossorigin>`)}
<style>${raw(styleOf(site))}</style>
<link rel="stylesheet" href="${file("site.css")}">
${structuredData(site, page, imageUrl)}
${
  site.isPreview
    ? ""
    : html`${isChatOn(site) ? html`<script src="${site.publicOrigin}/widget/loader.js" data-key="${frame.publicKey}" data-locale="${wordsLocale(locale)}" async></script>` : ""}
<script src="${file("site.js")}" defer></script>`
}
</head>
<body${site.isPreview ? raw(" inert") : ""}>
${drawingsFor(body)}
${raw(body)}
</body>
</html>`,
  );
}

/** "Still need help?", which shows only where the chat can open. */
export function contactBand(site: Site, locale: string): Html {
  if (!isChatOn(site)) return html``;
  const t = siteText(locale);
  return html`<section class="contact"${site.isPreview ? "" : raw(" hidden")}>${pageIcon("chats")}<div><strong>${t.stuck}</strong><p>${t.writeToUs}</p></div><button class="button is-main" type="button">${t.chat}</button></section>`;
}

export const countText = (locale: string, count: number) =>
  count === 1
    ? siteText(locale).oneArticle
    : filled(siteText(locale).manyArticles, { n: String(count) });

/** The page while the workspace is suspended or unpaid. */
export const closedPage = (locale: string): Html => {
  const { closed } = siteText(locale);
  return html`<!doctype html><html lang="${wordsLocale(locale)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${closed}</title><p>${closed}</p></html>`;
};
