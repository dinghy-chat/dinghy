import { html, raw } from "hono/html";
import type { ArticleHeading } from "../../../../packages/widget/src/article-markdown.ts";
import { homePath } from "./addresses.ts";
import type { PopularArticle, ShownArticle, ShownCollection } from "./content.ts";
import { contactBand, countText, type Html, headlineOf, type Site } from "./page-html.ts";
import { categoryTile, pageIcon } from "./page-icons.ts";
import { filled, siteText, wordsLocale } from "./text.ts";

const articleList = (site: Site, articles: ShownArticle[]): Html =>
  html`<ul class="rows">${articles.map(
    (one) =>
      html`<li><a href="${site.link(one.path)}">${pageIcon("file")}<span><strong>${one.title}</strong>${one.description === "" ? "" : html`<small>${one.description}</small>`}</span>${pageIcon("caret")}</a></li>`,
  )}</ul>`;

/** Titles alone, for a home page that shows the articles beside something else. */
const titleList = (site: Site, articles: ShownArticle[]) =>
  articleList(
    site,
    articles.map((one) => ({ ...one, description: "" })),
  );

export interface HomeMain {
  locale: string;
  collections: ShownCollection[];
  /** The articles that are in no category. */
  loose: ShownArticle[];
  popular: (PopularArticle & { imageUrl: string | null })[];
  /** The first articles of each category, for the templates that list them. */
  first: Map<string, ShownArticle[]>;
}

export function homeMain(site: Site, page: HomeMain): Html {
  const { design, link } = site;
  const { locale, collections, loose, popular, first } = page;
  const t = siteText(locale);
  const top = collections.filter((one) => one.parentId === null);
  const heading =
    design.template === "guide" ? html`<h1 class="title">${headlineOf(site, locale)}</h1>` : "";
  if (top.length === 0 && loose.length === 0) return html`${heading}<p>${t.empty}</p>`;
  const total = (one: ShownCollection) =>
    collections.reduce(
      (sum, other) => sum + (other.id === one.id || other.parentId === one.id ? other.articles : 0),
      0,
    );
  // With no icon on any of them, the cards show their words alone.
  const hasIcons = top.some((one) => design.icons[one.groupId] !== undefined);
  const tile = (one: ShownCollection) =>
    hasIcons ? categoryTile(design.icons[one.groupId] ?? "book-open") : "";
  const about = (one: ShownCollection) =>
    one.description === "" ? "" : html`<p>${one.description}</p>`;
  const nameOf = (id: string | null) => collections.find((one) => one.id === id)?.name;

  const cards = () =>
    html`<h2 class="unseen">${t.categories}</h2><ul class="cards">${top.map(
      (one) =>
        html`<li><a href="${link(one.path)}">${tile(one)}<strong>${one.name}</strong>${about(one)}<small>${countText(locale, total(one))}</small></a></li>`,
    )}</ul>`;
  const columns = () =>
    html`<section class="columns">${top.map(
      (one) =>
        html`<div>${design.template === "guide" ? tile(one) : ""}<div><h2><a href="${link(one.path)}">${one.name}</a></h2><ul>${(
          first.get(one.id) ?? []
        ).map(
          (article) => html`<li><a href="${link(article.path)}">${article.title}</a></li>`,
        )}</ul><a class="all" href="${link(one.path)}">${total(one) === 1 ? t.oneArticle : filled(t.allArticles, { n: String(total(one)) })}${pageIcon("arrow")}</a></div></div>`,
    )}</section>`;
  const features = () =>
    html`<section class="features"><h2>${t.startHere}</h2><ul>${popular.map(
      (one) =>
        html`<li><a href="${link(one.path)}">${
          one.imageUrl === null
            ? html`<span class="picture">${pageIcon("file")}</span>`
            : html`<img class="picture" src="${one.imageUrl}" alt="" loading="lazy">`
        }${nameOf(one.collectionId) === undefined ? "" : html`<small>${nameOf(one.collectionId)}</small>`}<strong>${one.title}</strong></a></li>`,
    )}</ul></section>`;

  const isCover = design.template === "cover";
  const list = popular.length > 0 && !isCover;
  return html`${heading}${popular.length > 0 && isCover ? features() : ""}${
    top.length === 0 ? "" : design.template === "spotlight" ? cards() : columns()
  }${list ? html`<section class="group"><h2>${t.popular}</h2>${titleList(site, popular)}</section>` : ""}${
    loose.length === 0
      ? ""
      : html`<section class="group"><h2>${t.articles}</h2>${titleList(site, loose)}</section>`
  }${contactBand(site, locale)}`;
}

/** A category: its own articles, then each section with its articles. */
export function collectionMain(
  site: Site,
  collection: ShownCollection,
  sections: ShownCollection[],
  articles: ShownArticle[],
): Html {
  const inside = (id: string) => articles.filter((one) => one.collectionId === id);
  const own = inside(collection.id);
  return html`<h1 class="title">${collection.name}</h1>${collection.description === "" ? "" : html`<p class="about">${collection.description}</p>`}${own.length === 0 ? "" : articleList(site, own)}${sections.map(
    (section) =>
      html`<section class="group"><h2><a href="${site.link(section.path)}">${section.name}</a></h2>${articleList(site, inside(section.id))}</section>`,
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
  /** Its neighbours, in the template that reads as a book. */
  previous: ShownArticle | undefined;
  next: ShownArticle | undefined;
  hasVoted: boolean;
}

export function articleMain(site: Site, page: ArticleMain): Html {
  const t = siteText(page.locale);
  const { previous, next } = page;
  const toc = page.headings.filter((one) => one.level <= 3 && one.text !== "");
  // A cover page is one column, as an article of a magazine is.
  const hasToc = toc.length >= TOC_MIN && site.design.template !== "cover";
  const date = new Intl.DateTimeFormat(wordsLocale(page.locale), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(page.updatedAt);
  const neighbour = (one: ShownArticle | undefined, label: string, rel: string) =>
    one === undefined
      ? ""
      : html`<a rel="${rel}" href="${site.link(one.path)}"><small>${label}</small>${one.title}</a>`;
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
    : html`<form class="vote" method="post" action="${site.link("/_/vote")}"><input type="hidden" name="article" value="${page.articleId}"><strong>${t.didItHelp}</strong><span><button class="button" name="helped" value="yes">${pageIcon("yes")}${t.yes}</button><button class="button" name="helped" value="no">${pageIcon("no")}${t.no}</button></span></form>`
}
${previous === undefined && next === undefined ? "" : html`<nav class="neighbours">${neighbour(previous, t.previous, "prev")}${neighbour(next, t.next, "next")}</nav>`}
${page.more === null ? "" : html`<section class="group"><h2>${filled(t.more, { name: page.more.name })}</h2>${titleList(site, page.more.articles)}</section>`}
${contactBand(site, page.locale)}
</div>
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
    ? html`<h1 class="title">${filled(t.noResults, { q: query })}</h1><p class="about">${t.noResultsHelp}</p><p><a href="${site.link(homePath(locale))}">${t.back}</a></p>${contactBand(site, locale)}`
    : html`<h1 class="title">${filled(t.results, { q: query })}</h1>${articleList(site, articles)}`;
}

export const missingMain = (site: Site, locale: string): Html => {
  const t = siteText(locale);
  return html`<h1 class="title">${t.notFound}</h1><p class="about">${t.notFoundHelp}</p><p><a href="${site.link(homePath(locale))}">${t.back}</a></p>`;
};
