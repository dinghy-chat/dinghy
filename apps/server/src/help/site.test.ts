import { randomBytes, randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { and, eq, inArray, sql } from "drizzle-orm";
import { pino } from "pino";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../../test/env.ts";
import { png } from "../../test/images.ts";
import { signedInOperator } from "../../test/operators.ts";
import { asOperator, ORIGIN } from "../../test/requests.ts";
import { SITE } from "../../test/visitors.ts";
import { type App, createApp } from "../app.ts";
import { type Auth, createAuth } from "../auth.ts";
import { article, helpImage, helpRedirect, widgetSettings, workspaceLogo } from "../db/schema.ts";
import { type Database, withWorkspace } from "../db/tenant.ts";
import type { Transport } from "../imports/http.ts";
import type { ObjectStore } from "../storage.ts";
import { createUploads } from "../uploads.ts";
import { createWorkspace } from "../workspaces.ts";
import { lockHelpCenter } from "./center.ts";
import { dropAbandonedImages } from "./images.ts";

const HELP_DOMAIN = "dinghy.test";
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let owner: Database;
let auth: Auth;
/** A self-hosted server, whose help centers are folders of its own address. */
let app: App;
/** Dinghy Cloud, whose help centers are subdomains. */
let cloud: App;

/** The records that the teams "made", because the tests own no domain. */
const cnames = new Map<string, string>();
const texts = new Map<string, string>();
const helpDns = {
  cname: async (name: string) => [cnames.get(name) ?? []].flat(),
  txt: async (name: string) => [texts.get(name) ?? []].flat(),
};

/** The internet as this server reaches it: a domain that points here shows this server. */
const importTransport: Transport = async (url) => {
  if (!cnames.has(url.hostname)) throw new Error("No such host");
  const answer = await app.request(url.href);
  return {
    status: answer.status,
    location: answer.headers.get("location") ?? undefined,
    retryAfter: undefined,
    read: async () => new Uint8Array(await answer.arrayBuffer()),
  };
};

const objects = new Map<string, Uint8Array>();
const store = {
  put: async (key: string, data: Uint8Array) => void objects.set(key, data),
  get: async (key: string) => {
    const data = objects.get(key);
    return data === undefined ? null : new Response(new Uint8Array(data)).body;
  },
  delete: async (key: string) => void objects.delete(key),
} as unknown as ObjectStore;

beforeAll(async () => {
  database = await createTestDatabase();
  const { db } = database.connect("app", 10);
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const options = {
    db,
    logger,
    auth,
    checks: { postgres: ok, valkey: ok },
    publicUrl: PUBLIC_URL,
    helpDns,
    importTransport,
    uploads: createUploads({ store, secret: AUTH_SECRET, publicUrl: PUBLIC_URL }),
  };
  app = createApp(options);
  cloud = createApp({ ...options, helpDomain: HELP_DOMAIN });
}, 30_000);

afterAll(() => database.drop());

interface Center {
  center: {
    slug: string;
    url: string;
    defaultUrl: string;
    domain: {
      isVerified: boolean;
      records: { type: string; name: string; value: string }[];
    } | null;
  } | null;
  categories: { id: string; groupId: string; url: string | null }[];
}
interface Written {
  id: string;
  url: string | null;
  groupId: string;
}

async function team(server: App = app) {
  const space = await createWorkspace(owner, "Acme", [SITE]);
  const base = `/v1/operator/workspaces/${space.id}`;
  const boss = await signedInOperator({ app, auth, owner, workspaceId: space.id });
  const ask = (method: string, path: string, body?: unknown) =>
    asOperator(server, boss.cookie, method, `${base}/${path}`, body);
  const done = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await ask(method, path, body);
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return (await response.json()) as T;
  };
  const slug = `acme-${randomUUID().slice(0, 8)}`;
  const open = (change = {}) =>
    done<Center>("PATCH", "help-center", { slug, isPublic: true, ...change });
  const add = (title: string, body: string, more = {}) =>
    done<Written>("POST", "articles", { title, body, isPublished: true, ...more });
  /** A page of the default address. */
  const page = (path: string, init?: RequestInit) => server.request(`/help/${slug}${path}`, init);
  return { space, base, boss, ask, done, slug, open, add, page };
}
const pathOf = (url: string | null, base: string) => {
  expect(url?.startsWith(base)).toBe(true);
  return (url ?? "").slice(base.length);
};

describe("the default address", () => {
  test("nothing shows until the team turns the help center on, and drafts never do", async () => {
    const { add, open, page, slug, done } = await team();
    const refunds = await add("Get a refund", "## When\n\nWithin **30 days**.");
    expect(refunds.url).toBeNull();
    expect((await page("/en/")).status).toBe(404);
    await done("PATCH", "help-center", { slug });
    expect((await page("/en/")).status).toBe(404);

    const { center } = await open();
    expect(center?.url).toBe(`${ORIGIN}/help/${slug}`);
    await add("Secret plan", "Not yet.", { isPublished: false });
    const listed = await done<{ articles: (Written & { title: string })[] }>("GET", "articles");
    const url = listed.articles.find((one) => one.id === refunds.id)?.url ?? null;
    expect(url).toMatch(/\/en\/article\/get-a-refund-[a-z0-9]{8}\/$/);
    expect(listed.articles.find((one) => one.title === "Secret plan")?.url).toBeNull();

    const home = await (await page("/en/")).text();
    expect(home).toContain("Get a refund");
    expect(home).not.toContain("Secret plan");

    const answer = await page(pathOf(url, center?.url ?? ""));
    expect(answer.status).toBe(200);
    const html = await answer.text();
    expect(html).toContain("<h1");
    expect(html).toContain("<strong>30 days</strong>");
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain('<meta name="description" content="Within 30 days.">');
    expect(html).not.toContain("noindex");
    // The page's own files and the chat load under its policy.
    expect(answer.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  test("the page takes the widget's main color", async () => {
    const { space, open, page } = await team();
    await open();
    await owner
      .update(widgetSettings)
      .set({ primary: "#b3261e" })
      .where(eq(widgetSettings.workspaceId, space.id));
    expect(await (await page("/en/")).text()).toContain("--brand:#b3261e");
    // The stylesheet comes after the color, so a default there would win.
    expect(await (await page("/_/site.css")).text()).not.toContain("--brand:");
  });

  test("a wrong title in an address, or no slash at its end, forwards to the page", async () => {
    const { add, open, page } = await team();
    const { center } = await open();
    const { url } = await add("Get a refund", "Within 30 days.");
    const path = pathOf(url, center?.url ?? "");
    const code = /-([a-z0-9]+)\/$/.exec(path)?.[1];
    for (const near of [
      path.slice(0, -1),
      `/en/article/old-words-${code}/`,
      `/en/article/${code}`,
    ]) {
      const answer = await page(near);
      expect(answer.status, near).toBe(301);
      expect(`${ORIGIN}${answer.headers.get("location")}`, near).toBe(url);
    }
    expect((await page("/en/article/nothing-abcdefgh/")).status).toBe(404);
  });

  test("an address stays when the title changes", async () => {
    const { add, open, done } = await team();
    await open();
    const { id, url } = await add("Get a refund", "Within 30 days.");
    const changed = await done<Written>("PATCH", `articles/${id}`, { title: "Money back" });
    expect(changed.url).toBe(url);
  });

  test("an old address that another page took over forwards there", async () => {
    const { space, add, open, page } = await team();
    await open();
    const { url } = await add("Refunds", "Text");
    await owner.insert(helpRedirect).values({
      workspaceId: space.id,
      path: "/old/page",
      target: new URL(url ?? "").pathname.replace(/^\/help\/[^/]+/, ""),
    });
    const answer = await page("/old/page");
    expect(answer.status).toBe(301);
    expect(`${ORIGIN}${answer.headers.get("location")}`).toBe(url);
  });

  test("text in an article never becomes markup", async () => {
    const { add, open, page } = await team();
    const { center } = await open();
    const { url } = await add("<img src=x>", "<script>alert(1)</script> [x](javascript:alert(1))");
    const html = await (await page(pathOf(url, center?.url ?? ""))).text();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain('href="javascript:');
  });
});

describe("languages and categories", () => {
  test("a page names its translations, and each language has its own home page", async () => {
    const { add, open, page, done } = await team();
    const { center } = await open({ defaultLocale: "en" });
    const base = center?.url ?? "";
    const billing = await done<Center["categories"][0]>("POST", "help-center/categories", {
      name: "Billing",
      locale: "en",
    });
    const facturation = await done<Center["categories"][0]>("POST", "help-center/categories", {
      name: "Facturation",
      locale: "fr",
      translationOf: billing.id,
    });
    expect(facturation.groupId).toBe(billing.groupId);
    const english = await add("Refunds", "Within 30 days.", { categoryId: billing.id });
    const french = await add("Remboursements", "Sous 30 jours.", {
      locale: "fr",
      translationOf: english.id,
    });
    expect(french.groupId).toBe(english.groupId);
    const html = await (await page(pathOf(english.url, base))).text();
    expect(html).toContain(`<link rel="alternate" hreflang="fr" href="${french.url}">`);
    expect(html).toContain(`<link rel="alternate" hreflang="x-default" href="${english.url}">`);
    expect(html).toContain("BreadcrumbList");
    const home = await (await page("/fr/")).text();
    expect(home).toContain('lang="fr"');
    expect(home).toContain("Facturation");
    expect(home).not.toContain("Billing");
    // The category page exists once an article is in it.
    const { categories } = await done<Center>("GET", "help-center");
    const url = categories.find((one) => one.id === billing.id)?.url ?? null;
    expect(await (await page(pathOf(url, base))).text()).toContain("Refunds");
  });

  test("a category refuses another language's article, and gives its articles back when it goes", async () => {
    const { add, ask, done } = await team();
    const billing = await done<{ id: string }>("POST", "help-center/categories", {
      name: "Billing",
      locale: "en",
    });
    const section = await done<{ id: string }>("POST", "help-center/categories", {
      name: "Invoices",
      locale: "en",
      parentId: billing.id,
    });
    const wrong = await ask("POST", "articles", {
      title: "Factures",
      body: "Texte",
      isPublished: true,
      locale: "fr",
      categoryId: billing.id,
    });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({ error: { code: "wrong_language" } });
    const { id } = await add("Invoices", "Text", { categoryId: section.id });
    await done("DELETE", `help-center/categories/${billing.id}`);
    expect(await done("GET", `articles/${id}`)).toMatchObject({ categoryId: null });
    expect(await done("GET", "help-center")).toMatchObject({ categories: [] });
  });

  test("the widget gets the articles of the visitor's language, or the first one", async () => {
    const { space, add, open } = await team();
    await open({ defaultLocale: "en" });
    const english = await add("Refunds", "See [this](/en/).");
    await add("Remboursements", "Sous 30 jours.", { locale: "fr" });
    const titles = async (locale: string) => {
      const answer = await app.request(`/v1/widget/${space.publicKey}/articles?locale=${locale}`, {
        headers: { origin: SITE },
      });
      const { articles } = (await answer.json()) as { articles: { title: string }[] };
      return articles.map((one) => one.title);
    };
    expect(await titles("fr")).toEqual(["Remboursements"]);
    expect(await titles("en-gb")).toEqual(["Refunds"]);
    expect(await titles("de")).toEqual(["Refunds"]);
    const read = await app.request(`/v1/widget/${space.publicKey}/articles/${english.id}`, {
      headers: { origin: SITE },
    });
    // A link to another page of the help center works from the customer's site.
    expect(JSON.stringify(await read.json())).toContain(`"href":"${ORIGIN}/help/`);
  });
});

describe("a team's own domain", () => {
  const host = () => `help.${randomUUID().slice(0, 8)}.example.com`;
  const recordsOf = (center: Center) => center.center?.domain?.records ?? [];
  const recordOf = (center: Center, type: string) => {
    const record = recordsOf(center).find((one) => one.type === type);
    if (record === undefined) throw new Error(`There is no ${type} record`);
    return record;
  };

  test("the TXT record proves the domain before the switch, then every page moves there", async () => {
    const { add, open, page, done, slug } = await team();
    await open();
    const { url: before } = await add("Refunds", "Text");
    const path = pathOf(before, `${ORIGIN}/help/${slug}`);
    const hostname = host();
    const center = await done<Center>("PATCH", "help-center", { hostname });
    expect(center.center?.domain?.isVerified).toBe(false);
    // Until the domain is proven, the old help center is there, so search engines stay out here.
    const preview = await page(path);
    expect(preview.headers.get("x-robots-tag")).toBe("noindex");
    expect(await preview.text()).toContain('<meta name="robots" content="noindex">');
    expect((await app.request(`https://${hostname}${path}`)).status).toBe(404);
    expect((await app.request(`/v1/help/tls-check?domain=${hostname}`)).status).toBe(404);

    const { name, value } = recordOf(center, "TXT");
    texts.set(name, value);
    expect(await done("POST", "help-center/domain/check")).toEqual({
      cname: false,
      txt: true,
      isVerified: true,
      // The domain still shows the old help center.
      isLive: false,
    });
    expect((await app.request(`/v1/help/tls-check?domain=${hostname}`)).status).toBe(200);
    const own = await app.request(`https://${hostname}${path}`);
    expect(own.status).toBe(200);
    expect(own.headers.get("x-robots-tag")).toBeNull();
    expect(await own.text()).toContain(`<link rel="canonical" href="https://${hostname}${path}">`);
    const old = await page(path);
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe(`https://${hostname}${path}`);
    cnames.set(hostname, new URL(PUBLIC_URL).hostname);
    expect(await done("POST", "help-center/domain/check")).toMatchObject({
      cname: true,
      isLive: true,
    });
    // With nothing public, the domain opens no page.
    await done("PATCH", "help-center", { isPublic: false });
    expect(await done("POST", "help-center/domain/check")).toMatchObject({ isLive: false });
    await done("PATCH", "help-center", { isPublic: true });
    // The app itself does not answer on the team's domain.
    expect((await app.request(`https://${hostname}/v1/config`)).status).toBe(404);
  });

  test("the first visit proves a domain that points here, and another team cannot take it", async () => {
    const mine = await team();
    const other = await team();
    const hostname = host();
    for (const one of [mine, other]) await one.open({ hostname });
    const { name } = recordOf(await mine.done<Center>("GET", "help-center"), "CNAME");
    cnames.set(name, new URL(PUBLIC_URL).hostname);
    expect((await app.request(`/v1/help/tls-check?domain=${hostname}`)).status).toBe(200);
    // The target is the same for every team of a self-hosted server, so it cannot move a domain.
    const [winner, loser] = (await mine.done<Center>("GET", "help-center")).center?.domain
      ?.isVerified
      ? [mine, other]
      : [other, mine];
    expect(await loser.done("POST", "help-center/domain/check")).toMatchObject({
      isVerified: false,
    });
    const record = recordOf(await loser.done<Center>("GET", "help-center"), "TXT");
    texts.set(record.name, record.value);
    expect(await loser.done("POST", "help-center/domain/check")).toMatchObject({
      isVerified: true,
    });
    expect((await winner.done<Center>("GET", "help-center")).center?.domain?.isVerified).toBe(
      false,
    );
  });

  test("on Dinghy Cloud the CNAME target names the team, so a forgotten record is no use to another", async () => {
    const mine = await team(cloud);
    const { center } = await mine.open();
    expect(center?.url).toBe(`https://${mine.slug}.${HELP_DOMAIN}`);
    expect((await cloud.request(`https://${mine.slug}.${HELP_DOMAIN}/en/`)).status).toBe(200);
    expect((await cloud.request(`https://nobody.${HELP_DOMAIN}/en/`)).status).toBe(404);
    expect(
      (await cloud.request(`/v1/help/tls-check?domain=${mine.slug}.${HELP_DOMAIN}`)).status,
    ).toBe(200);
    const hostname = host();
    const record = recordOf(await mine.done<Center>("PATCH", "help-center", { hostname }), "CNAME");
    expect(record.value).toMatch(/^dinghy-[0-9a-f]{32}\.dinghy\.test$/);
    cnames.set(hostname, `dinghy-${"0".repeat(32)}.${HELP_DOMAIN}`);
    expect(await mine.done("POST", "help-center/domain/check")).toMatchObject({
      isVerified: false,
    });
    cnames.set(hostname, record.value);
    expect(await mine.done("POST", "help-center/domain/check")).toMatchObject({
      isVerified: true,
    });
  });

  test("the server's own names are refused", async () => {
    const { ask } = await team(cloud);
    for (const hostname of [HELP_DOMAIN, `someone.${HELP_DOMAIN}`]) {
      expect((await ask("PATCH", "help-center", { hostname })).status, hostname).toBe(400);
    }
    const reserved = await ask("PATCH", "help-center", { slug: "login" });
    expect(reserved.status).toBe(409);
  });

  test("a folder of the team's site is the address in every link", async () => {
    const { add, open, page, slug } = await team();
    const folderUrl = "https://acme.example.com/help";
    await open({ folderUrl });
    const { url } = await add("Refunds", "Text");
    const path = pathOf(url, folderUrl);
    // The team's site may forward the path with the folder or without it, and with no last slash.
    for (const asked of [path, `/help${path}`, path.slice(0, -1)]) {
      const html = await (await page(asked)).text();
      expect(html, asked).toContain(`<link rel="canonical" href="${url}">`);
      expect(html, asked).toContain(`href="${folderUrl}/en/"`);
      expect(html, asked).not.toContain(`href="/help/${slug}`);
    }
    expect((await page("/en")).status).toBe(200);
  });

  test("a site that passes its folder on gets files, search, votes and MCP too", async () => {
    const { add, open, page } = await team();
    for (const folder of ["/help", "/en"]) {
      const folderUrl = `https://acme.example.com${folder}`;
      await open({ folderUrl });
      const { id, url } = await add("Refunds", "Text");
      const path = pathOf(url, folderUrl);
      for (const before of ["", folder]) {
        const at = (asked: string, init?: RequestInit) => page(before + asked, init);
        expect((await at("/_/site.css")).headers.get("content-type"), before).toContain("text/css");
        expect(await (await at("/en/search/?q=refund")).text(), before).toContain("Refunds");
        expect((await at("/sitemap.xml")).status, before).toBe(200);
        expect((await at(path)).status, before).toBe(200);
        // A home page, and never a forward to itself.
        expect((await at("/en/")).status, before).toBe(200);
        expect((await at("/mcp", { method: "GET" })).status, before).not.toBe(404);
        // Next.js adds a slash to each address when its site has them.
        for (const vote of ["/_/vote", "/_/vote/"]) {
          const voted = await at(vote, {
            method: "POST",
            body: new URLSearchParams({ article: id, helped: "yes" }),
          });
          expect(voted.status, before + vote).toBe(303);
        }
      }
    }
  });

  test("a publish while the help center goes public still gets an address", async () => {
    const { space, add, slug, ask, done } = await team();
    const { id } = await add("Refunds", "Text", { isPublished: false });
    await done("PATCH", "help-center", { slug });
    const app = database.connect("app").db;
    let publishing: Promise<Response> | undefined;
    await withWorkspace(app, space.id, async (tx) => {
      await lockHelpCenter(tx, space.id);
      publishing = Promise.resolve(ask("PATCH", `articles/${id}`, { isPublished: true }));
      // Long enough for the publish to read a help center that is not public yet.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.execute(sql`update help_center set is_public = true`);
    });
    expect(await (await publishing)?.json()).toMatchObject({ url: expect.any(String) });
  });
});

describe("the design", () => {
  const EMPTY = { headline: "", suggestions: [], headerLinks: [], button: null, footerLinks: [] };
  const photoOf = async ({ base, boss }: Awaited<ReturnType<typeof team>>) => {
    const answer = await app.request(`${base}/help-center/images`, {
      method: "POST",
      headers: { cookie: boss.cookie, origin: ORIGIN, "content-type": "image/png" },
      body: await png(4, 3),
    });
    return ((await answer.json()) as { markdown: string }).markdown.replace("image:", "");
  };
  const packed = (text: string) => deflateRawSync(text).toString("base64url");
  const preview = (mine: Awaited<ReturnType<typeof team>>, design: unknown, more = {}) =>
    mine.ask(
      "GET",
      `help-center/preview?${new URLSearchParams({ design: packed(JSON.stringify(design)), ...more })}`,
    );

  test.each(["spotlight", "guide", "cover"])(
    "the %s template shows every page",
    async (template) => {
      const { add, open, page, done } = await team();
      const category = await done<{ id: string; groupId: string }>(
        "POST",
        "help-center/categories",
        { name: "Billing", locale: "en" },
      );
      const { url, groupId } = await add("Get a refund", "## When\n\nText\n\n## How\n\nText", {
        categoryId: category.id,
      });
      expect(url).toBeNull();
      const { center, categories } = await open({
        design: { template, popular: [groupId], icons: { [category.groupId]: "wallet" } },
      });
      const home = await (await page("/en/")).text();
      expect(home).toMatch(new RegExp(`<html[^>]* class="[^"]*\\b${template}\\b`));
      for (const text of ["How can we help?", "Billing", "Get a refund"])
        expect(home).toContain(text);
      const list = await done<{ articles: Written[] }>("GET", "articles");
      const paths = [list.articles[0]?.url ?? null, categories[0]?.url ?? null];
      for (const path of paths) {
        const answer = await page(pathOf(path, center?.url ?? ""));
        expect(answer.status).toBe(200);
        expect((await answer.text()).match(/<h1/g)).toHaveLength(1);
      }
      expect(await (await page("/en/search/?q=refund")).text()).toContain("Get a refund");
      expect((await page("/en/nothing/")).status).toBe(404);
    },
  );

  test("a save changes the parts it names, and a language keeps its words", async () => {
    const { open, page, add } = await team();
    const { id } = await add("Refunds", "Text");
    await add("Remboursements", "Texte", { locale: "fr", translationOf: id });
    await add("Hilfe", "Text", { locale: "de" });
    const shop = { label: "Shop", url: "https://acme.test/shop" };
    await open({
      defaultLocale: "en",
      design: { font: "serif", texts: { en: { ...EMPTY, headerLinks: [shop] } } },
    });
    await open({ design: { texts: { fr: { ...EMPTY, headline: "Une question ?" } } } });
    const french = await (await page("/fr/")).text();
    expect(french).toContain("Une question ?");
    // It has no links of its own, so it shows those of the main language.
    expect(french).toContain(`<a href="${shop.url}">Shop</a>`);
    expect(french).toContain("newsreader-latin.woff2");
    expect(await (await page("/de/")).text()).toContain("Wie können wir Ihnen helfen?");
  });

  test("every category can have an icon, and languages stop where an import stops", async () => {
    const { ask, done } = await team();
    const icons = Object.fromEntries(Array.from({ length: 101 }, () => [randomUUID(), "truck"]));
    await done("PATCH", "help-center", { design: { icons } });
    const letters = [..."abcdefghijklmnopqrstuvwxyz"];
    const locales = letters.flatMap((a) => letters.slice(0, 3).map((b) => `${a}${b}`));
    const words = (some: string[], headline: string) => ({
      design: { texts: Object.fromEntries(some.map((one) => [one, { ...EMPTY, headline }])) },
    });
    await done("PATCH", "help-center", words(locales.slice(0, 60), "Hi"));
    const more = words(locales.slice(60, 61), "Hi");
    expect((await ask("PATCH", "help-center", more)).status).toBe(409);
    await done("PATCH", "help-center", words(locales.slice(0, 1), ""));
    await done("PATCH", "help-center", more);
  });

  test("a link, a color or an icon that a page must not have is refused", async () => {
    const { ask } = await team();
    const link = (url: string) => ({
      texts: { en: { ...EMPTY, footerLinks: [{ label: "Click", url }] } },
    });
    for (const design of [
      link("javascript:alert(1)"),
      link("acme.test"),
      { color: "red;}body{display:none" },
      { icons: { [randomUUID()]: "skull" } },
      { template: "neon" },
    ]) {
      expect((await ask("PATCH", "help-center", { design })).status).toBe(400);
    }
    expect(
      (await ask("PATCH", "help-center", { design: link("mailto:hi@acme.test") })).status,
    ).toBe(200);
  });

  test("the team's words never become markup", async () => {
    const { open, page } = await team();
    const text = "<script>alert(1)</script>";
    await open({
      design: {
        texts: {
          en: {
            headline: text,
            suggestions: [text],
            headerLinks: [{ label: text, url: 'https://acme.test/"><script>' }],
            button: { label: text, url: "https://acme.test" },
            footerLinks: [],
          },
        },
      },
    });
    const html = await (await page("/en/")).text();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('"><script>');
  });

  test("the preview shows a design that nobody saved, before the help center is public", async () => {
    const mine = await team();
    await mine.add("Get a refund", "Open **Billing**.");
    const home = await preview(mine, { template: "guide", color: "#b3261e" });
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("--brand:#b3261e");
    expect(html).toContain("Get a refund");
    // The app can frame it. It has no script, and no link or form of it works.
    expect(html).toMatch(/<body[^>]* inert/);
    expect(html).not.toContain("<script");
    const policy = home.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("script-src");
    expect(await (await preview(mine, {}, { page: "article" })).text()).toContain(
      "<strong>Billing</strong>",
    );
    // Its style and fonts load from the server's own address.
    const style = /<link rel="stylesheet" href="([^"]+)"/.exec(html)?.[1] ?? "";
    expect((await app.request(style)).status).toBe(200);
    expect(await mine.done("GET", "help-center")).toMatchObject({ center: null });
  });

  test("a preview of a design that cannot be is refused", async () => {
    const mine = await team();
    expect((await preview(mine, { color: "red" })).status).toBe(400);
    // No JSON, nothing that unpacks, and more than any design.
    for (const design of [packed("{"), "%7B", packed(" ".repeat(1_000_000))])
      expect((await mine.ask("GET", `help-center/preview?design=${design}`)).status).toBe(400);
  });

  test("the header's photo stays while the design has it, and goes 7 days after", async () => {
    const mine = await team();
    const id = await photoOf(mine);
    const { center } = await mine.done<{ center: { headerImageUrl: string } }>(
      "PATCH",
      "help-center",
      { slug: mine.slug, isPublic: true, design: { header: "image", headerImageId: id } },
    );
    expect(await (await mine.page("/en/")).text()).toContain(center.headerImageUrl);
    expect((await app.request(new URL(center.headerImageUrl).pathname)).status).toBe(200);
    const [finder, db] = [database.connect("worker").db, database.connect("app").db];
    const weekLater = async () => {
      await owner
        .update(helpImage)
        .set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
        .where(eq(helpImage.id, id));
      await dropAbandonedImages(finder, db);
      return owner.select({ id: helpImage.id }).from(helpImage).where(eq(helpImage.id, id));
    };
    expect(await weekLater()).toHaveLength(1);
    await mine.done("PATCH", "help-center", { design: { headerImageId: null } });
    expect(await weekLater()).toHaveLength(0);
  });
});

describe("search engines and agents", () => {
  test("the sitemap, robots.txt, llms.txt and the Markdown copies list what is published", async () => {
    const { add, open, page } = await team();
    const { center } = await open();
    const base = center?.url ?? "";
    const { url } = await add("Refunds", "Open [Billing](/en/).", {
      description: "Within 30 days.",
    });
    await add("Draft", "Text", { isPublished: false });
    const sitemap = await (await page("/sitemap.xml")).text();
    expect(sitemap).toContain(`<loc>${url}</loc>`);
    expect(sitemap.match(/<url>/g)).toHaveLength(2);
    expect(await (await page("/robots.txt")).text()).toContain(`Sitemap: ${base}/sitemap.xml`);
    const markdownUrl = `${url?.slice(0, -1)}.md`;
    const llms = await (await page("/llms.txt")).text();
    expect(llms).toContain(`- [Refunds](${markdownUrl}): Within 30 days.`);
    expect(llms).not.toContain("Draft");
    const copy = await page(pathOf(markdownUrl, base));
    expect(copy.headers.get("content-type")).toContain("text/markdown");
    expect(copy.headers.get("link")).toBe(`<${url}>; rel="canonical"`);
    expect(await copy.text()).toContain(`[Billing](${base}/en/)`);
  });

  test("the Markdown copy of a page with no last slash in its address is there", async () => {
    const { space, add, open, page } = await team();
    await open();
    const { id } = await add("Refunds", "Within 30 days.");
    const path = "/hc/en-us/articles/360-Refunds";
    await owner
      .update(article)
      .set({ path, code: "360" })
      .where(and(eq(article.workspaceId, space.id), eq(article.id, id)));
    const copy = await page(`${path}.md`);
    expect(copy.status).toBe(200);
    expect(await copy.text()).toContain("Within 30 days.");
  });

  test("a page's own address gives Markdown to an agent that asks for it, and HTML to all others", async () => {
    const { add, open, page } = await team();
    const { center } = await open();
    const { url } = await add("Refunds", "Within **30** days.");
    const path = pathOf(url, center?.url ?? "");
    const typeOf = async (at: string, accept?: string) => {
      const answer = await page(at, accept === undefined ? {} : { headers: { accept } });
      expect(answer.headers.get("vary")).toContain("Accept");
      return answer.headers.get("content-type")?.split(";")[0];
    };
    const browser = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8";
    for (const at of [path, "/en/"]) {
      expect(await typeOf(at)).toBe("text/html");
      expect(await typeOf(at, "*/*")).toBe("text/html");
      expect(await typeOf(at, browser)).toBe("text/html");
      expect(await typeOf(at, "text/html, text/markdown;q=0.5")).toBe("text/html");
      expect(await typeOf(at, "text/markdown, text/html, */*")).toBe("text/markdown");
    }
    const copy = await page(path, { headers: { accept: "text/markdown" } });
    expect(await copy.text()).toContain("Within **30** days.");
    // A shared cache that ignores `Vary` would show it to a browser.
    expect(copy.headers.get("cache-control")).toContain("private");
    const home = await page("/en/", { headers: { accept: "text/markdown" } });
    expect(await home.text()).toContain(`- [Refunds](${url?.slice(0, -1)}.md)`);
  });

  test("an article says who wrote it and when, for search engines", async () => {
    const { add, open, page } = await team();
    const { center } = await open();
    const base = center?.url ?? "";
    const { url } = await add("Refunds </script>", "Within 30 days.");
    const html = await (await page(pathOf(url, base))).text();
    const things = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
      (one) => JSON.parse(one[1] ?? ""),
    );
    const author = { "@type": "Organization", name: "Acme", url: `${base}/en/` };
    expect(things).toContainEqual({
      "@context": "https://schema.org",
      "@type": "Article",
      headline: "Refunds </script>",
      description: "Within 30 days.",
      image: expect.stringContaining(`${base}/_/share/`),
      datePublished: expect.stringMatching(/Z$/),
      dateModified: expect.stringMatching(/Z$/),
      inLanguage: "en",
      mainEntityOfPage: url,
      author,
      publisher: author,
    });
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(await (await page("/en/")).text()).not.toContain('"@type":"Article"');
  });

  test("a home page without categories names its articles in its description", async () => {
    const { add, done, open, page } = await team();
    await open();
    await add("Refunds", "Text");
    await add("Shipping", "Text");
    const description = async () =>
      /<meta name="description" content="(.*?)">/.exec(await (await page("/en/")).text())?.[1];
    expect(await description()).toBe("Refunds, Shipping");
    const category = await done<Center["categories"][number]>("POST", "help-center/categories", {
      name: "Orders",
      locale: "en",
    });
    await add("Track it", "Text", { categoryId: category.id });
    expect(await description()).toBe("Orders");
  });

  test("each page has a picture for its link, and a draft or another team's page has none", async () => {
    const { space, add, done, open, page } = await team();
    const { center } = await open();
    const base = center?.url ?? "";
    const logo = await sharp(await png(256, 256))
      .webp()
      .toBuffer();
    await owner.insert(workspaceLogo).values({ workspaceId: space.id, data: logo });
    const category = await done<Center["categories"][number]>("POST", "help-center/categories", {
      name: "Orders",
      locale: "en",
    });
    const pictureOn = async (path: string) => {
      const html = await (await page(path)).text();
      return /<meta property="og:image" content="(.*?)">/.exec(html)?.[1] ?? "";
    };
    const { url } = await add("Refunds", "Text", { categoryId: category.id });
    const { categories } = await done<Center>("GET", "help-center");
    const shown = [pathOf(url, base), pathOf(categories[0]?.url ?? null, base), "/en/"];
    const pictures = await Promise.all(shown.map(pictureOn));
    expect(new Set(pictures).size).toBe(3);
    for (const picture of pictures) {
      const answer = await page(pathOf(picture, base));
      expect(answer.status, picture).toBe(200);
      expect(answer.headers.get("content-type")).toBe("image/jpeg");
      expect(answer.headers.get("cache-control")).toContain("immutable");
      const { width, height } = await sharp(await answer.arrayBuffer()).metadata();
      expect([width, height]).toEqual([1200, 630]);
    }
    const draft = await add("Secret", "Text", { isPublished: false });
    expect((await page(`/_/share/${draft.id}.jpg`)).status).toBe(404);
    const other = await team();
    await other.open();
    const theirs = await other.add("Theirs", "Text");
    expect((await page(`/_/share/${theirs.id}.jpg`)).status).toBe(404);
    expect((await page("/_/share/fr.jpg")).status).toBe(404);
    // An old version of the address shows the new picture, for a short time.
    const old = await page(`/_/share/${pictures[0]?.split("/").at(-1)?.split(".")[0]}.jpg?v=old`);
    expect(old.headers.get("cache-control")).toBe("public, max-age=300");
  });

  test("a team can hide its help center from search engines", async () => {
    const { open, page } = await team();
    await open({ isIndexed: false });
    expect((await page("/en/")).headers.get("x-robots-tag")).toBe("noindex");
  });

  test("an agent searches and reads over MCP with no login, and gets no draft", async () => {
    const { add, open, page } = await team();
    await open();
    const { url } = await add("Refunds", "Within 30 days.");
    await add("Refund secrets", "Hidden.", { isPublished: false });
    const call = async (method: string, params: unknown) => {
      const answer = await page("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(answer.status).toBe(200);
      return JSON.stringify(await answer.json());
    };
    const tools = await call("tools/list", {});
    for (const name of ["search_articles", "read_article", "list_articles"]) {
      expect(tools).toContain(`"${name}"`);
    }
    const found = await call("tools/call", {
      name: "search_articles",
      arguments: { query: "refund" },
    });
    expect(found).toContain(url);
    expect(found).not.toContain("secrets");
    const read = await call("tools/call", { name: "read_article", arguments: { url } });
    expect(read).toContain("Within 30 days.");
  });
});

describe("what readers tell the team", () => {
  test("a vote counts, and a search with no answer shows up in the list", async () => {
    const { add, open, page, done } = await team();
    await open();
    const { id } = await add("Refunds", "Text");
    const vote = await page("/_/vote", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ article: id, helped: "yes" }).toString(),
    });
    expect(vote.status).toBe(303);
    expect(await done("GET", `articles/${id}`)).toMatchObject({ helped: 1, notHelped: 0 });
    expect(await (await page("/en/search/?q=refund")).text()).toContain("Refunds");
    for (let times = 0; times < 2; times += 1) await page("/en/search/?q=Late%20delivery");
    expect(await done("GET", "help-center/searches")).toMatchObject({
      searches: [{ query: "late delivery", locale: "en", times: 2 }],
    });
  });
});

describe("images", () => {
  test("an uploaded image shows on the page with its size, and only with its own team's key", async () => {
    const { space, boss, base, add, open, page } = await team();
    const other = await team();
    const { center } = await open();
    const answer = await app.request(`${base}/help-center/images`, {
      method: "POST",
      headers: { cookie: boss.cookie, origin: ORIGIN, "content-type": "image/png" },
      body: new Uint8Array(await png(64, 32)),
    });
    expect(answer.status).toBe(201);
    const image = (await answer.json()) as { markdown: string; url: string };
    const { url } = await add("Steps", `![The button](${image.markdown})`);
    const html = await (await page(pathOf(url, center?.url ?? ""))).text();
    expect(html).toContain(`<img src="${image.url}" alt="The button" width="64" height="32"`);
    const path = new URL(image.url).pathname;
    expect((await app.request(path)).status).toBe(200);
    expect((await app.request(path.replace(space.publicKey, other.space.publicKey))).status).toBe(
      404,
    );
  });

  test("an image that leaves its last article stays 7 days, for an editor that still shows it", async () => {
    const { space, boss, base, add, done } = await team();
    const upload = async () => {
      const answer = await app.request(`${base}/help-center/images`, {
        method: "POST",
        headers: { cookie: boss.cookie, origin: ORIGIN, "content-type": "image/png" },
        body: new Uint8Array(await png(8, 8)),
      });
      return ((await answer.json()) as { markdown: string }).markdown;
    };
    const [taken, deleted, forgotten] = [await upload(), await upload(), await upload()];
    const { helpImage } = await import("../db/schema.ts");
    const { id } = await add("Steps", `![a](${taken})`);
    const { id: other } = await add("More", `![b](${deleted})`);
    const age = () =>
      owner
        .update(helpImage)
        .set({ createdAt: new Date(Date.now() - 8 * 86_400_000), checkedAt: new Date() })
        .where(eq(helpImage.workspaceId, space.id));
    const [finder, db] = [database.connect("worker").db, database.connect("app").db];
    const left = async () => {
      await dropAbandonedImages(finder, db);
      const rows = await owner
        .select({ id: helpImage.id })
        .from(helpImage)
        .where(eq(helpImage.workspaceId, space.id));
      return rows.map((row) => `image:${row.id}`).sort();
    };
    await age();
    await done("PATCH", `articles/${id}`, { body: "No image." });
    await done("DELETE", `articles/${other}`);
    expect(await left()).toEqual([taken, deleted, forgotten].sort());
    // A translation that was open all along still shows one.
    await add("Schritte", `![a](${taken})`);
    await age();
    await owner
      .update(helpImage)
      .set({ checkedAt: null })
      .where(eq(helpImage.workspaceId, space.id));
    expect(await left()).toEqual([taken]);
  });

  test("an image of up to 5 MB fits, and a larger one gets a clear answer", async () => {
    const { base, boss } = await team();
    const send = (bytes: Uint8Array<ArrayBuffer>) =>
      app.request(`${base}/help-center/images`, {
        method: "POST",
        headers: { cookie: boss.cookie, origin: ORIGIN, "content-type": "image/png" },
        body: bytes,
      });
    // Noise does not compress, so its PNG is over 2 MB.
    const large = await sharp(randomBytes(1000 * 1000 * 3), {
      raw: { width: 1000, height: 1000, channels: 3 },
    })
      .png()
      .toBuffer();
    expect(large.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    expect((await send(new Uint8Array(large))).status).toBe(201);
    const refused = await send(new Uint8Array(5 * 1024 * 1024 + 1));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ error: { code: "too_large" } });
  });

  test("an image that never got into an article goes after 7 days", async () => {
    const { space, base, boss, add } = await team();
    const send = async () => {
      const answer = await app.request(`${base}/help-center/images`, {
        method: "POST",
        headers: { cookie: boss.cookie, origin: ORIGIN, "content-type": "image/png" },
        body: await png(4, 3),
      });
      return ((await answer.json()) as { markdown: string }).markdown;
    };
    const [shown, abandoned, young] = [await send(), await send(), await send()];
    await add("Refunds", `![Button](${shown})`);
    const weekOld = [shown, abandoned].map((one) => one.replace("image:", ""));
    await owner
      .update(helpImage)
      .set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(inArray(helpImage.id, weekOld));
    const [finder, db] = [database.connect("worker").db, database.connect("app").db];
    await dropAbandonedImages(finder, db);
    const left = await owner
      .select({ id: helpImage.id, checkedAt: helpImage.checkedAt })
      .from(helpImage)
      .where(eq(helpImage.workspaceId, space.id));
    expect(left.map((row) => `image:${row.id}`).sort()).toEqual([shown, young].sort());
    // Looked at once, so the next pass reads no article for it.
    expect(left.find((row) => `image:${row.id}` === shown)?.checkedAt).not.toBeNull();
  });
});

describe("who may do what", () => {
  test("a member reads the settings and changes nothing", async () => {
    const { space, base } = await team();
    const member = await signedInOperator({
      app,
      auth,
      owner,
      workspaceId: space.id,
      role: "member",
    });
    const ask = (method: string, path: string, body?: unknown) =>
      asOperator(app, member.cookie, method, `${base}/help-center${path}`, body);
    expect((await ask("GET", "")).status).toBe(200);
    expect((await ask("GET", "/preview")).status).toBe(200);
    expect((await ask("PATCH", "", { isPublic: true })).status).toBe(403);
    expect((await ask("PATCH", "", { design: { template: "guide" } })).status).toBe(403);
    expect((await ask("POST", "/categories", { name: "A", locale: "en" })).status).toBe(403);
    expect((await ask("POST", "/domain/check")).status).toBe(403);
    expect((await ask("POST", "/old-pages/check")).status).toBe(403);
  });

  test("one team's page, vote and category stay out of another's reach", async () => {
    const mine = await team();
    const other = await team();
    await mine.open();
    await other.open();
    const { id, url } = await mine.add("Refunds", "Text");
    const category = await mine.done<{ id: string }>("POST", "help-center/categories", {
      name: "Billing",
      locale: "en",
    });
    const path = new URL(url ?? "").pathname.replace(mine.slug, other.slug);
    expect((await app.request(path)).status).toBe(404);
    const vote = await other.page("/_/vote", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ article: id, helped: "no" }).toString(),
    });
    expect(vote.status).toBe(404);
    expect((await other.ask("DELETE", `help-center/categories/${category.id}`)).status).toBe(404);
    expect(
      (
        await other.ask("POST", "articles", {
          title: "A",
          body: "B",
          isPublished: true,
          categoryId: category.id,
        })
      ).status,
    ).toBe(404);
  });

  test("the chat works on the team's help center and on no other", async () => {
    const mine = await team(cloud);
    const other = await team(cloud);
    await mine.open();
    await other.open();
    const status = async (origin: string) =>
      (await cloud.request(`/v1/widget/${mine.space.publicKey}/articles`, { headers: { origin } }))
        .status;
    expect(await status(`https://${mine.slug}.${HELP_DOMAIN}`)).toBe(200);
    expect(await status(`https://${other.slug}.${HELP_DOMAIN}`)).toBe(403);
  });
});
