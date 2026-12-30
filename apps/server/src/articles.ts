import { createRoute, z } from "@hono/zod-openapi";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  ARTICLES_MAX,
} from "../../../packages/widget/src/shared.ts";
import { SESSION, SESSION_OR_KEY } from "./api-security.ts";
import type { App } from "./app.ts";
import { forgetAppearances } from "./appearance-cache.ts";
import { article, articleVote, helpCollection } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  INVALID,
  jsonAnswer,
  jsonBody,
  KEY_LIMITED,
  MEMBER_ERRORS,
  NOT_FOUND,
  okContent,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { Locale } from "./help/addresses.ts";
import { baseOf, type HelpHosts, lockHelpCenter, readCenter } from "./help/center.ts";
import { givePaths, imageIdsIn, noteDeleted } from "./help/content.ts";
import { dropUnusedImages } from "./help/images.ts";
import { boundedText, textWithoutNul } from "./inputs.ts";
import type { Live } from "./live.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { changeWorkspace } from "./messages.ts";
import { allowed } from "./team.ts";

const PREFIX = `${WORKSPACE_PREFIX}/{workspaceId}/articles`;

/** The most articles a search answers, the best match first. */
const FOUND_MAX = 10;
/** The most words of a search that count. */
const SEARCH_WORDS_MAX = 12;
/** A shorter word, such as "to", says nothing of what an article is about. */
const WORD_MIN = 3;

/** The language of an article in a workspace that chose none. */
const DEFAULT_LOCALE = "en";

export const ArticleSearch = z.string().trim().min(1).max(200);

const TRANSLATION_EXISTS = failure(
  "translation_exists",
  "This article has a text in this language already.",
);
const WRONG_LANGUAGE = failure("wrong_language", "This category is in another language.");
const LIMIT = failure("article_limit", `A workspace can have ${ARTICLES_MAX} help articles.`);

const Listed = z
  .object({
    id: z.string(),
    locale: z.string().openapi({ description: "The article's language, such as `en` or `pt-br`" }),
    groupId: z.string().openapi({ description: "The same in each translation of the article" }),
    categoryId: z.string().nullable(),
    title: z.string(),
    description: z.string(),
    url: z.string().nullable().openapi({
      description: "The page on the public help center, or null while it has none",
    }),
    helped: z.number().openapi({ description: "Readers who said that the article helped" }),
    notHelped: z.number(),
    publishedAt: z.string().nullable().openapi({ description: "Null for a draft" }),
    updatedAt: z.string(),
  })
  .openapi("ListedArticle");

const Article = Listed.extend({
  body: z.string().openapi({
    description:
      "The text in Markdown: headings, lists, tables, images, quotes, code, callouts (`| tip`, `|| information`, `||| warning`) and videos",
  }),
}).openapi("Article", {
  example: {
    id: "6a1f0c3e-2b7d-4c58-9e40-7d3b5a9f1c26",
    locale: "en",
    groupId: "0b9c6b58-6b0f-4b0e-9d0f-2f1f3d3f7a11",
    categoryId: null,
    title: "How to get a refund",
    description: "Refunds are free within 30 days.",
    url: "https://help.acme.com/en/article/how-to-get-a-refund-1fkjw73/",
    helped: 12,
    notHelped: 1,
    body: "You can get a full refund within 30 days. Open **Billing** and choose **Refund**.",
    publishedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  },
});

/** An article as a visitor reads it. */
export const PublicArticle = z
  .object({
    id: z.string(),
    title: z.string(),
    body: z.string().openapi({ description: "The text in Markdown" }),
    content: z.array(z.unknown()).openapi({
      description:
        "The text as a tree. A string is text, and an array is an element: its tag, its attributes or null, and what it holds",
    }),
  })
  .openapi("PublicArticle");
export const PublicArticles = z.object({
  articles: z.array(PublicArticle.pick({ id: true, title: true })),
});

const articleParams = workspaceParams.extend({ articleId: z.uuid() });
const Title = boundedText(ARTICLE_TITLE_MAX);
const ArticleBody = boundedText(ARTICLE_BODY_MAX);
/** What a search result shows of an article, so a longer one says nothing more. */
const ARTICLE_ABOUT_MAX = 500;
const About = textWithoutNul.trim().max(ARTICLE_ABOUT_MAX);

/** What an agent writes. A person publishes it. */
export const ArticleDraft = z.object({
  articleId: z.uuid().optional().describe("A draft to replace. Leave it out for a new one"),
  title: Title,
  body: ArticleBody,
  description: About.optional().describe("One or two sentences for search engines and lists"),
  locale: Locale.optional().describe("The language. The default is the help center's first one"),
  translationOf: z.uuid().optional().describe("The article that this one translates"),
});
export const ARTICLE_PUBLISHED = failure(
  "article_published",
  "This article is published, so only a person can change it. Write a new draft.",
);

const listRoute = createRoute({
  method: "get",
  path: PREFIX,
  security: SESSION_OR_KEY,
  summary: "List help articles in the team's order or search them by keyword, best matches first",
  description: `API keys can read published articles. Members can also read drafts. With \`q\`, the list returns up to ${FOUND_MAX} articles matching at least one search term. It omits article bodies.`,
  request: {
    params: workspaceParams,
    query: z.object({ q: ArticleSearch.optional(), locale: Locale.optional() }),
  },
  responses: {
    ...INVALID,
    ...KEY_LIMITED,
    200: jsonAnswer("The articles", z.object({ articles: z.array(Listed) })),
    ...MEMBER_ERRORS,
  },
});

const readRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{articleId}`,
  security: SESSION_OR_KEY,
  summary: "Get a help article. API keys can only read published articles",
  request: { params: articleParams },
  responses: {
    ...INVALID,
    ...KEY_LIMITED,
    200: jsonAnswer("The article", Article),
    ...MEMBER_ERRORS,
  },
});

const addRoute = createRoute({
  method: "post",
  path: PREFIX,
  security: SESSION,
  summary: `Add a help article. Owners and admins only, up to ${ARTICLES_MAX} per workspace`,
  request: {
    params: workspaceParams,
    body: jsonBody(
      z.object({
        title: Title,
        body: ArticleBody,
        isPublished: z.boolean(),
        description: About.optional(),
        locale: Locale.optional().openapi({
          description: "The article's language. The default is the help center's first language",
        }),
        categoryId: z.uuid().nullable().optional(),
        translationOf: z.uuid().optional().openapi({
          description: "The ID of the same article in another language",
        }),
      }),
    ),
  },
  responses: {
    201: jsonAnswer("The article", Article),
    ...ROLE_WRITE_ERRORS,
    404: errorAnswer("not_found: there is no such category, or no article to translate"),
    409: errorAnswer(
      `article_limit: the workspace has ${ARTICLES_MAX} already. translation_exists: the article has a text in this language. wrong_language: the category is in another language`,
    ),
  },
});

const changeRoute = createRoute({
  method: "patch",
  path: `${PREFIX}/{articleId}`,
  security: SESSION,
  summary:
    "Change a help article, publish it or make it a draft again. Owners and admins only. The widget can cache the help button setting for 5 minutes. Visitors see edits when they reopen an article",
  request: {
    params: articleParams,
    body: jsonBody(
      z
        .object({
          title: Title.optional(),
          body: ArticleBody.optional(),
          description: About.optional(),
          categoryId: z.uuid().nullable().optional(),
          isPublished: z.boolean().optional(),
        })
        .refine((change) => Object.keys(change).length > 0, {
          message: "Change at least one field",
        }),
    ),
  },
  responses: {
    200: jsonAnswer("The article", Article),
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer("wrong_language: the category is in another language"),
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: `${PREFIX}/{articleId}`,
  security: SESSION,
  summary: "Delete a help article. Owners and admins only",
  request: { params: articleParams },
  responses: { 200: { description: "Deleted", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const listed = {
  id: article.id,
  locale: article.locale,
  groupId: article.groupId,
  categoryId: article.collectionId,
  title: article.title,
  description: article.description,
  path: article.path,
  helped: sql<number>`coalesce(${articleVote.helped}, 0)`,
  notHelped: sql<number>`coalesce(${articleVote.notHelped}, 0)`,
  publishedAt: article.publishedAt,
  updatedAt: article.updatedAt,
};
const columns = { ...listed, body: article.body };

const view = <Row extends { publishedAt: Date | null; updatedAt: Date }>({
  publishedAt,
  updatedAt,
  ...row
}: Row) => ({
  ...row,
  publishedAt: publishedAt?.toISOString() ?? null,
  updatedAt: updatedAt.toISOString(),
});

/**
 * The words of a search, or all of them when each is short. Letters and digits only. A long word
 * loses a final "s", so a plural also finds its singular, in each language the widget has but German.
 */
function searchWords(text: string): string[] {
  const found = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = [
    ...new Set(found.map((word) => (word.length > WORD_MIN ? word.replace(/s$/, "") : word))),
  ];
  const long = words.filter((word) => word.length >= WORD_MIN);
  return (long.length > 0 ? long : words).slice(0, SEARCH_WORDS_MAX);
}

const itsVotes = and(
  eq(articleVote.workspaceId, article.workspaceId),
  eq(articleVote.articleId, article.id),
);

interface Which {
  publishedOnly: boolean;
  /** Only this language's articles. */
  locale?: string | undefined;
}

const visible = (workspaceId: string, { publishedOnly, locale }: Which) =>
  and(
    eq(article.workspaceId, workspaceId),
    publishedOnly ? isNotNull(article.publishedAt) : undefined,
    locale === undefined ? undefined : eq(article.locale, locale),
  );

/** The workspace's articles in the team's order, or with `q` the ones that hold most of its words first. */
export async function listArticles(
  tx: Transaction,
  workspaceId: string,
  { q, max, ...which }: Which & { q?: string | undefined; max?: number },
) {
  const all = visible(workspaceId, which);
  if (q === undefined) {
    const rows = await tx
      .select(listed)
      .from(article)
      .leftJoin(articleVote, itsVotes)
      .where(all)
      .orderBy(asc(article.position), asc(sql`lower(${article.title})`))
      .limit(max ?? ARTICLES_MAX);
    return rows.map(view);
  }
  const words = searchWords(q);
  if (words.length === 0) return [];
  // `:*` finds a word by its start, so "refund" finds "refunds". No character of a word means
  // anything to to_tsquery.
  const has = (word: string) => sql`to_tsquery('simple', ${`${word}:*`})`;
  const matched = sql.join(
    words.map((word) => sql`(${article.search} @@ ${has(word)})::int`),
    sql` + `,
  );
  const any = sql`to_tsquery('simple', ${words.map((word) => `${word}:*`).join(" | ")})`;
  const rows = await tx
    .select(listed)
    .from(article)
    .leftJoin(articleVote, itsVotes)
    .where(and(all, sql`${article.search} @@ ${any}`))
    .orderBy(sql`${matched} desc`, sql`ts_rank(${article.search}, ${any}) desc`, article.id)
    .limit(max ?? FOUND_MAX);
  return rows.map(view);
}

/** One article, or null when there is none, or only a draft for a reader of the published ones. */
export async function readArticle(
  tx: Transaction,
  workspaceId: string,
  articleId: string,
  publishedOnly: boolean,
) {
  const [row] = await tx
    .select(columns)
    .from(article)
    .leftJoin(articleVote, itsVotes)
    .where(and(visible(workspaceId, { publishedOnly }), eq(article.id, articleId)));
  return row === undefined ? null : view(row);
}

/**
 * The language to answer a reader in: theirs, a regional form of it, or the help center's first one.
 * Undefined when no article is in any of those, so the reader gets them all.
 */
export async function readerLocale(tx: Transaction, workspaceId: string, wanted: string) {
  const rows = await tx
    .selectDistinct({ locale: article.locale })
    .from(article)
    .where(visible(workspaceId, { publishedOnly: true }));
  const spoken = rows.map((row) => row.locale).sort();
  const [language] = wanted.split("-");
  const first = (await readCenter(tx, workspaceId))?.defaultLocale ?? DEFAULT_LOCALE;
  return (
    spoken.find((one) => one === wanted) ??
    spoken.find((one) => one === language) ??
    spoken.find((one) => one.split("-")[0] === language) ??
    spoken.find((one) => one === first)
  );
}

/** Whether the widget has any article to offer. */
export async function hasPublishedArticles(tx: Transaction, workspaceId: string) {
  const [row] = await tx
    .select({ id: article.id })
    .from(article)
    .where(visible(workspaceId, { publishedOnly: true }))
    .limit(1);
  return row !== undefined;
}

/** What an article is written with. A missing part stays as it is. */
export interface ArticleWrite {
  title?: string | undefined;
  body?: string | undefined;
  description?: string | undefined;
  categoryId?: string | null | undefined;
  isPublished?: boolean | undefined;
}

export type NewArticle = ArticleWrite & {
  title: string;
  body: string;
  locale?: string | undefined;
  translationOf?: string | undefined;
};

/** Whether an article of this language can go in the category. Null is no category. */
async function categoryRefusal(
  tx: Transaction,
  workspaceId: string,
  categoryId: string | null | undefined,
  locale: string,
) {
  if (categoryId == null) return null;
  const [row] = await tx
    .select({ locale: helpCollection.locale })
    .from(helpCollection)
    .where(and(eq(helpCollection.workspaceId, workspaceId), eq(helpCollection.id, categoryId)));
  if (row === undefined) return NOT_FOUND;
  return row.locale === locale ? null : WRONG_LANGUAGE;
}

/** Adds an article in the caller's transaction, which holds `lockHelpCenter`. A translation goes in the original's category. */
export async function addArticle(
  tx: Transaction,
  workspaceId: string,
  { translationOf, isPublished = false, ...given }: NewArticle,
) {
  if ((await tx.$count(article, eq(article.workspaceId, workspaceId))) >= ARTICLES_MAX) {
    return LIMIT;
  }
  const locale =
    given.locale ?? (await readCenter(tx, workspaceId))?.defaultLocale ?? DEFAULT_LOCALE;
  let { categoryId } = given;
  let groupId: string | undefined;
  if (translationOf !== undefined) {
    const original = await readArticle(tx, workspaceId, translationOf, false);
    if (original === null) return NOT_FOUND;
    groupId = original.groupId;
    const [known] = await tx
      .select({ id: article.id })
      .from(article)
      .where(
        and(
          eq(article.workspaceId, workspaceId),
          eq(article.groupId, groupId),
          eq(article.locale, locale),
        ),
      );
    if (known !== undefined) return TRANSLATION_EXISTS;
    if (categoryId === undefined && original.categoryId !== null) {
      const [same] = await tx
        .select({ id: helpCollection.id })
        .from(helpCollection)
        .where(
          and(
            eq(helpCollection.workspaceId, workspaceId),
            eq(helpCollection.locale, locale),
            sql`${helpCollection.groupId} = (select group_id from help_collection where workspace_id = ${workspaceId} and id = ${original.categoryId})`,
          ),
        );
      categoryId = same?.id;
    }
  }
  const refusal = await categoryRefusal(tx, workspaceId, categoryId, locale);
  if (refusal !== null) return refusal;
  const [row] = await tx
    .insert(article)
    .values({
      workspaceId,
      locale,
      title: given.title,
      body: given.body,
      description: given.description ?? "",
      collectionId: categoryId ?? null,
      ...(groupId !== undefined && { groupId }),
      publishedAt: isPublished ? sql`now()` : null,
    })
    .returning({ id: article.id });
  if (row === undefined) throw new Error("The article insert returned no row");
  await givePaths(tx, workspaceId);
  return row;
}

/** Changes an article in the caller's transaction, which holds `lockHelpCenter`. Null when there is none. */
export async function changeArticle(
  tx: Transaction,
  workspaceId: string,
  articleId: string,
  { isPublished, categoryId, ...words }: ArticleWrite,
) {
  const known = await readArticle(tx, workspaceId, articleId, false);
  if (known === null) return null;
  const refusal = await categoryRefusal(tx, workspaceId, categoryId, known.locale);
  if (refusal !== null) return refusal;
  // A move to another category, or a publish, changes no word, and the page's date says so.
  const isEdited =
    (words.title !== undefined && words.title !== known.title) ||
    (words.body !== undefined && words.body !== known.body) ||
    (words.description !== undefined && words.description !== known.description);
  await tx
    .update(article)
    .set({
      ...words,
      ...(categoryId !== undefined && { collectionId: categoryId }),
      // An article published already keeps its date.
      ...(isPublished !== undefined && {
        publishedAt: isPublished ? sql`coalesce(${article.publishedAt}, now())` : null,
      }),
      updatedAt: isEdited ? sql`now()` : article.updatedAt,
    })
    .where(and(eq(article.workspaceId, workspaceId), eq(article.id, articleId)));
  if (words.body !== undefined) {
    const shown = new Set(imageIdsIn(words.body));
    if (imageIdsIn(known.body).some((id) => !shown.has(id))) {
      await dropUnusedImages(tx, workspaceId);
    }
  }
  await givePaths(tx, workspaceId);
  return { id: articleId };
}

/**
 * The help articles. Owners and admins write them, and visitors read the published ones in the
 * widget and on the public help center. Each write records `workspace.changed` and wakes the open
 * operator apps.
 */
export function registerArticleRoutes(app: App, db: Database, live: Live, hosts: HelpHosts): void {
  /** Runs a write. The widget's appearance says whether there are articles, so it is read again. */
  const write = async <T extends object | null>(
    workspaceId: string,
    work: (tx: Transaction) => Promise<T>,
  ) => {
    const outcome = await changeWorkspace(db, live, workspaceId, async (tx) => {
      await lockHelpCenter(tx, workspaceId);
      return work(tx);
    });
    forgetAppearances();
    return outcome;
  };
  /** The article after a write, or the write's refusal. */
  const written = async <Refused extends { error: unknown }>(
    tx: Transaction,
    workspaceId: string,
    outcome: { id: string } | Refused,
  ) => {
    if (!("id" in outcome)) return outcome;
    const row = await readArticle(tx, workspaceId, outcome.id, false);
    if (row === null) throw new Error("The article is gone after its write");
    return (await withUrls(tx, hosts, workspaceId))(row);
  };

  app.openapi(listRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { q, locale } = c.req.valid("query");
    const publishedOnly = c.get("actor").kind === "key";
    const articles = await withWorkspace(db, id, async (tx) => {
      const rows = await listArticles(tx, id, { q, publishedOnly, locale });
      return rows.map(await withUrls(tx, hosts, id));
    });
    return c.json({ articles }, 200);
  });

  app.openapi(readRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const publishedOnly = c.get("actor").kind === "key";
    const found = await withWorkspace(db, id, async (tx) => {
      const row = await readArticle(tx, id, articleId, publishedOnly);
      return row === null ? null : (await withUrls(tx, hosts, id))(row);
    });
    return found === null ? c.json(NOT_FOUND, 404) : c.json(found, 200);
  });

  app.openapi(addRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const given = c.req.valid("json");
    const outcome = await write(id, async (tx) => written(tx, id, await addArticle(tx, id, given)));
    if ("error" in outcome) {
      return outcome === NOT_FOUND ? c.json(NOT_FOUND, 404) : c.json(outcome, 409);
    }
    return c.json(outcome, 201);
  });

  app.openapi(changeRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const change = c.req.valid("json");
    const outcome = await write(id, async (tx) => {
      const changed = await changeArticle(tx, id, articleId, change);
      return changed === null ? null : written(tx, id, changed);
    });
    if (outcome === null || outcome === NOT_FOUND) return c.json(NOT_FOUND, 404);
    return "error" in outcome ? c.json(outcome, 409) : c.json(outcome, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const outcome = await write(id, async (tx) => {
      const [deleted] = await tx
        .delete(article)
        .where(and(eq(article.workspaceId, id), eq(article.id, articleId)))
        .returning({ body: article.body, sourceId: article.sourceId, path: article.path });
      if (deleted === undefined) return null;
      await noteDeleted(tx, id, [deleted]);
      if (imageIdsIn(deleted.body).length > 0) await dropUnusedImages(tx, id);
      return { ok: true as const };
    });
    return outcome === null ? c.json(NOT_FOUND, 404) : c.json(outcome, 200);
  });
}

/** Gives rows their page's address, which only a public help center has. */
async function withUrls(tx: Transaction, hosts: HelpHosts, workspaceId: string) {
  const center = await readCenter(tx, workspaceId);
  const base = center?.isPublic ? baseOf(hosts, center) : null;
  return <Row extends { path: string | null; publishedAt: string | null }>({
    path,
    ...row
  }: Row) => ({
    ...row,
    url: base === null || path === null || row.publishedAt === null ? null : base + path,
  });
}
