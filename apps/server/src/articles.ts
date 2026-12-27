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
import { article } from "./db/schema.ts";
import { type Database, lockWrites, type Transaction, withWorkspace } from "./db/tenant.ts";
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
import { boundedText } from "./inputs.ts";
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

export const ArticleSearch = z.string().trim().min(1).max(200);

const LIMIT = failure("article_limit", `A workspace can have ${ARTICLES_MAX} help articles.`);

const Listed = z
  .object({
    id: z.string(),
    title: z.string(),
    publishedAt: z.string().nullable().openapi({ description: "Null for a draft" }),
    updatedAt: z.string(),
  })
  .openapi("ListedArticle");

const Article = Listed.extend({
  body: z.string().openapi({ description: "The text, in the same Markdown as a message" }),
}).openapi("Article", {
  example: {
    id: "6a1f0c3e-2b7d-4c58-9e40-7d3b5a9f1c26",
    title: "How to get a refund",
    body: "You can get a full refund within 30 days. Open **Billing** and choose **Refund**.",
    publishedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  },
});

/** An article as a visitor reads it. */
export const PublicArticle = z
  .object({ id: z.string(), title: z.string(), body: z.string() })
  .openapi("PublicArticle");
export const PublicArticles = z.object({
  articles: z.array(PublicArticle.omit({ body: true })),
});

const articleParams = workspaceParams.extend({ articleId: z.uuid() });
const Title = boundedText(ARTICLE_TITLE_MAX);
const ArticleBody = boundedText(ARTICLE_BODY_MAX);

const listRoute = createRoute({
  method: "get",
  path: PREFIX,
  security: SESSION_OR_KEY,
  summary: "List help articles by title or search them by keyword, best matches first",
  description: `API keys can read published articles. Members can also read drafts. With \`q\`, the list returns up to ${FOUND_MAX} articles matching at least one search term. It omits article bodies.`,
  request: { params: workspaceParams, query: z.object({ q: ArticleSearch.optional() }) },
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
    body: jsonBody(z.object({ title: Title, body: ArticleBody, isPublished: z.boolean() })),
  },
  responses: {
    201: jsonAnswer("The article", Article),
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer(`article_limit: the workspace has ${ARTICLES_MAX} already`),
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
          isPublished: z.boolean().optional(),
        })
        .refine((change) => Object.keys(change).length > 0, {
          message: "Change at least one field",
        }),
    ),
  },
  responses: { 200: jsonAnswer("The article", Article), ...ROLE_WRITE_ERRORS },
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
  title: article.title,
  publishedAt: article.publishedAt,
  updatedAt: article.updatedAt,
};
const columns = { ...listed, body: article.body };

const view = <Row extends { publishedAt: Date | null; updatedAt: Date }>(row: Row) => ({
  ...row,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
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

const visible = (workspaceId: string, publishedOnly: boolean) =>
  and(
    eq(article.workspaceId, workspaceId),
    publishedOnly ? isNotNull(article.publishedAt) : undefined,
  );

/** The workspace's articles by title, or with `q` the ones that hold most of its words first. */
export async function listArticles(
  tx: Transaction,
  workspaceId: string,
  { q, publishedOnly }: { q?: string | undefined; publishedOnly: boolean },
) {
  const all = visible(workspaceId, publishedOnly);
  if (q === undefined) {
    const rows = await tx
      .select(listed)
      .from(article)
      .where(all)
      .orderBy(asc(sql`lower(${article.title})`));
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
    .where(and(all, sql`${article.search} @@ ${any}`))
    .orderBy(sql`${matched} desc`, sql`ts_rank(${article.search}, ${any}) desc`, article.id)
    .limit(FOUND_MAX);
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
    .where(and(visible(workspaceId, publishedOnly), eq(article.id, articleId)));
  return row === undefined ? null : view(row);
}

/** Whether the widget has any article to offer. */
export async function hasPublishedArticles(tx: Transaction, workspaceId: string) {
  const [row] = await tx
    .select({ id: article.id })
    .from(article)
    .where(visible(workspaceId, true))
    .limit(1);
  return row !== undefined;
}

/**
 * The help articles. Owners and admins write them, and visitors read the published ones in the
 * widget. Each write records `workspace.changed` and wakes the open operator apps.
 */
export function registerArticleRoutes(app: App, db: Database, live: Live): void {
  const thisArticle = (workspaceId: string, articleId: string) =>
    and(eq(article.workspaceId, workspaceId), eq(article.id, articleId));
  /** Runs a write. The widget's appearance says whether there are articles, so it is read again. */
  const write = async <T extends object | null>(
    workspaceId: string,
    work: (tx: Transaction) => Promise<T>,
  ) => {
    const outcome = await changeWorkspace(db, live, workspaceId, work);
    forgetAppearances();
    return outcome;
  };

  app.openapi(listRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { q } = c.req.valid("query");
    const publishedOnly = c.get("actor").kind === "key";
    const articles = await withWorkspace(db, id, (tx) =>
      listArticles(tx, id, { q, publishedOnly }),
    );
    return c.json({ articles }, 200);
  });

  app.openapi(readRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const publishedOnly = c.get("actor").kind === "key";
    const found = await withWorkspace(db, id, (tx) =>
      readArticle(tx, id, articleId, publishedOnly),
    );
    return found === null ? c.json(NOT_FOUND, 404) : c.json(found, 200);
  });

  app.openapi(addRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { title, body, isPublished } = c.req.valid("json");
    const outcome = await write(id, async (tx) => {
      // Two adds at once take turns, so neither can pass the limit.
      await lockWrites(tx, "articles", id);
      if ((await tx.$count(article, eq(article.workspaceId, id))) >= ARTICLES_MAX) return LIMIT;
      const [row] = await tx
        .insert(article)
        .values({ workspaceId: id, title, body, publishedAt: isPublished ? sql`now()` : null })
        .returning(columns);
      if (row === undefined) throw new Error("The article insert returned no row");
      return view(row);
    });
    if ("error" in outcome) return c.json(outcome, 409);
    return c.json(outcome, 201);
  });

  app.openapi(changeRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const { isPublished, ...words } = c.req.valid("json");
    const outcome = await write(id, async (tx) => {
      const [row] = await tx
        .update(article)
        .set({
          ...words,
          // An article published already keeps its date.
          ...(isPublished !== undefined && {
            publishedAt: isPublished ? sql`coalesce(${article.publishedAt}, now())` : null,
          }),
          updatedAt: sql`now()`,
        })
        .where(thisArticle(id, articleId))
        .returning(columns);
      return row === undefined ? null : view(row);
    });
    return outcome === null ? c.json(NOT_FOUND, 404) : c.json(outcome, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const outcome = await write(id, async (tx) => {
      const deleted = await tx
        .delete(article)
        .where(thisArticle(id, articleId))
        .returning({ id: article.id });
      return deleted.length === 0 ? null : { ok: true as const };
    });
    return outcome === null ? c.json(NOT_FOUND, 404) : c.json(outcome, 200);
  });
}
