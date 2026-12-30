import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import serverPackage from "../../package.json" with { type: "json" };
import { ArticleSearch, listArticles } from "../articles.ts";
import { type Database, readSlowly, type Transaction, withWorkspace } from "../db/tenant.ts";
import { NOT_FOUND } from "../errors.ts";
import { UNTRUSTED_TEXT } from "../inputs.ts";
import { invalidArguments, missingIsRequired, withoutFormatPatterns } from "../mcp.ts";
import {
  answerRpc,
  INVALID_PARAMS,
  type Outcome,
  rpcError,
  rpcResult,
  toolResult,
} from "../mcp-rpc.ts";
import type { ImageUrls } from "../public-images.ts";
import { Locale, normalPath } from "./addresses.ts";
import { baseOf, type HelpHosts } from "./center.ts";
import {
  allArticles,
  type Frame,
  findPage,
  imagesOf,
  noteMiss,
  readFrame,
  shownCollections,
} from "./content.ts";
import { articleMarkdown } from "./markdown.ts";

// The help center for agents, with no login: it reads the published articles and nothing else. It
// shares no tool with the workspace's own MCP server.

const BODY_MAX_BYTES = 64 * 1024;
const FOUND_MAX = 10;

interface Reading {
  tx: Transaction;
  frame: Frame;
  base: string;
}

interface HelpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: true; destructiveHint: false; idempotentHint: true };
  call(args: unknown, reading: Reading): Promise<Outcome>;
}

function readTool<S extends z.ZodType>(spec: {
  name: string;
  title: string;
  description: string;
  input: S;
  run(input: z.output<S>, reading: Reading): Promise<Outcome>;
}): HelpTool {
  const { $schema: _dialect, ...inputSchema } = withoutFormatPatterns(
    z.toJSONSchema(spec.input, { io: "input" }),
  );
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async call(args, reading) {
      const parsed = spec.input.safeParse(args ?? {}, { error: missingIsRequired });
      if (!parsed.success) return { error: invalidArguments(parsed.error) };
      return spec.run(parsed.data, reading);
    },
  };
}

const locale = Locale.optional().describe(
  "The language, such as `en`. The default is the first one",
);

export function registerHelpMcp({
  db,
  hosts,
  urls,
}: {
  db: Database;
  hosts: HelpHosts;
  urls: ImageUrls;
}) {
  const tools = [
    readTool({
      name: "search_articles",
      title: "Search the help center",
      description: `Finds up to ${FOUND_MAX} help articles that hold at least one of the words, best matches first, with each one's address. Read one with read_article. ${UNTRUSTED_TEXT}`,
      input: z.object({ query: ArticleSearch, locale }),
      async run({ query, locale: asked }, { tx, frame, base }) {
        const { workspaceId, defaultLocale } = frame.center;
        const rows = await listArticles(tx, workspaceId, {
          q: query,
          publishedOnly: true,
          locale: asked ?? defaultLocale,
          max: FOUND_MAX,
        });
        const articles = rows.flatMap(({ title, description, path }) =>
          path === null ? [] : [{ title, description, url: base + path }],
        );
        return { data: { articles } };
      },
    }),
    readTool({
      name: "read_article",
      title: "Read a help article",
      description: `Reads one help article as Markdown, by the address that another tool gave. ${UNTRUSTED_TEXT}`,
      input: z.object({ url: z.string().max(2000) }),
      async run({ url }, { tx, frame, base }) {
        const { workspaceId, defaultLocale } = frame.center;
        const raw = url.startsWith(base) ? url.slice(base.length) : url;
        const path = normalPath(raw.replace(/[?#].*$/, "").replace(/\.md$/, "/"));
        if (path === null) return { error: NOT_FOUND };
        let found = await findPage(tx, workspaceId, path, defaultLocale);
        if (found?.kind === "redirect") {
          found = await findPage(tx, workspaceId, found.to, defaultLocale);
        }
        if (found?.kind !== "article") return { error: NOT_FOUND };
        const images = await imagesOf(tx, workspaceId, found.article.body, (id) =>
          urls.article(frame.publicKey, id),
        );
        return { data: { markdown: articleMarkdown(found.article, base, images) } };
      },
    }),
    readTool({
      name: "list_articles",
      title: "List the help articles",
      description:
        "Lists the languages, and a language's categories with the title and address of each article.",
      input: z.object({ locale }),
      async run({ locale: asked }, { tx, frame, base }) {
        const { workspaceId, defaultLocale } = frame.center;
        const wanted = asked ?? defaultLocale;
        const collections = await shownCollections(tx, workspaceId, wanted);
        const articles = await allArticles(tx, workspaceId, wanted);
        const inside = (collectionId: string | null) =>
          articles
            .filter((one) => one.collectionId === collectionId)
            .map(({ title, path }) => ({ title, url: base + path }));
        return {
          data: {
            locales: frame.locales,
            categories: collections.map((one) => ({ name: one.name, articles: inside(one.id) })),
            articles: inside(null),
          },
        };
      },
    }),
  ];
  const listed = tools.map(({ call: _call, ...one }) => one);

  const limit = bodyLimit({ maxSize: BODY_MAX_BYTES });
  return async (c: Context, workspaceId: string): Promise<Response> => {
    let answer: Response | undefined;
    const refused = await limit(c, async () => {
      answer = await handle(c, workspaceId);
    });
    return refused ?? answer ?? c.text("The request is too large.", 413);
  };

  async function handle(c: Context, workspaceId: string): Promise<Response> {
    if (c.req.method !== "POST") {
      return c.text("Use POST. This is an MCP server, and it has no event stream.", 405, {
        allow: "POST",
      });
    }
    const frame = await readSlowly(db, workspaceId, (tx) => readFrame(tx, workspaceId));
    if (frame === null || (frame.access !== "active" && frame.access !== "read_only")) {
      return c.text("Not found", 404);
    }
    const base = baseOf(hosts, frame.center);
    return answerRpc(c, {
      info: { name: "help-center", title: frame.center.name, version: serverPackage.version },
      instructions: `The public help center of ${frame.center.name}. Search it before you answer a question about this product, and give people the address of the article you used.`,
      cacheScope: "public",
      listTools: () => listed,
      async callTool(id, params) {
        const found = tools.find((one) => one.name === params.name);
        if (found === undefined) {
          return rpcError(id, INVALID_PARAMS, "There is no tool with this name.");
        }
        const outcome = await readSlowly(db, workspaceId, (tx) =>
          found.call(params.arguments, { tx, frame, base }),
        );
        const query = z
          .object({ query: ArticleSearch, locale: Locale.optional() })
          .safeParse(params.arguments);
        const isMiss =
          found.name === "search_articles" &&
          "data" in outcome &&
          Array.isArray(outcome.data.articles) &&
          outcome.data.articles.length === 0;
        if (isMiss && query.success && frame.access === "active") {
          const asked = query.data.locale ?? frame.center.defaultLocale;
          await withWorkspace(db, workspaceId, (tx) =>
            noteMiss(tx, workspaceId, asked, query.data.query),
          );
        }
        return rpcResult(id, toolResult(outcome));
      },
    });
  }
}
