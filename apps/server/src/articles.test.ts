import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ARTICLES_MAX } from "../../../packages/widget/src/shared.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator, callTool, withKey } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { article, event } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { lockHelpCenter } from "./help/center.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });

let database: TestDatabase;
let owner: Database;
let auth: Auth;
let app: App;

interface Article {
  id: string;
  title: string;
  body: string;
  publishedAt: string | null;
  updatedAt: string;
}

beforeAll(async () => {
  database = await createTestDatabase();
  const db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  app = createApp({ db, logger, auth, checks: { postgres: ok, valkey: ok } });
}, 30_000);

afterAll(() => database.drop());

async function team() {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const base = `/v1/operator/workspaces/${space.id}`;
  const boss = await signedInOperator({ app, auth, owner, workspaceId: space.id });
  const add = async (title: string, body: string, isPublished = true) => {
    const response = await asOperator(app, boss.cookie, "POST", `${base}/articles`, {
      title,
      body,
      isPublished,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as Article;
  };
  /** What the widget gets, by the path after its key. */
  const widget = (path: string) =>
    app.request(`/v1/widget/${space.publicKey}/${path}`, { headers: { origin: SITE } });
  const titles = async (response: Response | Promise<Response>) => {
    const answer = await response;
    expect(answer.status).toBe(200);
    return ((await answer.json()) as { articles: Article[] }).articles.map((one) => one.title);
  };
  return { space, base, boss, add, widget, titles };
}

describe("writing", () => {
  test("an owner adds a draft, publishes it, changes it and deletes it", async () => {
    const { base, boss, add, widget } = await team();
    const draft = await add("Refunds", "Within **30 days**.", false);
    expect(draft.publishedAt).toBeNull();
    expect((await widget(`articles/${draft.id}`)).status).toBe(404);
    const path = `${base}/articles/${draft.id}`;
    const published = await asOperator(app, boss.cookie, "PATCH", path, { isPublished: true });
    const { publishedAt } = (await published.json()) as Article;
    expect(publishedAt).not.toBeNull();
    // A later save of a published article keeps the date it was published.
    const saved = await asOperator(app, boss.cookie, "PATCH", path, {
      title: "Get a refund",
      isPublished: true,
    });
    expect(await saved.json()).toMatchObject({ title: "Get a refund", publishedAt });
    expect(await (await widget(`articles/${draft.id}`)).json()).toEqual({
      id: draft.id,
      title: "Get a refund",
      body: "Within **30 days**.",
      content: [["p", null, "Within ", ["strong", null, "30 days"], "."]],
    });
    expect((await asOperator(app, boss.cookie, "DELETE", path)).status).toBe(200);
    expect((await asOperator(app, boss.cookie, "DELETE", path)).status).toBe(404);
    expect((await widget(`articles/${draft.id}`)).status).toBe(404);
  });

  test("an empty or misspelled patch leaves the article and workspace unchanged", async () => {
    const { space, base, boss, add } = await team();
    const draft = await add("Soon", "Not yet.", false);
    const changes = () =>
      owner.$count(
        event,
        and(eq(event.workspaceId, space.id), eq(event.kind, "workspace.changed")),
      );
    const before = await changes();
    for (const body of [{}, { titel: "Typo" }]) {
      const answer = await asOperator(
        app,
        boss.cookie,
        "PATCH",
        `${base}/articles/${draft.id}`,
        body,
      );
      expect(answer.status).toBe(400);
      expect(await answer.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
    const [row] = await owner.select().from(article).where(eq(article.workspaceId, space.id));
    expect(row?.updatedAt.toISOString()).toBe(draft.updatedAt);
    expect(await changes()).toBe(before);
  });

  test("a member reads the drafts and changes nothing", async () => {
    const { space, base, add, titles } = await team();
    const member = await signedInOperator({
      app,
      auth,
      owner,
      workspaceId: space.id,
      role: "member",
    });
    const draft = await add("Soon", "Not yet.", false);
    expect(await titles(asOperator(app, member.cookie, "GET", `${base}/articles`))).toEqual([
      "Soon",
    ]);
    const body = { title: "Mine", body: "Changed", isPublished: true };
    const path = `${base}/articles/${draft.id}`;
    expect((await asOperator(app, member.cookie, "POST", `${base}/articles`, body)).status).toBe(
      403,
    );
    expect((await asOperator(app, member.cookie, "PATCH", path, body)).status).toBe(403);
    expect((await asOperator(app, member.cookie, "DELETE", path)).status).toBe(403);
    const rows = await owner.select().from(article).where(eq(article.workspaceId, space.id));
    expect(rows).toMatchObject([{ title: "Soon", publishedAt: null }]);
  });

  test("a workspace stops at its limit", async () => {
    const { space, base, boss } = await team();
    await owner.insert(article).values(
      Array.from({ length: ARTICLES_MAX }, (_, index) => ({
        workspaceId: space.id,
        title: `Article ${index}`,
        body: "Text",
      })),
    );
    const over = await asOperator(app, boss.cookie, "POST", `${base}/articles`, {
      title: "One more",
      body: "Text",
      isPublished: false,
    });
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ error: { code: "article_limit" } });
  });
});

describe("reading", () => {
  test("a search finds words by their start, a title before a body, and never a draft", async () => {
    const { add, widget, titles } = await team();
    await add("Change your plan", "A refund comes with a smaller plan.");
    await add("Refunds", "Open Billing.");
    await add("Refund rules, unfinished", "Secret.", false);
    await add("Livraison à l'étranger", "Nous livrons en Suisse.");
    expect(await titles(widget("articles?q=how%20do%20I%20get%20a%20refund%3F"))).toEqual([
      "Refunds",
      "Change your plan",
    ]);
    expect(await titles(widget("articles?q=%C3%A9tranger"))).toEqual(["Livraison à l'étranger"]);
    // A plural finds the singular.
    expect(await titles(widget("articles?q=plans"))).toEqual(["Change your plan"]);
    expect(await titles(widget("articles?q=password"))).toEqual([]);
    // Characters that mean something to a search query are only text here.
    expect(await titles(widget("articles?q=%26%20%7C%20%21%20%28"))).toEqual([]);
    expect(await titles(widget("articles"))).toEqual([
      "Change your plan",
      "Livraison à l'étranger",
      "Refunds",
    ]);
  });

  test("the widget learns that there are articles from the first published one", async () => {
    const { add, widget } = await team();
    const hasArticles = async () =>
      ((await (await widget("appearance")).json()) as { hasArticles: boolean }).hasArticles;
    expect(await hasArticles()).toBe(false);
    await add("Draft", "Text", false);
    expect(await hasArticles()).toBe(false);
    await add("Live", "Text");
    expect(await hasArticles()).toBe(true);
  });

  test("a bot searches and reads the published ones only", async () => {
    const { base, boss, add, titles } = await team();
    const made = await asOperator(app, boss.cookie, "POST", `${base}/api-keys`, { name: "Bot" });
    expect(made.status).toBe(201);
    const { token } = (await made.json()) as { token: string };
    const live = await add("Refunds", "Open Billing.");
    const draft = await add("Refund drafts", "Secret.", false);
    expect(await titles(withKey(app, token, "GET", `${base}/articles?q=refund`))).toEqual([
      "Refunds",
    ]);
    expect((await withKey(app, token, "GET", `${base}/articles/${draft.id}`)).status).toBe(404);
    const found = await callTool(app, token, "search_help_articles", { query: "refund" });
    expect(found.structuredContent).toEqual({ articles: [{ id: live.id, title: "Refunds" }] });
    const read = await callTool(app, token, "get_help_article", { articleId: live.id });
    expect(read.structuredContent).toMatchObject({ title: "Refunds", body: "Open Billing." });
    for (const articleId of [draft.id, randomUUID()]) {
      const refused = await callTool(app, token, "get_help_article", { articleId });
      expect(refused.isError).toBe(true);
    }
  });

  test("a bot writes a draft and a translation, and only a person publishes them", async () => {
    const { space, base, boss, add, widget, titles } = await team();
    const made = await asOperator(app, boss.cookie, "POST", `${base}/api-keys`, { name: "Bot" });
    const { token } = (await made.json()) as { token: string };
    const live = await add("Refunds", "Open Billing.");
    const draft = (input: Record<string, unknown>) =>
      callTool(app, token, "draft_help_article", input);
    const written = await draft({
      title: "Remboursements",
      body: "Ouvrez Facturation.",
      locale: "fr",
      translationOf: live.id,
    });
    const { id } = written.structuredContent as { id: string };
    expect(await titles(widget("articles?locale=fr"))).toEqual(["Refunds"]);
    await draft({ articleId: id, title: "Se faire rembourser", body: "Ouvrez Facturation." });
    const read = async () =>
      (await asOperator(app, boss.cookie, "GET", `${base}/articles/${id}`)).json();
    expect(await read()).toMatchObject({ title: "Se faire rembourser", publishedAt: null });

    await asOperator(app, boss.cookie, "PATCH", `${base}/articles/${id}`, { isPublished: true });
    for (const articleId of [id, live.id, randomUUID()]) {
      const refused = await draft({ articleId, title: "Changed", body: "Changed" });
      expect(refused.isError).toBe(true);
    }
    expect(await read()).toMatchObject({ title: "Se faire rembourser" });

    // A person publishes a draft while a bot rewrites it.
    const second = await draft({ title: "Hours", body: "All day." });
    const { id: hours } = second.structuredContent as { id: string };
    let rewriting: ReturnType<typeof draft> | undefined;
    await withWorkspace(database.connect("app").db, space.id, async (tx) => {
      await lockHelpCenter(tx, space.id);
      rewriting = draft({ articleId: hours, title: "Hours", body: "Never." });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.update(article).set({ publishedAt: new Date() }).where(eq(article.id, hours));
    });
    expect((await rewriting)?.isError).toBe(true);
    expect(
      (await draft({ title: "x", body: "y", locale: "fr", translationOf: live.id })).isError,
    ).toBe(true);
  });
});
