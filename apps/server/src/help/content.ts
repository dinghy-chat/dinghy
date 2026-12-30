import { and, asc, desc, eq, inArray, isNotNull, ne, type SQL, sql } from "drizzle-orm";
import type { ShownImage } from "../../../../packages/widget/src/article-markdown.ts";
import {
  article,
  articleVote,
  helpCollection,
  helpDeleted,
  helpImage,
  helpMiss,
  helpRedirect,
  widgetSettings,
  workspace,
} from "../db/schema.ts";
import { type Transaction, type WorkspaceAccess, workspaceAccess } from "../db/tenant.ts";
import { newCode, pageNamedBy, pagePath } from "./addresses.ts";
import { type HelpCenter, readCenter } from "./center.ts";

/** What every page of a help center needs. */
export interface Frame {
  center: HelpCenter;
  access: WorkspaceAccess;
  publicKey: string;
  primary: string | null;
  logoUpdatedAt: Date | null;
  /** The languages with a published article, and the default one. */
  locales: string[];
}

/**
 * An article that the help center shows. `givePaths` gives each one its address when the help center
 * is public. Before that, only the team sees it, in the preview of the design, where no link works.
 */
const isShown = (workspaceId: string) =>
  and(eq(article.workspaceId, workspaceId), isNotNull(article.publishedAt));
const NO_PATH = "";

/** What every page of a public help center needs, or null while it is not public. */
export async function readFrame(tx: Transaction, workspaceId: string): Promise<Frame | null> {
  const center = await readCenter(tx, workspaceId);
  return center === null || !center.isPublic ? null : frameOf(tx, center);
}

export async function frameOf(tx: Transaction, center: HelpCenter): Promise<Frame | null> {
  const { workspaceId } = center;
  const access = await workspaceAccess(tx, workspaceId);
  const [look] = await tx
    .select({
      publicKey: workspace.publicKey,
      primary: widgetSettings.primary,
      logoUpdatedAt: widgetSettings.logoUpdatedAt,
    })
    .from(workspace)
    .innerJoin(widgetSettings, eq(widgetSettings.workspaceId, workspace.id))
    .where(eq(workspace.id, workspaceId));
  if (look === undefined || access === "deleted") return null;
  return { center, access, ...look, locales: await localesOf(tx, center) };
}

/** The languages with a published article, after the default one. */
export async function localesOf(tx: Transaction, center: HelpCenter): Promise<string[]> {
  const spoken = await tx
    .selectDistinct({ locale: article.locale })
    .from(article)
    .where(isShown(center.workspaceId));
  return [...new Set([center.defaultLocale, ...spoken.map((row) => row.locale).sort()])];
}

export interface ShownCollection {
  id: string;
  /** The same in each translation. */
  groupId: string;
  parentId: string | null;
  name: string;
  description: string;
  path: string;
  locale: string;
  /** The published articles directly in it. */
  articles: number;
}

/** A language's categories and sections with an article in them or below them, in their order. */
export async function shownCollections(
  tx: Transaction,
  workspaceId: string,
  locale: string,
): Promise<ShownCollection[]> {
  const counts = tx
    .select({
      collectionId: article.collectionId,
      articles: sql<number>`count(*)::int`.as("articles"),
    })
    .from(article)
    .where(and(isShown(workspaceId), eq(article.locale, locale)))
    .groupBy(article.collectionId)
    .as("counts");
  const rows = await tx
    .select({
      id: helpCollection.id,
      groupId: helpCollection.groupId,
      parentId: helpCollection.parentId,
      name: helpCollection.name,
      description: helpCollection.description,
      path: helpCollection.path,
      locale: helpCollection.locale,
      articles: sql<number>`coalesce(${counts.articles}, 0)`,
    })
    .from(helpCollection)
    .leftJoin(counts, eq(counts.collectionId, helpCollection.id))
    .where(and(eq(helpCollection.workspaceId, workspaceId), eq(helpCollection.locale, locale)))
    .orderBy(asc(helpCollection.position), asc(sql`lower(${helpCollection.name})`));
  const filled = new Set(
    rows.filter((row) => row.articles > 0).flatMap((row) => [row.id, row.parentId]),
  );
  return rows
    .filter((row) => filled.has(row.id))
    .map((row) => ({ ...row, path: row.path ?? NO_PATH }));
}

const summary = {
  id: article.id,
  title: article.title,
  description: article.description,
  path: article.path,
  collectionId: article.collectionId,
};
export interface ShownArticle {
  id: string;
  title: string;
  description: string;
  path: string;
  collectionId: string | null;
}
const inOrder = [asc(article.position), asc(sql`lower(${article.title})`)];

async function shownArticles(
  tx: Transaction,
  workspaceId: string,
  which: SQL | undefined,
  max: number,
): Promise<ShownArticle[]> {
  const rows = await tx
    .select(summary)
    .from(article)
    .where(and(isShown(workspaceId), which))
    .orderBy(...inOrder)
    .limit(max);
  return rows.map((row) => ({ ...row, path: row.path ?? NO_PATH }));
}

/** The published articles of these collections. */
export const articlesIn = (
  tx: Transaction,
  workspaceId: string,
  collectionIds: string[],
  max: number,
) =>
  collectionIds.length === 0
    ? Promise.resolve([])
    : shownArticles(tx, workspaceId, inArray(article.collectionId, collectionIds), max);

/** A language's published articles that are in no category. */
export const looseArticles = (tx: Transaction, workspaceId: string, locale: string, max: number) =>
  shownArticles(
    tx,
    workspaceId,
    and(eq(article.locale, locale), sql`${article.collectionId} is null`),
    max,
  );

/**
 * The first articles of each category, its own and then those of its sections, by the category's ID.
 */
export async function firstArticles(
  tx: Transaction,
  workspaceId: string,
  locale: string,
  each: number,
): Promise<Map<string, ShownArticle[]>> {
  const top = sql<string>`coalesce(${helpCollection.parentId}, ${helpCollection.id})`;
  const ranked = tx
    .select({
      ...summary,
      top: top.as("top"),
      rank: sql<number>`row_number() over (partition by ${top} order by ${helpCollection.parentId} is not null, ${helpCollection.position}, ${article.position}, lower(${article.title}))::int`.as(
        "rank",
      ),
    })
    .from(article)
    .innerJoin(
      helpCollection,
      and(
        eq(helpCollection.workspaceId, article.workspaceId),
        eq(helpCollection.id, article.collectionId),
      ),
    )
    .where(and(isShown(workspaceId), eq(article.locale, locale)))
    .as("ranked");
  const rows = await tx
    .select()
    .from(ranked)
    .where(sql`${ranked.rank} <= ${each}`)
    .orderBy(ranked.rank);
  const found = new Map<string, ShownArticle[]>();
  for (const { top: id, rank: _rank, path, ...row } of rows) {
    found.set(id, [...(found.get(id) ?? []), { ...row, path: path ?? NO_PATH }]);
  }
  return found;
}

/** An article that the team put on the home page, with the first image it shows. */
export interface PopularArticle extends ShownArticle {
  imageId: string | null;
}

/** The published ones of these articles in a language, in the order the team gave. */
export async function popularArticles(
  tx: Transaction,
  workspaceId: string,
  locale: string,
  groupIds: string[],
): Promise<PopularArticle[]> {
  if (groupIds.length === 0) return [];
  const rows = await tx
    .select({ ...summary, groupId: article.groupId, body: article.body })
    .from(article)
    .where(
      and(isShown(workspaceId), eq(article.locale, locale), inArray(article.groupId, groupIds)),
    );
  return groupIds.flatMap((groupId) => {
    const row = rows.find((one) => one.groupId === groupId);
    if (row === undefined) return [];
    const { groupId: _group, body, path, ...shown } = row;
    return [{ ...shown, path: path ?? NO_PATH, imageId: imageIdsIn(body)[0] ?? null }];
  });
}

const page = {
  id: article.id,
  locale: article.locale,
  groupId: article.groupId,
  collectionId: article.collectionId,
  title: article.title,
  description: article.description,
  body: article.body,
  path: article.path,
  publishedAt: article.publishedAt,
  updatedAt: article.updatedAt,
};
export interface ArticlePage {
  id: string;
  locale: string;
  groupId: string;
  collectionId: string | null;
  title: string;
  description: string;
  body: string;
  path: string;
  publishedAt: Date | null;
  updatedAt: Date;
}

export type FoundPage =
  | { kind: "article"; article: ArticlePage }
  | { kind: "collection"; id: string; locale: string }
  | { kind: "redirect"; to: string };

/** What an address shows: its own page, an old address's forward, or the page its ID names. */
export async function findPage(
  tx: Transaction,
  workspaceId: string,
  path: string,
  defaultLocale: string,
): Promise<FoundPage | null> {
  const exact = await readArticlePage(tx, workspaceId, eq(article.path, path));
  if (exact !== null) return { kind: "article", article: exact };
  const [collection] = await tx
    .select({ id: helpCollection.id, locale: helpCollection.locale })
    .from(helpCollection)
    .where(and(eq(helpCollection.workspaceId, workspaceId), eq(helpCollection.path, path)));
  if (collection !== undefined) return { kind: "collection", ...collection };
  const [redirect] = await tx
    .select({ to: helpRedirect.target })
    .from(helpRedirect)
    .where(and(eq(helpRedirect.workspaceId, workspaceId), eq(helpRedirect.path, path)));
  if (redirect !== undefined) return { kind: "redirect", to: redirect.to };
  const named = pageNamedBy(path);
  if (named === null) return null;
  const locale = named.locale ?? defaultLocale;
  if (named.kind === "article") {
    const [row] = await tx
      .select({ path: article.path })
      .from(article)
      .where(and(isShown(workspaceId), eq(article.code, named.code), eq(article.locale, locale)))
      .limit(1);
    return row?.path == null ? null : { kind: "redirect", to: row.path };
  }
  const [row] = await tx
    .select({ path: helpCollection.path })
    .from(helpCollection)
    .where(
      and(
        eq(helpCollection.workspaceId, workspaceId),
        eq(helpCollection.code, named.code),
        eq(helpCollection.locale, locale),
        isNotNull(helpCollection.path),
      ),
    )
    .limit(1);
  return row?.path == null ? null : { kind: "redirect", to: row.path };
}

export async function readArticlePage(
  tx: Transaction,
  workspaceId: string,
  which: SQL,
): Promise<ArticlePage | null> {
  const [row] = await tx
    .select(page)
    .from(article)
    .where(and(isShown(workspaceId), which));
  return row === undefined ? null : { ...row, path: row.path ?? NO_PATH };
}

/** The article that shows what a design does: the first popular one, or else the longest. */
export async function exampleArticle(
  tx: Transaction,
  workspaceId: string,
  locale: string,
  popularId: string | null,
): Promise<ArticlePage | null> {
  const [row] = await tx
    .select(page)
    .from(article)
    .where(and(isShown(workspaceId), eq(article.locale, locale)))
    .orderBy(
      desc(sql`${article.groupId} is not distinct from ${popularId}::uuid`),
      desc(sql`length(${article.body})`),
    )
    .limit(1);
  return row === undefined ? null : { ...row, path: row.path ?? NO_PATH };
}

/** The addresses of a page in its other languages, and its own. */
export async function translations(
  tx: Transaction,
  workspaceId: string,
  of: { articleGroup: string } | { collectionId: string },
): Promise<{ locale: string; path: string }[]> {
  const rows =
    "articleGroup" in of
      ? await tx
          .select({ locale: article.locale, path: article.path })
          .from(article)
          .where(and(isShown(workspaceId), eq(article.groupId, of.articleGroup)))
      : await tx
          .select({ locale: helpCollection.locale, path: helpCollection.path })
          .from(helpCollection)
          .where(
            and(
              eq(helpCollection.workspaceId, workspaceId),
              sql`${helpCollection.groupId} = (select group_id from ${helpCollection} where workspace_id = ${workspaceId} and id = ${of.collectionId})`,
              // A category with nothing to read has no page worth a link.
              sql`exists (select 1 from ${article} as a left join ${helpCollection} as c on c.workspace_id = a.workspace_id and c.id = a.collection_id where a.workspace_id = ${workspaceId} and a.published_at is not null and a.path is not null and (c.id = ${helpCollection.id} or c.parent_id = ${helpCollection.id}))`,
            ),
          );
  return rows.flatMap(({ locale, path }) => (path === null ? [] : [{ locale, path }]));
}

export interface SitemapEntry {
  path: string;
  updatedAt: Date;
  title: string;
  description: string;
  locale: string;
  collectionId: string | null;
}

/** Every published article, for the sitemap and for llms.txt. */
export async function allArticles(
  tx: Transaction,
  workspaceId: string,
  locale?: string,
): Promise<SitemapEntry[]> {
  const rows = await tx
    .select({ ...summary, locale: article.locale, updatedAt: article.updatedAt })
    .from(article)
    .where(and(isShown(workspaceId), locale === undefined ? undefined : eq(article.locale, locale)))
    .orderBy(asc(article.locale), ...inOrder);
  return rows.map((row) => ({ ...row, path: row.path ?? NO_PATH }));
}

const IMAGE_ID = /image:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g;
/** The IDs of the uploaded images an article shows. */
export const imageIdsIn = (body: string): string[] => [
  ...new Set([...body.matchAll(IMAGE_ID)].flatMap((found) => found[1] ?? [])),
];

/** The sizes of an article's images, so a page keeps their place while they load. */
export async function imagesOf(
  tx: Transaction,
  workspaceId: string,
  body: string,
  urlOf: (imageId: string) => string,
): Promise<Map<string, ShownImage>> {
  const ids = imageIdsIn(body);
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: helpImage.id, width: helpImage.width, height: helpImage.height })
    .from(helpImage)
    .where(and(eq(helpImage.workspaceId, workspaceId), inArray(helpImage.id, ids)));
  return new Map(
    rows.map(({ id, width, height }) => [`image:${id}`, { src: urlOf(id), width, height }]),
  );
}

/**
 * Gives each published article, and each category that holds one, its address, once the help center
 * is public. An address never changes after that. Call it at the end of every write that can publish,
 * which holds `lockHelpCenter`.
 */
export async function givePaths(tx: Transaction, workspaceId: string): Promise<void> {
  const center = await readCenter(tx, workspaceId);
  if (center === null || !center.isPublic) return;
  const articles = await tx
    .select({
      id: article.id,
      title: article.title,
      locale: article.locale,
      code: article.code,
    })
    .from(article)
    .where(
      and(
        eq(article.workspaceId, workspaceId),
        isNotNull(article.publishedAt),
        sql`${article.path} is null`,
      ),
    );
  if (articles.length > 0) {
    const given = articles.map((row) => {
      const code = row.code ?? newCode();
      return sql`(${row.id}::uuid, ${code}, ${pagePath("article", row.locale, row.title, code)})`;
    });
    await tx.execute(sql`
      update article as a set code = g.code, path = g.path
      from (values ${sql.join(given, sql`, `)}) as g (id, code, path)
      where a.workspace_id = ${workspaceId} and a.id = g.id`);
  }
  const collections = await tx
    .select({
      id: helpCollection.id,
      name: helpCollection.name,
      locale: helpCollection.locale,
      code: helpCollection.code,
    })
    .from(helpCollection)
    .where(
      and(
        eq(helpCollection.workspaceId, workspaceId),
        sql`${helpCollection.path} is null`,
        sql`exists (select 1 from article as a left join help_collection as c on c.workspace_id = a.workspace_id and c.id = a.collection_id where a.workspace_id = ${workspaceId} and a.published_at is not null and (c.id = ${helpCollection.id} or c.parent_id = ${helpCollection.id}))`,
      ),
    );
  if (collections.length > 0) {
    const given = collections.map((row) => {
      const code = row.code ?? newCode();
      return sql`(${row.id}::uuid, ${code}, ${pagePath("category", row.locale, row.name, code)})`;
    });
    await tx.execute(sql`
      update help_collection as c set code = g.code, path = g.path
      from (values ${sql.join(given, sql`, `)}) as g (id, code, path)
      where c.workspace_id = ${workspaceId} and c.id = g.id`);
  }
}

/** Remembers the imported ones of these that the team deleted, so the next import leaves them out. */
export async function noteDeleted(
  tx: Transaction,
  workspaceId: string,
  rows: { sourceId: string | null; path: string | null }[],
): Promise<void> {
  const imported = rows.flatMap(({ sourceId, path }) =>
    sourceId === null ? [] : [{ workspaceId, sourceId, path }],
  );
  if (imported.length > 0) await tx.insert(helpDeleted).values(imported).onConflictDoNothing();
}

export async function addVote(
  tx: Transaction,
  workspaceId: string,
  articleId: string,
  didHelp: boolean,
): Promise<void> {
  const [shown] = await tx
    .select({ id: article.id })
    .from(article)
    .where(and(isShown(workspaceId), eq(article.id, articleId)));
  if (shown === undefined) return;
  const column = didHelp ? articleVote.helped : articleVote.notHelped;
  await tx
    .insert(articleVote)
    .values({ workspaceId, articleId, helped: didHelp ? 1 : 0, notHelped: didHelp ? 0 : 1 })
    .onConflictDoUpdate({
      target: [articleVote.workspaceId, articleVote.articleId],
      set: didHelp ? { helped: sql`${column} + 1` } : { notHelped: sql`${column} + 1` },
    });
}

/** Searches that found nothing, kept for a workspace. Past it, the oldest go. */
const MISSES_MAX = 1000;
const MISS_DAYS = 90;
const MISS_QUERY_MAX = 100;
/** A visitor who types makes a search of each pause. This long after one, a longer one replaces it. */
const TYPING_SECONDS = 30;

/** Notes a search that found no article, for the team to see what is missing. */
export async function noteMiss(
  tx: Transaction,
  workspaceId: string,
  locale: string,
  search: string,
): Promise<void> {
  const query = search.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (query.length < 3 || query.length > MISS_QUERY_MAX) return;
  const mine = and(eq(helpMiss.workspaceId, workspaceId), eq(helpMiss.locale, locale));
  await tx
    .delete(helpMiss)
    .where(
      and(
        mine,
        ne(helpMiss.query, query),
        eq(helpMiss.times, 1),
        sql`${helpMiss.lastAt} > now() - ${TYPING_SECONDS} * interval '1 second'`,
        sql`starts_with(${query}, ${helpMiss.query})`,
      ),
    );
  await tx
    .insert(helpMiss)
    .values({ workspaceId, locale, query })
    .onConflictDoUpdate({
      target: [helpMiss.workspaceId, helpMiss.locale, helpMiss.query],
      set: { times: sql`${helpMiss.times} + 1`, lastAt: sql`now()` },
    });
  await tx.execute(sql`
    delete from help_miss where workspace_id = ${workspaceId} and (
      last_at < now() - ${MISS_DAYS} * interval '1 day'
      or last_at < (select last_at from help_miss where workspace_id = ${workspaceId}
        order by last_at desc offset ${MISSES_MAX} limit 1))`);
}
