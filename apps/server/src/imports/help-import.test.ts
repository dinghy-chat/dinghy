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
import { SITE } from "../../test/visitors.ts";
import { article, helpCenter, helpCollection, helpOldPage, helpRedirect } from "../db/schema.ts";
import { withWorkspace } from "../db/tenant.ts";
import { checkOldPages } from "../help/old-pages.ts";
import { imageSource } from "./help-writer.ts";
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
  routes.set(`${origin}/en/article/old-words/`, {
    status: 301,
    location: "/en/article/get-a-refund-1abc/",
  });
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
  it("stores an image once when 2 articles show it with signatures of their own", async () => {
    const id = randomUUID();
    crispHelp(id);
    const folder = `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/content/en/articles/billing`;
    // As many as the import has attempts, because each attempt stores one.
    for (const file of ["pay", "plan"]) {
      const urls = [1, 2, 3].map((image) => `https://files.test/${image}.png?signature=${file}`);
      for (const url of urls) routes.set(url, { bytes: png });
      routes.set(
        `${folder}/${file}.md`,
        data({ content: urls.map((url) => `![Card](${url})`).join("\n") }),
      );
    }
    const { space, start, job } = await team();
    const { id: jobId } = await start(body(id));
    await runAll();
    expect(await job(jobId)).toMatchObject({ status: "done", error: null });
    const [, pay, plan] = await articlesOf(space.id);
    expect(pay?.body.match(/\(image:[0-9a-f-]{36}/g)).toHaveLength(3);
    expect(plan?.body).toBe(pay?.body);
  });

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

    // A draft there does not take a live page away here, and neither does an empty one.
    routes.set(
      `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/metadata/en/articles/billing/pay.md`,
      data({ title: "How to pay", state: { published: false } }),
    );
    change("en/articles/billing/pay.md", "");
    routes.set(
      `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/metadata/en/articles/billing/refunds.md`,
      data({ title: "Get a refund", state: { published: false } }),
    );
    change("en/articles/billing/refunds.md", "Not ready.");
    const { id: third } = await start(body(id));
    await runAll();
    expect((await job(third)).skipped).toEqual([
      { name: "Get a refund", reason: "stays_public" },
      { name: "How to pay", reason: "stays_public" },
    ]);
    const [live] = await articlesOf(space.id);
    expect(live?.body).toBe("It takes 2 days.");
    expect(live?.publishedAt).not.toBeNull();
  });

  it("leaves out what the team deleted here, also after it moved to another folder in Crisp", async () => {
    const id = randomUUID();
    crispHelp(id);
    const { space, start, job, call } = await team();
    await start(body(id));
    await runAll();
    const [refund, pay] = await articlesOf(space.id);
    expect((await call("DELETE", `/articles/${pay?.id}`)).status).toBe(200);
    const french = await owner
      .select()
      .from(helpCollection)
      .where(and(eq(helpCollection.workspaceId, space.id), eq(helpCollection.locale, "fr")));
    const category = `/help-center/categories/${french[0]?.id}`;
    expect((await call("DELETE", category)).status).toBe(200);

    // Crisp names a page by its folder, so each page of a moved folder has a new name.
    const moved = [...routes].map(([url, answer]) => {
      const text = JSON.stringify(answer).replaceAll("billing", "money");
      const isApi = url.startsWith("https://api.crisp.chat/");
      return [
        isApi ? url.replaceAll("billing", "money") : url,
        isApi ? JSON.parse(text) : answer,
      ] as const;
    });
    routes.clear();
    for (const [url, answer] of moved) routes.set(url, answer);
    const { id: again } = await start(body(id));
    await runAll();
    const after = await articlesOf(space.id);
    // A draft has no address, so nothing says that it is the same one.
    expect(after.map((row) => row.title)).toEqual([
      "Get a refund",
      "Our plan",
      "Our plan",
      "Se faire rembourser",
    ]);
    // The same row, so its address and its links stay.
    expect(after[0]).toMatchObject({ id: refund?.id, path: refund?.path });
    expect(after[0]?.sourceId).toContain("en/articles/money/refunds.md");
    expect((await job(again)).skipped).toEqual(
      expect.arrayContaining([
        { name: "How to pay", reason: "deleted_here" },
        { name: "Facturation", reason: "deleted_here" },
      ]),
    );
  });

  it("keeps drafts with the same words apart", async () => {
    const id = randomUUID();
    crispHelp(id);
    const help = `https://api.crisp.chat/v1/website/${id}/helpdesk/tree`;
    const draft = { title: "To do", state: { published: false } };
    for (const path of ["en/articles/billing/plan.md", "fr/articles/facturation/rembourser.md"]) {
      routes.set(`${help}/metadata/${path}`, data(draft));
      routes.set(`${help}/content/${path}`, data({ content: "Write this." }));
    }
    routes.set(`${help}/alternates/en/articles/billing/refunds.md`, data({}));
    routes.set(`${help}/alternates/fr/articles/facturation/rembourser.md`, data({}));
    const { space, start } = await team();
    for (let run = 0; run < 2; run += 1) {
      await start(body(id));
      await runAll();
      const drafts = (await articlesOf(space.id)).filter((row) => row.title === "To do");
      expect(drafts.map((row) => row.locale).sort()).toEqual(["en", "fr"]);
    }
  });

  it("keeps the copy here when an article is now empty or too long, and brings the rest", async () => {
    const id = randomUUID();
    crispHelp(id);
    const { space, start, job } = await team();
    await start(body(id));
    await runAll();
    const content = (path: string, words: string) =>
      routes.set(
        `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/content/en/articles/${path}`,
        data({ content: words }),
      );
    content("billing/refunds.md", "x".repeat(200_001));
    content("billing/pay.md", "  ");
    content("billing/plan.md", "");
    const { id: again } = await start(body(id));
    await runAll();
    expect(await job(again)).toMatchObject({
      status: "done",
      skipped: [
        { name: "Get a refund", reason: "too_long" },
        { name: "How to pay", reason: "empty" },
      ],
    });
    const rows = await articlesOf(space.id);
    expect(rows.map((row) => row.title)).toEqual([
      "Get a refund",
      "How to pay",
      "Our plan",
      "Se faire rembourser",
    ]);
    expect(rows[1]?.body).toBe("By card.");
  });

  it("joins a translation that Crisp got after the first import", async () => {
    const id = randomUUID();
    crispHelp(id);
    const help = `https://api.crisp.chat/v1/website/${id}/helpdesk/tree`;
    const alternates = `${help}/alternates/en/articles/billing/pay.md`;
    const { space, start } = await team();
    await start(body(id));
    await runAll();
    const [, before] = await articlesOf(space.id);
    // "de" comes before "en", so the first of the two names is a new one.
    routes.set(alternates, data({ de: "zahlen.md" }));
    routes.set(
      `https://api.crisp.chat/v1/website/${id}/helpdesk/locales/1`,
      data([
        { locale: "en", statistics: { articles: { entries: 3 } } },
        { locale: "de", statistics: { articles: { entries: 1 } } },
      ]),
    );
    const file = "de/articles/zahlen.md";
    for (const [path, answer] of [
      ["list/de/articles/1", [{ type: "file", slug: "zahlen", title: "Bezahlen" }]],
      ["list/de/articles/2", []],
      ["alternates/de/articles/zahlen.md", { en: "billing/pay.md" }],
      [`metadata/${file}`, { title: "Bezahlen", state: { published: true } }],
      [`content/${file}`, { content: "Mit Karte." }],
      [`page/${file}`, { url: "https://help.acme.test/de/article/bezahlen-5abc/" }],
    ] as const) {
      routes.set(`${help}/${path}`, data(answer));
    }
    await start(body(id));
    await runAll();
    const rows = await articlesOf(space.id);
    const german = rows.find((row) => row.locale === "de");
    expect(german).toMatchObject({ title: "Bezahlen", groupId: before?.groupId });
    expect(rows.find((row) => row.title === "How to pay")?.groupId).toBe(before?.groupId);
  });

  it("forwards an old address that Crisp only gives later", async () => {
    const id = randomUUID();
    crispHelp(id);
    const page = `https://api.crisp.chat/v1/website/${id}/helpdesk/tree/page/en/articles/billing/pay.md`;
    const address = routes.get(page);
    routes.delete(page);
    const { space, start, job, call } = await team();
    const { id: first } = await start(body(id));
    await runAll();
    expect((await job(first)).skipped).toContainEqual({
      name: "How to pay",
      reason: "address_unknown",
    });
    await call("PATCH", "/help-center", { isPublic: true });
    const [, pay] = await articlesOf(space.id);
    expect(pay?.path).toMatch(/^\/en\/article\/how-to-pay-[a-z0-9]+\/$/);
    const seen = (await (await call("GET", "/help-center/old-pages")).json()) as object;
    expect(seen).toMatchObject({ withoutAddress: 1 });

    routes.set(page, address ?? {});
    await start(body(id));
    await runAll();
    const redirects = await owner
      .select({ path: helpRedirect.path, target: helpRedirect.target })
      .from(helpRedirect)
      .where(eq(helpRedirect.workspaceId, space.id));
    expect(redirects).toContainEqual({ path: "/en/article/how-to-pay-2abc/", target: pay?.path });
    expect(await (await call("GET", "/help-center/old-pages")).json()).toMatchObject({
      withoutAddress: 0,
    });
  });

  it("keeps a help center with a password out of a widget and a public one that are live", async () => {
    const id = randomUUID();
    crispHelp(id, "https://help.acme.test", "password");
    const { space, start, call } = await team();
    const own = { title: "Hours", body: "All day.", isPublished: true };
    expect((await call("POST", "/articles", own)).status).toBe(201);
    const saved = await call("PATCH", "/help-center", { isPublic: true });
    const { slug } = ((await saved.json()) as { center: { slug: string } }).center;
    await start(body(id));
    await runAll();
    const rows = await articlesOf(space.id);
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.publishedAt !== null).map((row) => row.title)).toEqual([
      "Hours",
    ]);
    const widget = await app.request(`/v1/widget/${space.publicKey}/articles`, {
      headers: { origin: SITE },
    });
    expect(await widget.text()).not.toContain("refund");
    const page = await app.request(`/help/${slug}/en/article/get-a-refund-1abc/`);
    expect(page.status).toBe(404);
  });

  it("keeps the translation that the team wrote here when Crisp gets one too", async () => {
    const id = randomUUID();
    crispHelp(id);
    const help = `https://api.crisp.chat/v1/website/${id}/helpdesk`;
    const { space, start, job, call } = await team();
    await start(body(id));
    await runAll();
    const [, pay] = await articlesOf(space.id);
    const own = { title: "Zahlen", body: "Mit Karte.", isPublished: true, locale: "de" };
    expect((await call("POST", "/articles", { ...own, translationOf: pay?.id })).status).toBe(201);
    // "de" comes before "en", so the first of the two names is a new one.
    routes.set(`${help}/tree/alternates/en/articles/billing/pay.md`, data({ de: "zahlen.md" }));
    routes.set(
      `${help}/locales/1`,
      data([
        { locale: "en", statistics: { articles: { entries: 3 } } },
        { locale: "de", statistics: { articles: { entries: 1 } } },
      ]),
    );
    const file = "de/articles/zahlen.md";
    for (const [path, answer] of [
      ["list/de/articles/1", [{ type: "file", slug: "zahlen", title: "Bezahlen" }]],
      ["list/de/articles/2", []],
      ["alternates/de/articles/zahlen.md", { en: "billing/pay.md" }],
      [`metadata/${file}`, { title: "Bezahlen", state: { published: true } }],
      [`content/${file}`, { content: "Mit Karte." }],
      [`page/${file}`, { url: "https://help.acme.test/de/article/bezahlen-5abc/" }],
    ] as const) {
      routes.set(`${help}/tree/${path}`, data(answer));
    }
    const { id: again } = await start(body(id));
    await runAll();
    expect((await job(again)).status).toBe("done");
    const german = (await articlesOf(space.id)).filter((row) => row.locale === "de");
    expect(german.map((row) => [row.title, row.groupId === pay?.groupId])).toEqual([
      ["Bezahlen", false],
      ["Zahlen", true],
    ]);
  });

  it("takes a help center for one with a password when Crisp does not say", async () => {
    const id = randomUUID();
    crispHelp(id);
    routes.set(`https://api.crisp.chat/v1/website/${id}/helpdesk/settings`, data({}));
    const { space, start } = await team();
    await start(body(id));
    await runAll();
    const rows = await articlesOf(space.id);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.publishedAt !== null)).toEqual([]);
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
      forwarded: number;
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
    expect(await report(call)).toEqual({
      total: 8,
      checked: 8,
      withProblems: 0,
      withoutAddress: 0,
      forwarded: 0,
      pages: [],
    });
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
    expect(withProblems).toBe(4);
    expect(pages.map(({ path, problems }) => [path, problems])).toEqual([
      [
        "/en/article/get-a-refund-1abc/",
        ["title", "language", "headings", "text", "images", "links"],
      ],
      ["/en/article/how-to-pay-2abc/", ["missing"]],
      // It forwards to the first one, so it shows the same page.
      ["/en/article/old-words/", ["title", "language", "headings", "text", "images", "links"]],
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
    // What the check saw before says nothing about the new domain.
    expect(await report(call)).toMatchObject({ checked: 0, forwarded: 0 });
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
    const { pages, forwarded } = await report(call);
    expect(pages.map((page) => page.path)).toEqual(["/en/article/how-to-pay-2abc/"]);
    expect(pages[0]?.problems).toContain("not_forwarded");
    expect(forwarded).toBe(paths.length - 1);
  });

  it("finds a category with nothing to read, and an old address that forwards twice", async () => {
    const id = randomUUID();
    crispHelp(id);
    crispPages("https://help.acme.test");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    await owner
      .update(article)
      .set({ publishedAt: null })
      .where(and(eq(article.workspaceId, space.id), eq(article.locale, "fr")));
    const redirect = (path: string, target: string) => ({ workspaceId: space.id, path, target });
    await owner
      .insert(helpRedirect)
      .values([
        redirect("/en/article/older/", "/en/article/old-words/"),
        redirect("/en/article/lost/", "/en/article/lost-too/"),
        redirect("/en/article/lost-too/", "/en/article/nowhere/"),
        redirect("/en/article/welcome/", "/en/"),
      ]);
    const page = (path: string) => ({ workspaceId: space.id, path, title: path });
    await owner
      .insert(helpOldPage)
      .values([
        page("/en/article/older/"),
        page("/en/article/lost/"),
        page("/en/article/welcome/"),
      ]);
    const refund = oldPage("en", "Get a refund", OLD_REFUNDS);
    routes.set("https://help.acme.test/en/article/older/", refund);
    routes.set("https://help.acme.test/en/article/lost/", refund);
    routes.set("https://help.acme.test/en/article/welcome/", refund);
    await checkAll();
    expect((await report(call)).pages.map(({ path, problems }) => [path, problems])).toEqual([
      ["/en/article/lost/", ["missing"]],
      ["/fr/", ["missing"]],
      ["/fr/article/se-faire-rembourser-4abc/", ["missing"]],
      ["/fr/category/facturation-8abc/", ["missing"]],
    ]);
  });

  it("drops what it saw while the team changed the domain", async () => {
    const id = randomUUID();
    crispHelp(id, "https://acme.crisp.help");
    crispPages("https://acme.crisp.help");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    const path = "/en/article/how-to-pay-2abc/";
    const answer = routes.get(`https://acme.crisp.help${path}`) as ToolAnswer;
    let isChanged = false;
    routes.set(`https://acme.crisp.help${path}`, async () => {
      if (!isChanged) {
        isChanged = true;
        await call("PATCH", "/help-center", { hostname: "help.acme.test" });
      }
      return answer;
    });
    await checkAll();
    const [page] = await owner
      .select()
      .from(helpOldPage)
      .where(and(eq(helpOldPage.workspaceId, space.id), eq(helpOldPage.path, path)));
    // Checked again with the new domain, to which nothing forwards yet.
    expect(page?.problems).toEqual(["not_forwarded"]);
    expect((await report(call)).forwarded).toBe(0);
  });

  it("keeps the result of the newest check when an earlier one ends after it", async () => {
    const id = randomUUID();
    crispHelp(id);
    crispPages("https://help.acme.test");
    const { space, start, call } = await team();
    await start(body(id));
    await runAll();
    const path = "/en/article/how-to-pay-2abc/";
    const url = `https://help.acme.test${path}`;
    const answer = routes.get(url) as ToolAnswer;
    let isFirst = true;
    routes.set(url, async () => {
      if (!isFirst) return answer;
      isFirst = false;
      // The team fixes the page and checks again, while this check still has the old answer.
      expect((await call("POST", "/help-center/old-pages/check")).status).toBe(200);
      await checkAll();
      return oldPage("en", "Another title", "<p>By card.</p>");
    });
    await checkAll();
    const [page] = await owner
      .select()
      .from(helpOldPage)
      .where(and(eq(helpOldPage.workspaceId, space.id), eq(helpOldPage.path, path)));
    expect(page?.problems).toEqual([]);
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
    expect((await report(call)).checked).toBeLessThan(8);
    routes.set(slow, answer ?? {});
    await owner
      .update(helpOldPage)
      .set({ checkedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(helpOldPage.workspaceId, space.id));
    await checkAll();
    expect(await report(call)).toMatchObject({ checked: 8, withProblems: 0 });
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
        item.isPublished && !item.isRestricted,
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
            help_center_state: "enabled",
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
      body: "<p>The money comes in 5 days.</p>",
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
              de: {
                type: "article_content",
                title: "Geld zurück",
                body: "<p>Das Geld kommt in 5 Tagen.</p>",
                state: "published",
                url: `${at}/de/articles/5-geld-zuruck`,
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
    answers.set(
      `${at}/en/articles/5-get-a-refund`,
      text("<html lang='en'><h1>Get a refund</h1><p>The money comes in 5 days.</p></html>"),
    );
    // Everyone can read the English one, which says nothing about the German one.
    answers.set(`${at}/de/articles/5-geld-zuruck`, text("<html><h1>Anmelden</h1></html>"));
    // Nobody opens a draft's page, because the old tool could make the import wait for it.
    answers.set(`${at}/fr/articles/5-se-faire-rembourser`, { status: 429, retryAfter: "60" });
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
      ["helpArticle", "de", "Geld zurück", "/de/articles/5-geld-zuruck", "de/collection/2", false],
    ]);
  });

  it.each([
    ["https://www.acme.test/en", "https://www.acme.test/en", ["collections"]],
    ["https://help.acme.test/en/", "https://help.acme.test", ["collections"]],
    ["https://help.acme.test/en", "https://help.acme.test", ["articles"]],
    // With nothing to tell, a DNS record must not move the whole site.
    ["https://www.acme.test/en", "https://www.acme.test/en", []],
    // Another help center of the team, in a folder, tells nothing about this one.
    ["https://www.acme.test/en", "https://www.acme.test/en", ["help/collections"]],
  ])(
    "tells a folder with a language's name from a language, at %s (%s, %j)",
    async (url, address, parts) => {
      const answers: ToolRoutes = new Map();
      const api = "https://api.intercom.io/help_center";
      answers.set(`${api}/help_centers`, { json: { data: [{ id: "9", url, locales: ["en"] }] } });
      const listOf = (part: string) => ({
        json: {
          data: parts.includes(part)
            ? [{ id: "1", name: "Billing", url: `${address}/en/${part}/1-billing` }]
            : parts.includes(`help/${part}`)
              ? [{ id: "1", name: "Billing", url: `${new URL(url).origin}/help/${part}/1-billing` }]
              : [],
        },
      });
      answers.set(`${api}/collections?page=1&per_page=100`, listOf("collections"));
      answers.set("https://api.intercom.io/articles?page=1&per_page=10", listOf("articles"));
      const { items } = await readAllPages(
        intercomSource,
        { workspaceId: "ws", token: "token" },
        ["helpCenter"],
        fakeTool(answers),
      );
      expect(items[0]).toMatchObject({ url: address, isToolAddress: false });
      expect(items.slice(2).map((item) => "path" in item && item.path)).toEqual(
        parts.map((part) => (part.startsWith("help/") ? null : `/en/${part}/1-billing`)),
      );
    },
  );

  it("reads its address from its own collections, and not from those of another help center", async () => {
    const answers: ToolRoutes = new Map();
    const api = "https://api.intercom.io";
    const at = "https://www.acme.test";
    const centers = [
      { id: "9", url: `${at}/en`, locales: ["en", "fr"], default: true },
      { id: "8", url: `${at}/fr`, locales: ["fr"] },
    ];
    answers.set(`${api}/help_center/help_centers`, { json: { data: centers } });
    const other = { id: "16", help_center_id: 8, url: `${at}/fr/collections/16-facturation` };
    answers.set(`${api}/help_center/collections?page=1&per_page=100`, { json: { data: [other] } });
    answers.set(`${api}/articles?page=1&per_page=10`, { json: { data: [] } });
    const { items } = await readAllPages(
      intercomSource,
      { workspaceId: "ws", token: "token" },
      ["helpCenter"],
      fakeTool(answers),
    );
    expect(items[0]).toMatchObject({ url: `${at}/en` });

    // A collection of its own says more.
    const mine = { id: "1", help_center_id: 9, url: `${at}/en/collections/1-billing` };
    answers.set(`${api}/help_center/collections?page=1&per_page=100`, {
      json: { data: [other, mine] },
    });
    const { items: known } = await readAllPages(
      intercomSource,
      { workspaceId: "ws", token: "token" },
      ["helpCenter"],
      fakeTool(answers),
    );
    expect(known[0]).toMatchObject({ url: at });
  });

  it.each([
    ["https://a.test/get?file=1.png&expires=1&signature=a", "https://a.test/get?file=1.png"],
    ["https://b.s3.test/1.png?X-Amz-Expires=1&X-Amz-Signature=a", "https://b.s3.test/1.png"],
    [
      "https://downloads.intercomcdn.com/i/o/1.png?expires=1&req=a",
      "https://downloads.intercomcdn.com/i/o/1.png",
    ],
    ["https://a.test/1.png?version=2", "https://a.test/1.png?version=2"],
    // Nothing signs it, so this part names the image.
    ["https://a.test/1.png?policy=gold", "https://a.test/1.png?policy=gold"],
  ])("knows an image again by the parts that name it, at %s", (url, source) => {
    expect(imageSource(url)).toBe(source);
  });

  it("finds the address on a later page when the first articles are drafts without one", async () => {
    const answers: ToolRoutes = new Map();
    const api = "https://api.intercom.io";
    const center = { id: "9", url: "https://help.acme.test/en", locales: ["en", "fr"] };
    answers.set(`${api}/help_center/help_centers`, { json: { data: [center] } });
    answers.set(`${api}/help_center/collections?page=1&per_page=100`, { json: { data: [] } });
    const page = (number: number, entry: Record<string, string>) =>
      answers.set(`${api}/articles?page=${number}&per_page=10`, {
        json: { data: [{ state: "draft", ...entry }], pages: { total_pages: 2 } },
      });
    page(1, { id: "1", title: "To do" });
    page(2, {
      id: "11",
      title: "Bonjour",
      default_locale: "fr",
      url: "https://help.acme.test/fr/articles/11-bonjour",
    });
    const { items } = await readAllPages(
      intercomSource,
      { workspaceId: "ws", token: "token" },
      ["helpCenter"],
      fakeTool(answers),
    );
    expect(items[0]).toMatchObject({ url: "https://help.acme.test" });
    expect(items.at(-1)).toMatchObject({ path: "/fr/articles/11-bonjour" });
  });

  it("publishes an Intercom article only when all of it is on its public page", async () => {
    const at = "https://intercom.help/acme";
    const files = "https://downloads.intercomcdn.com/i/o";
    const own = {
      title: "Sign in",
      description: "Open your account",
      body: `<p>Sign in <a href="${files}/guide.pdf?expires=1&amp;signature=a">here</a>, or <a href="https://acme.intercom.help/en/articles/7-help">ask</a>.</p><img src="${files}/a.png?expires=1&amp;signature=a" alt="The form">`,
    };
    const shown = `<html><head><meta name="description" content="Open your account"></head><h1>Sign in</h1><p>Sign in <a href="${files}/guide.pdf?expires=2&amp;signature=b">here</a>, or <a href="${at}/en/articles/7-get-help">ask</a>.</p><p>The guide, the form.</p><p>Price per seat: <b>$100</b></p><a href="https://a.test/get?file=guide.pdf&amp;expires=1&amp;signature=a">File</a><table><tr><td>Standard</td><td>$10</td></tr><tr><td>Enterprise</td><td>Ask us</td></tr></table><a href="https://a.test/terms?policy=public">Terms</a><img src="${files}/a.png?expires=2&amp;signature=b" alt="The form"></html>`;
    const isRestricted = async (article: Partial<typeof own>, page = shown) => {
      const answers: ToolRoutes = new Map();
      const api = "https://api.intercom.io";
      const center = { id: "9", url: `${at}/en`, locales: ["en"] };
      answers.set(`${api}/help_center/help_centers`, { json: { data: [center] } });
      answers.set(`${api}/help_center/collections?page=1&per_page=100`, { json: { data: [] } });
      const url = `${at}/en/articles/5-sign-in`;
      answers.set(`${api}/articles?page=1&per_page=10`, {
        json: { data: [{ ...own, ...article, id: "5", state: "published", url }] },
      });
      answers.set(url, text(page));
      const { items } = await readAllPages(
        intercomSource,
        { workspaceId: "ws", token: "token" },
        ["helpCenter"],
        fakeTool(answers),
      );
      const last = items.at(-1);
      return last?.kind === "helpArticle" ? last.isRestricted : null;
    };
    expect(await isRestricted({})).toBe(false);
    // A sign-in page may say the same few words, and a translation may differ in one link.
    for (const changed of [
      { description: "The discount is 40 percent" },
      { body: own.body.replace("guide.pdf", "staff.pdf") },
      { body: own.body.replace("a.png", "staff.png") },
      { body: own.body.replace("The form", "The staff form") },
      { body: own.body.replace("7-help", "8-staff") },
      { body: `${own.body}<iframe src="https://www.loom.com/embed/1"></iframe>` },
      // The page says these words, and never as one address.
      { body: `${own.body}<p>guide@form.here</p>` },
      // The page says $100.
      { body: `${own.body}<p>Price per seat: <b>$10</b></p>` },
      // The page says it of another plan.
      { body: `${own.body}<table><tr><td>Enterprise</td><td>$10</td></tr></table>` },
      { body: `${own.body}<a href="https://a.test/terms?policy=staff">Terms</a>` },
      { body: own.body.replace("7-help", "7-help?utm_campaign=staff") },
      {
        body: own.body.replace(
          "https://acme.intercom.help/en/articles/7-help",
          "https://a.test/get?file=staff.pdf&amp;expires=1&amp;signature=a",
        ),
      },
    ]) {
      expect(await isRestricted(changed)).toBe(true);
    }
  });

  it("reads one in a folder of the team's site, and keeps what only some people may read a draft", async () => {
    const id = randomUUID().replaceAll("-", "");
    const api = "https://api.intercom.io";
    const at = "https://www.acme.test/help";
    routes.clear();
    for (const [path, json] of [
      ["/me", { app: { id_code: id } }],
      [
        "/help_center/help_centers",
        { data: [{ id: "9", display_name: "Acme", url: `${at}/en`, locales: ["en"] }] },
      ],
      [
        "/help_center/collections?page=1&per_page=100",
        { data: [{ id: "1", name: "Billing", url: `${at}/en/collections/1-billing` }] },
      ],
      ["/admins", { admins: [] }],
      ["/contacts?per_page=150", { data: [] }],
      ["/conversations?per_page=1", { conversations: [] }],
      ["/tags", { data: [] }],
      ["/articles?per_page=1", { total_count: 2 }],
      [
        "/articles?page=1&per_page=10",
        {
          data: ["Get a refund", "For partners"].map((title, index) => ({
            id: String(index + 5),
            title,
            body: `<p>Read <a href="${at}/en/articles/5-page">this</a> before you ask.</p>`,
            state: "published",
            url: `${at}/en/articles/${index + 5}-page`,
          })),
        },
      ],
    ] as const) {
      routes.set(api + path, { json });
    }
    routes.set(at, text("<html></html>"));
    const publicPage = text(
      "<html><h1>Get a refund</h1><p>Read <a href='/help/en/articles/5-page'>this</a> before you ask.</p></html>",
    );
    routes.set(`${at}/en/articles/5-page`, publicPage);
    // Someone with no account gets the sign-in page.
    const signIn = text("<html><h1>Sign in to read this article</h1></html>");
    routes.set(`${at}/en/articles/6-page`, signIn);
    const { space, start, job, call } = await team();
    const body = {
      source: "intercom",
      credential: { workspaceId: id, token: "token" },
      bring: ["helpCenter"],
      appUserIdsConfirmed: false,
    };
    const { id: jobId } = await start(body);
    await runAll();
    expect(await job(jobId)).toMatchObject({
      status: "done",
      skipped: [{ name: "For partners", reason: "not_public" }],
    });
    const [center] = await owner
      .select()
      .from(helpCenter)
      .where(eq(helpCenter.workspaceId, space.id));
    // A record for the site's own host would move the whole site.
    expect(center).toMatchObject({ hostname: null, formerOrigin: at });
    const rows = await articlesOf(space.id);
    expect(rows.map((row) => [row.title, row.path, row.publishedAt !== null])).toEqual([
      ["For partners", "/en/articles/6-page", false],
      ["Get a refund", "/en/articles/5-page", true],
    ]);
    expect(rows[1]?.body).toContain("[this](/en/articles/5-page)");

    // The team looks at it here first, while search engines still know the old one.
    const saved = await call("PATCH", "/help-center", { isPublic: true });
    const { slug } = ((await saved.json()) as { center: { slug: string } }).center;
    const page = () => app.request(`/help/${slug}/en/articles/5-page`);
    expect((await page()).headers.get("x-robots-tag")).toBe("noindex");
    await call("PATCH", "/help-center", { folderUrl: at });
    expect((await page()).headers.get("x-robots-tag")).toBeNull();
    expect(await (await page()).text()).toContain(`${at}/en/articles/5-page`);

    // Each way that a page can answer without showing the article to everyone.
    const list = `${api}/articles?page=1&per_page=10`;
    const words = "Only for partners: the discount is 40 percent.";
    routes.set(list, {
      json: {
        data: [
          {
            id: "5",
            title: "Get a refund",
            body: `<p>${words}</p>`,
            state: "published",
            url: `${at}/en/articles/5-page`,
          },
        ],
      },
    });
    const own = `<h1>Get a refund</h1><p>${words}</p>`;
    routes.set(`${at}/en/articles/56-page`, text(own));
    routes.set(`${at}/login?next=/en/articles/5-page`, text(own));
    for (const answer of [
      signIn,
      { status: 302, location: `${at}/en/articles/56-page` },
      { status: 302, location: `${at}/login?next=/en/articles/5-page` },
      // The copy that is public here says nothing about the old one.
      text(`${own}<script src="/_/site.js?v=1"></script>`),
      // A part of the text is for some people only.
      text(own.replace("discount is 40 percent", "discount")),
    ]) {
      routes.set(`${at}/en/articles/5-page`, answer);
      const { id: again } = await start(body);
      await runAll();
      expect((await job(again)).skipped).toEqual([
        { name: "Get a refund", reason: "stays_public" },
      ]);
      const [, live] = await articlesOf(space.id);
      expect(live?.body).not.toContain("partners");
      expect(live?.publishedAt).not.toBeNull();
    }
    routes.set(`${at}/en/articles/5-page`, text(own));
    await start(body);
    await runAll();
    expect((await articlesOf(space.id))[1]?.body).toContain("partners");

    // Now for some people only, with a new address, and then also with no text.
    const change = (content: string, page: string) =>
      routes.set(list, {
        json: {
          data: [
            {
              id: "5",
              title: "Get a refund",
              body: content,
              state: "published",
              url: `${at}/en/articles/${page}`,
            },
            // Its title is all it says, as a sign-in page does.
            {
              id: "7",
              title: "Sign in",
              body: "<img src='https://a.test/b.png'>",
              state: "published",
              url: `${at}/en/articles/7-sign-in`,
            },
          ],
        },
      });
    routes.set(`${at}/en/articles/7-sign-in`, text("<html><h1>Sign in</h1></html>"));
    change("<p>These words are for partners only.</p>", "5-new-name");
    routes.set(`${at}/en/articles/5-new-name`, signIn);
    const { id: renamed } = await start(body);
    await runAll();
    expect((await job(renamed)).skipped).toEqual(
      expect.arrayContaining([
        { name: "Get a refund", reason: "stays_public" },
        { name: "Sign in", reason: "not_public" },
      ]),
    );
    expect(
      (await app.request(`/help/${slug}/en/articles/5-new-name`)).headers.get("location"),
    ).toBe(`${at}/en/articles/5-page`);
    expect((await articlesOf(space.id)).at(-1)).toMatchObject({
      title: "Sign in",
      publishedAt: null,
    });
    change("", "5-new-name");
    const { id: emptied } = await start(body);
    await runAll();
    expect((await job(emptied)).skipped).toContainEqual({ name: "Get a refund", reason: "empty" });
  });
});
