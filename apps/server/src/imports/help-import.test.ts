import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import {
  fakeTool,
  readAllPages,
  type ToolAnswer,
  type ToolRoutes,
} from "../../test/import-tool.ts";
import { app, database, db, owner, routes, runAll, team, tool } from "../../test/imports.ts";
import { article, helpCenter, helpCollection, helpOldPage } from "../db/schema.ts";
import { withWorkspace } from "../db/tenant.ts";
import { checkOldPages } from "../help/old-pages.ts";
import { intercomSource } from "./intercom.ts";
import type { Imported } from "./source.ts";
import { zendeskSource } from "./zendesk.ts";

const text = (words: string): ToolAnswer => ({ bytes: new TextEncoder().encode(words) });
const data = (value: unknown): ToolAnswer => ({
  json: { error: false, reason: "ok", data: value },
});

let png: Uint8Array;
beforeAll(async () => {
  png = await sharp({
    create: { width: 60, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .png()
    .toBuffer();
});

const REFUNDS = `Read [how to pay](https://help.acme.test/en/article/how-to-pay-2abc/) first.

## When it comes

It takes 5 days.

![A receipt](https://storage.crisp.chat/users/a/receipt.png =60x40)

\${youtube}[Watch](dQw4w9WgXcQ)

[The form](https://storage.crisp.chat/users/a/form.pdf)`;

const oldPage = (lang: string, title: string, body: string) =>
  text(
    `<!doctype html><html lang="${lang}"><body><nav><a href="/en/">Home</a></nav><article><h1>${title}</h1><div role="article">${body}</div></article></body></html>`,
  );
const OLD_REFUNDS = `<p>Read <a href="/en/article/how-to-pay-2abc/">how to pay</a> first.</p><h2>When it comes</h2><p>It takes 5 days.</p><img src="https://storage.crisp.chat/users/a/receipt.png"><p><a href="https://storage.crisp.chat/users/a/form.pdf">The form</a></p>`;

/** A Crisp help center in 2 languages, at its own domain or at Crisp's. */
function crispHelp(websiteId: string, url = "https://help.acme.test", restrictMode = "none") {
  const help = `https://api.crisp.chat/v1/website/${websiteId}/helpdesk`;
  routes.clear();
  const file = (tree: string, path: string, entry: Record<string, unknown>, page: string) => {
    const { content, ...about } = entry;
    routes.set(`${help}/tree/metadata/${tree}/${path}`, data(about));
    routes.set(`${help}/tree/content/${tree}/${path}`, data({ content }));
    routes.set(`${help}/tree/page/${tree}/${path}`, data({ url: url + page }));
  };
  const at = Date.UTC(2025, 0, 2);
  for (const [path, answer] of [
    ["", { name: "Acme Help", url: `${url}/` }],
    [
      "/locales/1",
      [
        { locale: "en", statistics: { articles: { entries: 3 } } },
        { locale: "fr", statistics: { articles: { entries: 1 } } },
      ],
    ],
    ["/locales/2", []],
    [
      "/settings",
      { localization: { writing_locale: "en" }, access: { restrict_mode: restrictMode } },
    ],
    ["/tree/list/en/articles/1", [{ type: "directory", slug: "billing", title: "Billing" }]],
    ["/tree/list/en/articles/2", []],
    ["/tree/metadata/en/articles/billing", { title: "Billing", description: "Money" }],
    ["/tree/alternates/en/articles/billing", { fr: "facturation" }],
    [
      "/tree/list/en/articles/1?sub_path=billing",
      [
        { type: "file", slug: "refunds", title: "Get a refund" },
        { type: "file", slug: "pay", title: "How to pay" },
        { type: "file", slug: "plan", title: "Our plan" },
      ],
    ],
    ["/tree/list/en/articles/2?sub_path=billing", []],
    ["/tree/alternates/en/articles/billing/refunds.md", { fr: "facturation/rembourser.md" }],
    ["/tree/alternates/en/articles/billing/pay.md", {}],
    ["/tree/alternates/en/articles/billing/plan.md", {}],
    [
      "/tree/list/fr/articles/1",
      [{ type: "directory", slug: "facturation", title: "Facturation" }],
    ],
    ["/tree/list/fr/articles/2", []],
    ["/tree/metadata/fr/articles/facturation", { title: "Facturation" }],
    ["/tree/alternates/fr/articles/facturation", { en: "billing" }],
    [
      "/tree/list/fr/articles/1?sub_path=facturation",
      [{ type: "file", slug: "rembourser", title: "Se faire rembourser" }],
    ],
    ["/tree/list/fr/articles/2?sub_path=facturation", []],
    ["/tree/alternates/fr/articles/facturation/rembourser.md", { en: "billing/refunds.md" }],
    [
      "/redirections/1",
      [{ path: "/en/article/old-words/", target: "/en/article/get-a-refund-1abc/" }],
    ],
    ["/redirections/2", []],
  ] as const) {
    routes.set(help + path, data(answer));
  }
  file(
    "en/articles",
    "billing/refunds.md",
    {
      title: "Get a refund",
      description: "How refunds work",
      state: { published: true },
      updated_at: at,
      content: REFUNDS,
    },
    "/en/article/get-a-refund-1abc/",
  );
  file(
    "en/articles",
    "billing/pay.md",
    { title: "How to pay", state: { published: true }, updated_at: at, content: "By card." },
    "/en/article/how-to-pay-2abc/",
  );
  file(
    "en/articles",
    "billing/plan.md",
    { title: "Our plan", state: { published: false }, updated_at: at, content: "A secret." },
    "/en/article/our-plan-3abc/",
  );
  file(
    "fr/articles",
    "facturation/rembourser.md",
    {
      title: "Se faire rembourser",
      state: { published: true },
      updated_at: at,
      content: "En 5 jours.",
    },
    "/fr/article/se-faire-rembourser-4abc/",
  );
  const locs = ["/en/category/billing-9abc/", "/fr/category/facturation-8abc/"];
  routes.set(
    `${url}/sitemap-categories-1.xml`,
    text(`<urlset>${locs.map((loc) => `<url><loc>${url}${loc}</loc></url>`).join("")}</urlset>`),
  );
  routes.set("https://storage.crisp.chat/users/a/receipt.png", { bytes: png });
}

/** The old help center's own public pages. */
function crispPages(origin: string) {
  const pages: Record<string, ToolAnswer> = {
    "/en/": text("<html lang='en'></html>"),
    "/fr/": text("<html lang='fr'></html>"),
    "/en/category/billing-9abc/": text("<html lang='en'></html>"),
    "/fr/category/facturation-8abc/": text("<html lang='fr'></html>"),
    "/en/article/get-a-refund-1abc/": oldPage("en", "Get a refund", OLD_REFUNDS),
    "/en/article/how-to-pay-2abc/": oldPage("en", "How to pay", "<p>By card.</p>"),
    "/fr/article/se-faire-rembourser-4abc/": oldPage(
      "fr",
      "Se faire rembourser",
      "<p>En 5 jours.</p>",
    ),
  };
  for (const [path, answer] of Object.entries(pages)) routes.set(origin + path, answer);
}

const body = (websiteId: string) => ({
  source: "crisp",
  credential: { websiteId, identifier: "ident", key: "crisp-key" },
  bring: ["helpCenter"],
  appUserIdsConfirmed: false,
});
const articlesOf = (workspaceId: string) =>
  owner.select().from(article).where(eq(article.workspaceId, workspaceId)).orderBy(article.title);
const checkAll = async () => {
  const finder = database.connect("worker").db;
  for (let step = 0; step < 20; step += 1) {
    if (!(await checkOldPages(finder, db, tool.transport))) return;
  }
  throw new Error("The check did not end");
};

describe("a help center from Crisp", () => {
  it("keeps every address, category, language, image and draft", async () => {
    const id = randomUUID();
    crispHelp(id);
    const { space, start, job, call } = await team();
    const checked = await call("POST", "/imports/check", body(id));
    expect(await checked.json()).toMatchObject({
      counts: { helpCenter: 4 },
      helpCenter: { url: "https://help.acme.test", isToolAddress: false, isRestricted: false },
    });
    const { id: jobId } = await start(body(id));
    await runAll();
    expect(await job(jobId)).toMatchObject({
      status: "done",
      error: null,
      counts: { helpCenter: 4 },
      skipped: [{ name: "https://storage.crisp.chat/users/a/form.pdf", reason: "file_stays" }],
    });

    const [center] = await owner
      .select()
      .from(helpCenter)
      .where(eq(helpCenter.workspaceId, space.id));
    expect(center).toMatchObject({
      name: "Acme Help",
      defaultLocale: "en",
      hostname: "help.acme.test",
      hostnameVerifiedAt: null,
      formerOrigin: null,
      // The team looks at it first.
      isPublic: false,
    });
    const rows = await articlesOf(space.id);
    expect(rows.map(({ title, locale, path }) => [title, locale, path])).toEqual([
      ["Get a refund", "en", "/en/article/get-a-refund-1abc/"],
      ["How to pay", "en", "/en/article/how-to-pay-2abc/"],
      ["Our plan", "en", null],
      ["Se faire rembourser", "fr", "/fr/article/se-faire-rembourser-4abc/"],
    ]);
    const [refund, pay, plan, rembourser] = rows;
    expect(plan?.publishedAt).toBeNull();
    expect(refund).toMatchObject({ description: "How refunds work", position: 1 });
    expect(pay?.position).toBe(2);
    expect(refund?.updatedAt.toISOString()).toBe("2025-01-02T00:00:00.000Z");
    expect(refund?.groupId).toBe(rembourser?.groupId);
    expect(refund?.body).toContain("[how to pay](/en/article/how-to-pay-2abc/)");
    expect(refund?.body).toMatch(/!\[A receipt\]\(image:[0-9a-f-]{36} "=60x40"\)/);
    expect(refund?.body).toContain("[Watch](https://www.youtube.com/watch?v=dQw4w9WgXcQ)");
    const categories = await owner
      .select()
      .from(helpCollection)
      .where(eq(helpCollection.workspaceId, space.id));
    expect(categories.map(({ name, path }) => [name, path]).sort()).toEqual([
      ["Billing", "/en/category/billing-9abc/"],
      ["Facturation", "/fr/category/facturation-8abc/"],
    ]);
    expect(new Set(categories.map((one) => one.groupId)).size).toBe(1);
    expect(refund?.collectionId).toBe(categories.find((one) => one.name === "Billing")?.id);

    // The public pages answer at the same paths once the team turns the help center on.
    const saved = await call("PATCH", "/help-center", { isPublic: true });
    const slug = ((await saved.json()) as { center: { slug: string } }).center.slug;
    const page = await app.request(`/help/${slug}/en/article/get-a-refund-1abc/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("It takes 5 days.");
    const old = await app.request(`/help/${slug}/en/article/old-words/`);
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe(`/help/${slug}/en/article/get-a-refund-1abc/`);
  });

  it("takes new words on the next import, and keeps what the team changed here", async () => {
    const id = randomUUID();
    crispHelp(id);
    const { space, start, job } = await team();
    await start(body(id));
    await runAll();
    const before = await articlesOf(space.id);
    await owner
      .update(article)
      .set({ body: "By card or by bank." })
      .where(and(eq(article.workspaceId, space.id), eq(article.title, "How to pay")));
    await owner
      .update(article)
      .set({ publishedAt: null })
      .where(and(eq(article.workspaceId, space.id), eq(article.title, "Se faire rembourser")));
    const change = (path: string, content: string) =>
      routes.set(
        `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/content/${path}`,
        data({ content }),
      );
    change("en/articles/billing/refunds.md", "It takes 2 days.");
    change("en/articles/billing/pay.md", "By cheque.");
    const { id: again } = await start(body(id));
    await runAll();
    const after = await articlesOf(space.id);
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
    expect(after.map((row) => row.body)).toEqual([
      "It takes 2 days.",
      "By card or by bank.",
      "A secret.",
      "En 5 jours.",
    ]);
    expect(after[3]?.publishedAt).toBeNull();
    const ended = await job(again);
    expect(ended.counts.helpCenter).toBeUndefined();
    expect(ended.skipped).toEqual([{ name: "How to pay", reason: "edited_here" }]);
  });

  it("says when readers need a password, and when the address is Crisp's", async () => {
    const id = randomUUID();
    crispHelp(id, "https://acme.crisp.help", "password");
    const { call } = await team();
    const checked = await call("POST", "/imports/check", body(id));
    expect(((await checked.json()) as { helpCenter: unknown }).helpCenter).toEqual({
      url: "https://acme.crisp.help",
      isToolAddress: true,
      isRestricted: true,
    });
  });
});

describe("the check of the old addresses", () => {
  const report = async (call: Awaited<ReturnType<typeof team>>["call"]) =>
    (await (await call("GET", "/help-center/old-pages")).json()) as {
      total: number;
      checked: number;
      withProblems: number;
      pages: { path: string; problems: string[] }[];
    };

  it("finds nothing wrong when every page came over", async () => {
    const id = randomUUID();
    crispHelp(id);
    crispPages("https://help.acme.test");
    const { start, call } = await team();
    await start(body(id));
    await checkAll();
    // Not while the import still runs.
    expect(await report(call)).toMatchObject({ total: 0, checked: 0 });
    await runAll();
    await checkAll();
    expect(await report(call)).toEqual({ total: 7, checked: 7, withProblems: 0, pages: [] });
  });

  it("names what differs on each page", async () => {
    const id = randomUUID();
    crispHelp(id);
    crispPages("https://help.acme.test");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    const at = (path: string) => `https://help.acme.test${path}`;
    routes.set(
      at("/en/article/get-a-refund-1abc/"),
      oldPage(
        "de",
        "Refunds",
        `${OLD_REFUNDS}<h3>Another part</h3><p>With words that never came over to this page at all.</p><img src="https://a.test/b.png"><a href="/en/article/gone-7abc/">Gone</a>`,
      ),
    );
    routes.delete(at("/fr/article/se-faire-rembourser-4abc/"));
    await owner
      .update(article)
      .set({ publishedAt: null })
      .where(and(eq(article.workspaceId, space.id), eq(article.title, "How to pay")));
    await checkAll();
    const { withProblems, pages } = await report(call);
    expect(withProblems).toBe(3);
    expect(pages.map(({ path, problems }) => [path, problems])).toEqual([
      [
        "/en/article/get-a-refund-1abc/",
        ["title", "language", "headings", "text", "images", "links"],
      ],
      ["/en/article/how-to-pay-2abc/", ["missing"]],
      ["/fr/article/se-faire-rembourser-4abc/", ["unreachable"]],
    ]);
  });

  it("tests that Crisp's address forwards each page to the team's domain", async () => {
    const id = randomUUID();
    crispHelp(id, "https://acme.crisp.help");
    crispPages("https://acme.crisp.help");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    await checkAll();
    expect((await report(call)).withProblems).toBe(0);

    // The team connects its domain in Crisp, which forwards every page but one.
    await call("PATCH", "/help-center", { hostname: "help.acme.test" });
    crispPages("https://help.acme.test");
    const paths = (
      await owner.select().from(helpOldPage).where(eq(helpOldPage.workspaceId, space.id))
    ).map((row) => row.path);
    for (const path of paths) {
      const to = path === "/en/article/how-to-pay-2abc/" ? "/en/" : path;
      routes.set(`https://acme.crisp.help${path}`, {
        status: 301,
        location: `https://help.acme.test${to}`,
      });
    }
    expect((await call("POST", "/help-center/old-pages/check")).status).toBe(200);
    await checkAll();
    const { pages } = await report(call);
    expect(pages.map((page) => page.path)).toEqual(["/en/article/how-to-pay-2abc/"]);
    expect(pages[0]?.problems).toContain("not_forwarded");
  });

  it("waits when the old help center asks for it", async () => {
    const id = randomUUID();
    crispHelp(id);
    crispPages("https://help.acme.test");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    const slow = "https://help.acme.test/en/";
    const answer = routes.get(slow);
    routes.set(slow, { status: 429, retryAfter: "60" });
    await checkAll();
    expect((await report(call)).checked).toBeLessThan(7);
    routes.set(slow, answer ?? {});
    await owner
      .update(helpOldPage)
      .set({ checkedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(helpOldPage.workspaceId, space.id));
    await checkAll();
    expect(await report(call)).toMatchObject({ checked: 7, withProblems: 0 });
  });

  it("keeps the old addresses of each workspace to itself", async () => {
    const id = randomUUID();
    crispHelp(id);
    const { start } = await team();
    await start(body(id));
    await runAll();
    const other = await team();
    const seen = await withWorkspace(db, other.space.id, (tx) => tx.select().from(helpOldPage));
    expect(seen).toEqual([]);
    expect((await report(other.call)).total).toBe(0);
  });
});

const helpItems = (items: Imported[]) =>
  items.map((item) => {
    if (item.kind === "helpArticle") {
      return [
        item.kind,
        item.locale,
        item.title,
        item.path,
        item.categorySourceId,
        item.isPublished,
      ];
    }
    if (item.kind === "helpCategory") {
      return [item.kind, item.locale, item.name, item.path, item.parentSourceId];
    }
    return item.kind === "helpPage" ? [item.kind, item.path] : item;
  });

describe("a help center from Zendesk", () => {
  const base = "https://acme.zendesk.com";
  const credential = { subdomain: "acme", email: "ada@acme.test", token: "zen-token" };

  it("reads each language's categories, sections and articles", async () => {
    const answers: ToolRoutes = new Map();
    const help = `${base}/api/v2/help_center`;
    const page = (locale: string, part: string, json: unknown, size = 100, after = "") =>
      answers.set(`${help}/${locale}/${part}?page[size]=${size}${after}`, { json });
    answers.set(`${base}/api/v2/brands?page[size]=100`, {
      json: {
        brands: [
          {
            name: "Acme",
            subdomain: "acme",
            host_mapping: "help.acme.test",
            has_help_center: true,
          },
        ],
      },
    });
    answers.set(`${help}/locales`, { json: { locales: ["fr", "en-us"], default_locale: "en-us" } });
    const at = (path: string) => `https://help.acme.test/hc/en-us/${path}`;
    page("en-us", "categories", {
      categories: [{ id: 1, name: "Billing", html_url: at("categories/1-Billing") }],
      meta: { has_more: false },
    });
    page("en-us", "sections", {
      sections: [{ id: 2, name: "Refunds", category_id: 1, html_url: at("sections/2-Refunds") }],
    });
    const words = { section_id: 2, edited_at: "2025-01-02T00:00:00Z" };
    page(
      "en-us",
      "articles",
      {
        articles: [
          {
            ...words,
            id: 3,
            title: "Get a refund",
            html_url: at("articles/3-Get-a-refund"),
            body: `<h2 id="h_01">When</h2><p>In <b>5</b> days.</p><img src="/hc/article_attachments/9/a.png">`,
          },
        ],
        meta: { has_more: true, after_cursor: "next" },
      },
      10,
    );
    page(
      "en-us",
      "articles",
      {
        articles: [
          { ...words, id: 4, title: "For staff", user_segment_id: 7, body: "<p>Hidden</p>" },
          { ...words, id: 5, title: "A draft", draft: true, body: "<p>Soon</p>" },
        ],
        meta: { has_more: false },
      },
      10,
      "&page[after]=next",
    );
    page("fr", "categories", { categories: [] });
    page("fr", "sections", { sections: [] });
    page("fr", "articles", { articles: [] }, 10);
    const { items } = await readAllPages(
      zendeskSource,
      credential,
      ["helpCenter"],
      fakeTool(answers),
    );
    expect(items[0]).toMatchObject({
      kind: "helpCenter",
      name: "Acme",
      defaultLocale: "en-us",
      url: "https://help.acme.test",
      isToolAddress: false,
    });
    expect(helpItems(items.slice(1))).toEqual([
      ["helpPage", "/hc/fr"],
      ["helpPage", "/hc/en-us"],
      ["helpCategory", "en-us", "Billing", "/hc/en-us/categories/1-Billing", null],
      ["helpCategory", "en-us", "Refunds", "/hc/en-us/sections/2-Refunds", "en-us/category/1"],
      [
        "helpArticle",
        "en-us",
        "Get a refund",
        "/hc/en-us/articles/3-Get-a-refund",
        "en-us/section/2",
        true,
      ],
      ["helpArticle", "en-us", "For staff", null, "en-us/section/2", false],
      ["helpArticle", "en-us", "A draft", null, "en-us/section/2", false],
    ]);
    expect(items.find((item) => item.kind === "helpArticle")).toMatchObject({
      groupSourceId: "article/3",
      body: "## When {#h_01}\n\nIn **5** days.\n\n![](https://help.acme.test/hc/article_attachments/9/a.png)",
    });
  });
});

describe("a help center from Intercom", () => {
  it("reads collections and articles in every language, and only those of this help center", async () => {
    const answers: ToolRoutes = new Map();
    const api = "https://api.intercom.io";
    const at = "https://intercom.help/acme";
    answers.set(`${api}/help_center/help_centers`, {
      json: {
        data: [
          { id: "8", display_name: "Other", url: "https://intercom.help/other" },
          { id: "9", display_name: "Acme", url: `${at}/en/`, default: true, locales: ["en", "fr"] },
        ],
      },
    });
    answers.set(`${api}/help_center/collections?page=1&per_page=100`, {
      json: {
        data: [
          { id: "1", name: "Billing", url: `${at}/en/collections/1-billing`, help_center_id: 9 },
          { id: "2", name: "Refunds", parent_id: "1", url: `${at}/en/collections/2-refunds` },
          { id: "3", name: "Deep", parent_id: "2", url: `${at}/en/collections/3-deep` },
          { id: "4", name: "Elsewhere", help_center_id: 8 },
        ],
        pages: { total_pages: 1 },
      },
    });
    const refund = {
      id: "5",
      title: "Get a refund",
      body: "<p>In 5 days.</p>",
      state: "published",
      url: `${at}/en/articles/5-get-a-refund`,
      parent_ids: [1, 2],
      default_locale: "en",
      updated_at: 1_735_776_000,
    };
    answers.set(`${api}/articles?page=1&per_page=10`, {
      json: {
        data: [
          {
            ...refund,
            translated_content: {
              type: "article_translated_content",
              fr: {
                type: "article_content",
                title: "Se faire rembourser",
                body: "<p>En 5 jours.</p>",
                state: "draft",
                url: `${at}/fr/articles/5-se-faire-rembourser`,
              },
            },
          },
        ],
        pages: { total_pages: 2 },
      },
    });
    answers.set(`${api}/articles?page=2&per_page=10`, {
      json: {
        data: [{ ...refund, id: "6", url: "https://intercom.help/other/en/articles/6-x" }],
        pages: { total_pages: 2 },
      },
    });
    const { items } = await readAllPages(
      intercomSource,
      { workspaceId: "ws", token: "token" },
      ["helpCenter"],
      fakeTool(answers),
    );
    expect(items[0]).toMatchObject({ url: at, isToolAddress: true, name: "Acme" });
    expect(helpItems(items.slice(1))).toEqual([
      ["helpPage", "/en/"],
      ["helpPage", "/fr/"],
      ["helpCategory", "en", "Billing", "/en/collections/1-billing", null],
      ["helpCategory", "en", "Refunds", "/en/collections/2-refunds", "en/collection/1"],
      ["helpCategory", "en", "Deep", "/en/collections/3-deep", "en/collection/1"],
      ["helpArticle", "en", "Get a refund", "/en/articles/5-get-a-refund", "en/collection/2", true],
      [
        "helpArticle",
        "fr",
        "Se faire rembourser",
        "/fr/articles/5-se-faire-rembourser",
        "fr/collection/2",
        false,
      ],
    ]);
  });
});
