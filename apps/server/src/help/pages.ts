import { readFileSync } from "node:fs";
import { z } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import { contentHash } from "../../../../packages/widget/content-hash.ts";
import {
  type ArticleNode,
  articleExcerpt,
  articleHeadings,
  articleHtml,
  parseArticle,
  VIDEO_ORIGINS,
} from "../../../../packages/widget/src/article-markdown.ts";
import type { HelpDesign } from "../../../../packages/widget/src/help-design.ts";
import { article, helpCollection } from "../db/schema.ts";
import type { Transaction } from "../db/tenant.ts";
import type { ImageUrls } from "../public-images.ts";
import { homePath } from "./addresses.ts";
import { baseOf, type HelpHosts, isSearchable } from "./center.ts";
import {
  type ArticlePage,
  articlesIn,
  type Frame,
  firstArticles,
  imagesOf,
  looseArticles,
  popularArticles,
  readArticlePage,
  type ShownArticle,
  type ShownCollection,
  shownCollections,
  translations,
} from "./content.ts";
import { FONTS } from "./design.ts";
import { articleOptions } from "./markdown.ts";
import { type Crumb, headlineOf, type Shell, type Side, type Site } from "./page-html.ts";
import { articleMain, collectionMain, homeMain, missingMain } from "./page-main.ts";
import { siteText } from "./text.ts";

const HOME_ARTICLES_MAX = 200;
const COLLECTION_ARTICLES_MAX = 500;
/** Other articles of the category under an article. */
const MORE_MAX = 5;
/** The articles that the home page lists under the name of a category. */
const FIRST_ARTICLES = 3;
/** What search engines show of a description. */
const DESCRIPTION_MAX = 155;
/** What is on a page, as its description. */
const listed = (names: string[]) => names.join(", ").slice(0, DESCRIPTION_MAX);

const pageFile = (path: string, type: string) => {
  const contents = readFileSync(new URL(path, import.meta.url));
  return { contents, type, hash: contentHash(contents) };
};
const fontNames = Object.values(FONTS).flatMap((font) => font.files);
/** The pages' own files, by name. The stylesheet names the fonts, which never change. */
export const PAGE_FILES = new Map([
  ["site.css", pageFile("site.css", "text/css; charset=utf-8")],
  ["site.js", pageFile("site.js", "text/javascript; charset=utf-8")],
  ...[...new Set(fontNames.flatMap((name) => [name, `${name}-ext`]))].map(
    (name) => [`${name}.woff2`, pageFile(`fonts/${name}.woff2`, "font/woff2")] as const,
  ),
]);
/** A file's name, with its hash when a release can change what is in it. */
const versioned = (name: string) => {
  const found = PAGE_FILES.get(name);
  return found === undefined || name.endsWith(".woff2") ? name : `${name}?v=${found.hash}`;
};

export function siteOf(
  { hosts, urls }: { hosts: HelpHosts; urls: ImageUrls },
  frame: Frame,
  design: HelpDesign,
  link: (path: string) => string,
  previewFiles?: string,
): Site {
  const { center, publicKey } = frame;
  return {
    frame,
    design,
    base: baseOf(hosts, center),
    publicOrigin: new URL(hosts.publicUrl).origin,
    isSearchable: isSearchable(center),
    logoUrl: urls.logo(publicKey, frame.logoUpdatedAt),
    photoUrl: design.headerImageId === null ? null : urls.article(publicKey, design.headerImageId),
    link,
    file: (name) =>
      previewFiles === undefined ? link(`/_/${versioned(name)}`) : previewFiles + versioned(name),
    isPreview: previewFiles !== undefined,
  };
}

/** The names above a page: the home page, the category and the section. */
function crumbsTo(
  site: Site,
  locale: string,
  collections: ShownCollection[],
  collectionId: string | null,
  last?: Crumb,
): Crumb[] {
  const own = collections.find((one) => one.id === collectionId);
  const parent = collections.find((one) => one.id === own?.parentId);
  return [
    { name: site.frame.center.name, path: homePath(locale) },
    ...[parent, own].flatMap((one) => (one === undefined ? [] : [one])),
    ...(last === undefined ? [] : [last]),
  ];
}

/** The categories for beside the page, with the category of `at` open, when the template has them. */
export async function sideOf(
  tx: Transaction,
  site: Site,
  locale: string,
  at: { collectionId: string | null; articleId: string | null } = {
    collectionId: null,
    articleId: null,
  },
): Promise<Side | null> {
  if (site.design.template !== "guide") return null;
  const { workspaceId } = site.frame.center;
  const collections = await shownCollections(tx, workspaceId, locale);
  const own = collections.find((one) => one.id === at.collectionId);
  const openId = own?.parentId ?? own?.id ?? null;
  const open = collections.filter(
    (one) => openId !== null && (one.id === openId || one.parentId === openId),
  );
  const articles = await articlesIn(
    tx,
    workspaceId,
    open.map((one) => one.id),
    COLLECTION_ARTICLES_MAX,
  );
  return {
    collections,
    openId,
    // The category's own come first, then each section's.
    articles: open
      .sort((a, b) => Number(a.parentId !== null) - Number(b.parentId !== null))
      .flatMap((one) => articles.filter((article) => article.collectionId === one.id)),
    articleId: at.articleId,
  };
}

export async function articleShell(
  tx: Transaction,
  site: Site,
  urls: ImageUrls,
  page: ArticlePage,
  hasVoted: boolean,
): Promise<{ shell: Shell; frames: string[] }> {
  const { frame, design } = site;
  const { workspaceId } = frame.center;
  const { locale } = page;
  const images = await imagesOf(tx, workspaceId, page.body, (id) =>
    urls.article(frame.publicKey, id),
  );
  const collections = await shownCollections(tx, workspaceId, locale);
  const side = await sideOf(tx, site, locale, {
    collectionId: page.collectionId,
    articleId: page.id,
  });
  const siblings =
    side !== null || page.collectionId === null
      ? []
      : await articlesIn(tx, workspaceId, [page.collectionId], MORE_MAX + 1);
  const nodes: ArticleNode[] = parseArticle(page.body, {
    ...articleOptions(site.link, images),
    hasEmbeds: !site.isPreview,
  });
  const bodyHtml = articleHtml(nodes);
  const collection = collections.find((one) => one.id === page.collectionId);
  const rest = siblings.filter((one) => one.id !== page.id).slice(0, MORE_MAX);
  const at = side?.articles.findIndex((one) => one.id === page.id) ?? -1;
  const neighbour = (index: number): ShownArticle | undefined =>
    at < 0 ? undefined : side?.articles[index];
  const shell: Shell = {
    locale,
    title: page.title,
    description: page.description || articleExcerpt(nodes, DESCRIPTION_MAX),
    path: page.path,
    share: { id: page.id, title: page.title },
    dates: { published: page.publishedAt, updated: page.updatedAt },
    translations: await translations(tx, workspaceId, { articleGroup: page.groupId }),
    crumbs: crumbsTo(site, locale, collections, page.collectionId, {
      name: page.title,
      path: page.path,
    }),
    markdownPath: `${page.path.replace(/\/$/, "")}.md`,
    side,
    main: articleMain(site, {
      locale,
      articleId: page.id,
      title: page.title,
      description: page.description,
      bodyHtml,
      headings: articleHeadings(nodes),
      updatedAt: page.updatedAt,
      more:
        collection === undefined || rest.length === 0 || design.template === "guide"
          ? null
          : { name: collection.name, articles: rest },
      previous: neighbour(at - 1),
      next: neighbour(at + 1),
      hasVoted,
    }),
  };
  return { shell, frames: bodyHtml.includes("<iframe ") ? VIDEO_ORIGINS : [] };
}

export async function homeShell(
  tx: Transaction,
  site: Site,
  urls: ImageUrls,
  locale: string,
): Promise<Shell> {
  const { design, frame } = site;
  const { center, locales, publicKey } = frame;
  const { workspaceId } = center;
  const collections = await shownCollections(tx, workspaceId, locale);
  const popular = await popularArticles(tx, workspaceId, locale, design.popular);
  const loose = await looseArticles(tx, workspaceId, locale, HOME_ARTICLES_MAX);
  const topics = collections.filter((one) => one.parentId === null).map((one) => one.name);
  return {
    locale,
    title: center.name,
    description: listed(topics.length > 0 ? topics : loose.map((one) => one.title)),
    path: homePath(locale),
    share: { id: locale, title: headlineOf(site, locale) },
    isHome: true,
    translations: locales.map((one) => ({ locale: one, path: homePath(one) })),
    side: await sideOf(tx, site, locale),
    main: homeMain(site, {
      locale,
      collections,
      loose,
      popular: popular.map((one) => ({
        ...one,
        imageUrl: one.imageId === null ? null : urls.article(publicKey, one.imageId),
      })),
      first:
        design.template === "spotlight"
          ? new Map()
          : await firstArticles(tx, workspaceId, locale, FIRST_ARTICLES),
    }),
  };
}

export async function collectionShell(
  tx: Transaction,
  site: Site,
  found: { id: string; locale: string },
): Promise<Shell | null> {
  const { workspaceId } = site.frame.center;
  const collections = await shownCollections(tx, workspaceId, found.locale);
  const collection = collections.find((one) => one.id === found.id);
  if (collection === undefined) return null;
  const sections = collections.filter((one) => one.parentId === collection.id);
  const articles = await articlesIn(
    tx,
    workspaceId,
    [collection.id, ...sections.map((one) => one.id)],
    COLLECTION_ARTICLES_MAX,
  );
  return {
    locale: found.locale,
    title: collection.name,
    description: collection.description || listed(articles.map((one) => one.title)),
    path: collection.path,
    share: { id: collection.id, title: collection.name },
    crumbs: crumbsTo(site, found.locale, collections, collection.id),
    translations: await translations(tx, workspaceId, { collectionId: collection.id }),
    side: await sideOf(tx, site, found.locale, { collectionId: collection.id, articleId: null }),
    main: collectionMain(site, collection, sections, articles),
  };
}

/** The title of the page with this ID, or of a language's home page. Null when none shows. */
export async function shareTitle(tx: Transaction, site: Site, id: string): Promise<string | null> {
  const { center, locales } = site.frame;
  if (locales.includes(id)) return headlineOf(site, id);
  if (!z.uuid().safeParse(id).success) return null;
  const { workspaceId } = center;
  const page = await readArticlePage(tx, workspaceId, eq(article.id, id));
  if (page !== null) return page.title;
  const [row] = await tx
    .select({ locale: helpCollection.locale })
    .from(helpCollection)
    .where(and(eq(helpCollection.workspaceId, workspaceId), eq(helpCollection.id, id)));
  if (row === undefined) return null;
  const shown = await shownCollections(tx, workspaceId, row.locale);
  return shown.find((one) => one.id === id)?.name ?? null;
}

export const missingShell = async (
  tx: Transaction,
  site: Site,
  locale: string,
): Promise<Shell> => ({
  locale,
  title: siteText(locale).notFound,
  path: null,
  side: await sideOf(tx, site, locale),
  main: missingMain(site, locale),
});
