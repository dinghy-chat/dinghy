import { z } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { accepts } from "hono/accepts";
import { contentHash } from "../../../../packages/widget/content-hash.ts";
import type { App } from "../app.ts";
import { listArticles } from "../articles.ts";
import { article, workspaceLogo } from "../db/schema.ts";
import { type Database, readSlowly, type Transaction, withWorkspace } from "../db/tenant.ts";
import type { ImportHttp } from "../imports/source.ts";
import type { ImageUrls } from "../public-images.ts";
import type { RateLimit } from "../rate-limit.ts";
import { VERSIONED_CACHE } from "../static-files.ts";
import { homeNamedBy, homePath, Locale, normalPath, pathInside } from "./addresses.ts";
import {
  type HelpCenter,
  type HelpDns,
  type HelpHosts,
  helpCenterAt,
  mayHaveCertificate,
  slugInHost,
} from "./center.ts";
import {
  type ArticlePage,
  addVote,
  allArticles,
  type Frame,
  findPage,
  imagesOf,
  noteMiss,
  readArticlePage,
  readFrame,
  type ShownCollection,
  shownCollections,
} from "./content.ts";
import { readDesign } from "./design.ts";
import { articleMarkdown } from "./markdown.ts";
import { registerHelpMcp } from "./mcp.ts";
import { closedPage, pageHtml, pagePolicy, type Shell, type Site } from "./page-html.ts";
import { searchMain } from "./page-main.ts";
import {
  articleShell,
  collectionShell,
  homeShell,
  missingShell,
  PAGE_FILES,
  shareTitle,
  sideOf,
  siteOf,
} from "./pages.ts";
import { drawShare, shareOf, shareVersion } from "./share.ts";
import { siteText } from "./text.ts";

/** A page a minute old is fresh enough, and a crawler then costs few reads. */
const PAGE_CACHE = "public, max-age=60, stale-while-revalidate=600";
const PAGES_PER_MINUTE = 300;
const SEARCHES_PER_MINUTE = 40;
const VOTES_PER_MINUTE = 10;
const PICTURES_PER_MINUTE = 60;
/** Certificate questions for one domain. Each may ask DNS. */
const CERTIFICATES_PER_MINUTE = 10;
const QUERY_MAX = 200;
/** Search results on one page. */
const FOUND_MAX = 20;
const HTML_TYPE = "text/html; charset=utf-8";
const MARKDOWN_TYPE = "text/markdown; charset=utf-8";
const TEXT_TYPE = "text/plain; charset=utf-8";

/** Agents that ask for Markdown get it at the page's own address. */
const wantsMarkdown = (c: Context) =>
  accepts(c, {
    header: "Accept",
    supports: ["text/html", "text/markdown"],
    default: "text/html",
  }) === "text/markdown";

const FONT_PATH = /\.woff2$/;
/** One of the pages' own files, or null when there is none with this name. */
function answerFile(c: Context, name: string): Response | null {
  const known = PAGE_FILES.get(name);
  if (known === undefined) return null;
  const isForGood = FONT_PATH.test(name) || c.req.query("v") === known.hash;
  return c.body(new Uint8Array(known.contents), 200, {
    "content-type": known.type,
    "cache-control": isForGood ? VERSIONED_CACHE : "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
}

/** Answers the token of the help center that a domain shows, which its TXT record holds too. */
const TOKEN_PATH = "/_/domain";
/** Whether the team's domain shows this help center now, with a certificate that browsers take. */
export const isLiveAt = (
  http: ImportHttp,
  { hostname, hostnameToken }: Pick<HelpCenter, "hostname" | "hostnameToken">,
): Promise<boolean> =>
  http.page(`https://${hostname}${TOKEN_PATH}`).then(
    // A domain that forwards to the right one is not the right one.
    ({ url, text }) => new URL(url).hostname === hostname && text === hostnameToken,
    () => false,
  );

/** Where the server's own address has the pages' files. No help center can have this name. */
export const PREVIEW_FILES = "/help/_/";

export interface HelpSiteOptions {
  db: Database;
  hosts: HelpHosts;
  dns: HelpDns;
  rateLimit: RateLimit;
  urls: ImageUrls;
  uploadsOrigin: string | undefined;
}

/** How a request reached a help center. */
interface Reached {
  workspaceId: string;
  folderUrl: string | null;
  /** What comes before every path on this host, such as `/help/acme`, or nothing. */
  prefix: string;
  /** On the team's own domain. */
  isOwnDomain: boolean;
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Brackets would end a link's text early. */
const linkText = (text: string) => text.replace(/[[\]\\]/g, "\\$&").replace(/\s+/g, " ");

export function registerHelpSite(app: App, options: HelpSiteOptions): void {
  const { db, hosts, dns, rateLimit, urls, uploadsOrigin } = options;
  const publicHost = new URL(hosts.publicUrl);
  const ownHosts = new Set([
    publicHost.hostname,
    "localhost",
    ...(uploadsOrigin === undefined ? [] : [new URL(uploadsOrigin).hostname]),
  ]);
  const mcp = registerHelpMcp({ db, hosts, urls });

  const siteAt = (frame: Frame, { prefix }: Reached): Site => {
    // A folder on the team's site shows these pages at its own address, so links name it in full.
    const before = frame.center.folderUrl ?? prefix;
    return siteOf(options, frame, readDesign(frame.center.design), (path) => before + path);
  };

  const show = async (
    c: Context,
    site: Site,
    shell: Shell,
    { status = 200, frames = [] as string[], cache = PAGE_CACHE } = {},
  ) => {
    const body = await pageHtml(site, shell);
    const etag = `"${contentHash(new TextEncoder().encode(body))}"`;
    const headers = {
      etag,
      "cache-control": cache,
      vary: "Accept",
      "content-security-policy": pagePolicy(site, frames, uploadsOrigin),
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      ...(!site.isSearchable && { "x-robots-tag": "noindex" }),
    };
    if (status === 200 && c.req.header("if-none-match") === etag) {
      return c.body(null, 304, headers);
    }
    return c.body(body, status as 200, { ...headers, "content-type": HTML_TYPE });
  };

  const forward = (c: Context, to: string) => {
    c.header("cache-control", "public, max-age=300");
    return c.redirect(to, 301);
  };

  const plain = (c: Context, body: string, type: string, link?: string) =>
    c.body(body, 200, {
      "content-type": type,
      "cache-control": PAGE_CACHE,
      "x-content-type-options": "nosniff",
      // The page itself is what search engines keep.
      "x-robots-tag": "noindex",
      ...(link !== undefined && { link: `<${link}>; rel="canonical"` }),
    });

  /** Markdown at the address of a page. A cache that ignores `Vary` must not give it to a browser. */
  const inPlaceOfPage = (c: Context, body: string, url: string) => {
    const answer = plain(c, body, MARKDOWN_TYPE, url);
    answer.headers.set("cache-control", "private, max-age=60");
    answer.headers.set("vary", "Accept");
    return answer;
  };

  /** The list of every article for agents, as llmstxt.org describes it. */
  const llmsText = async (tx: Transaction, site: Site, locale: string) => {
    const { center, locales } = site.frame;
    const collections = await shownCollections(tx, center.workspaceId, locale);
    const articles = await allArticles(tx, center.workspaceId, locale);
    const lines = (collectionId: string | null) =>
      articles
        .filter((one) => one.collectionId === collectionId)
        .map(
          (one) =>
            `- [${linkText(one.title)}](${site.base}${one.path.replace(/\/$/, "")}.md)${one.description === "" ? "" : `: ${one.description.replace(/\s+/g, " ")}`}`,
        );
    const known = new Set<string | null>(collections.map((one) => one.id));
    const loose = articles.filter((one) => !known.has(one.collectionId));
    const parts = [
      `# ${center.name}`,
      `Every article is also at its address with \`.md\` at the end. Search and read them over MCP at ${site.base}/mcp, with no login.`,
      ...(loose.length > 0
        ? [
            `## ${siteText(locale).articles}`,
            [...new Set(loose.map((one) => one.collectionId))].flatMap(lines).join("\n"),
          ]
        : []),
      ...collections.flatMap((one) =>
        one.articles === 0 ? [] : [`## ${one.name}`, lines(one.id).join("\n")],
      ),
      ...(locales.length > 1
        ? [
            "## Languages",
            locales.map((one) => `- [${one}](${site.base}/${one}/llms.txt)`).join("\n"),
          ]
        : []),
    ];
    return `${parts.join("\n\n")}\n`;
  };

  const sitemap = async (tx: Transaction, site: Site) => {
    const { center, locales } = site.frame;
    const articles = await allArticles(tx, center.workspaceId);
    const collections: ShownCollection[] = [];
    for (const locale of locales) {
      collections.push(...(await shownCollections(tx, center.workspaceId, locale)));
    }
    const entries = [
      ...locales.map((locale) => ({ path: homePath(locale), updatedAt: null })),
      ...collections.map(({ path }) => ({ path, updatedAt: null })),
      ...articles,
    ];
    const urlsXml = entries.map(
      ({ path, updatedAt }) =>
        `<url><loc>${escapeXml(site.base + path)}</loc>${updatedAt === null ? "" : `<lastmod>${updatedAt.toISOString()}</lastmod>`}</url>`,
    );
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlsXml.join("\n")}\n</urlset>\n`;
  };

  const limited = async (c: Context, name: string, max: number) => {
    const wait = await rateLimit.hit(name, c.get("clientIp"), max, 60);
    if (wait === null) return null;
    return c.text("Too many requests. Try again later.", 429, { "retry-after": String(wait) });
  };

  const vote = async (c: Context, reached: Reached) => {
    const refused = await limited(c, "help-vote", VOTES_PER_MINUTE);
    if (refused !== null) return refused;
    const { workspaceId } = reached;
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const parsed = z.object({ article: z.uuid(), helped: z.enum(["yes", "no"]) }).safeParse(form);
    if (!parsed.success) return c.text("The request is not valid.", 400);
    const { article: articleId, helped } = parsed.data;
    const to = await withWorkspace(db, workspaceId, async (tx) => {
      const frame = await readFrame(tx, workspaceId);
      if (frame === null || frame.access !== "active") return null;
      const page = await readArticlePage(tx, workspaceId, eq(article.id, articleId));
      if (page === null) return null;
      await addVote(tx, workspaceId, articleId, helped === "yes");
      return siteAt(frame, reached).link(page.path);
    });
    return to === null ? c.notFound() : c.redirect(`${to}?thanks=1#after`, 303);
  };

  const search = async (c: Context, reached: Reached, locale: string) => {
    const refused = await limited(c, "help-search", SEARCHES_PER_MINUTE);
    if (refused !== null) return refused;
    const { workspaceId } = reached;
    const query = (c.req.query("q") ?? "").replaceAll("\0", "").trim().slice(0, QUERY_MAX);
    const found = await readSlowly(db, workspaceId, async (tx) => {
      const frame = await readFrame(tx, workspaceId);
      if (frame === null || !frame.locales.includes(locale)) return null;
      const rows =
        query === ""
          ? []
          : await listArticles(tx, workspaceId, {
              q: query,
              publishedOnly: true,
              locale,
              max: FOUND_MAX,
            });
      const site = siteAt(frame, reached);
      return { frame, rows, site, side: await sideOf(tx, site, locale) };
    });
    if (found === null) return c.notFound();
    const { site, side } = found;
    if (query === "") return c.redirect(site.link(homePath(locale)), 302);
    if (found.rows.length === 0 && found.frame.access === "active") {
      await withWorkspace(db, workspaceId, (tx) => noteMiss(tx, workspaceId, locale, query));
    }
    const articles = found.rows.flatMap(({ path, categoryId, ...row }) =>
      path === null ? [] : [{ ...row, path, collectionId: categoryId }],
    );
    return show(
      c,
      site,
      {
        locale,
        title: siteText(locale).search,
        path: null,
        query,
        side,
        main: searchMain(site, locale, query, articles),
      },
      { cache: "no-store" },
    );
  };

  /** The picture that shows with a page's link. */
  const picture = async (c: Context, reached: Reached, id: string) => {
    const refused = await limited(c, "help-share", PICTURES_PER_MINUTE);
    if (refused !== null) return refused;
    const { workspaceId } = reached;
    const found = await readSlowly(db, workspaceId, async (tx) => {
      const frame = await readFrame(tx, workspaceId);
      if (frame === null || (frame.access !== "active" && frame.access !== "read_only"))
        return null;
      const site = siteAt(frame, reached);
      const title = await shareTitle(tx, site, id);
      const share = title === null ? null : shareOf(frame, site.design, { id, title });
      if (share === null) return null;
      const [logo] = await tx
        .select({ data: workspaceLogo.data })
        .from(workspaceLogo)
        .where(eq(workspaceLogo.workspaceId, workspaceId));
      return { share, logo: logo?.data ?? null };
    });
    if (found === null) return c.text("Not found", 404);
    const drawn = await drawShare(found.share, found.logo);
    if (drawn === null) return c.text("Busy. Try again later.", 503, { "retry-after": "10" });
    const isForGood = c.req.query("v") === shareVersion(found.share);
    return c.body(new Uint8Array(drawn), 200, {
      "content-type": "image/jpeg",
      "cache-control": isForGood ? VERSIONED_CACHE : "public, max-age=300",
      "x-content-type-options": "nosniff",
    });
  };

  /** Answers one request to a help center. `rawPath` has no prefix. */
  const answer = async (c: Context, reached: Reached, rawPath: string): Promise<Response> => {
    const { workspaceId, folderUrl } = reached;
    const asked = pathInside(folderUrl, rawPath, (name) => Locale.safeParse(name).success);
    const file = asked.startsWith("/_/") ? answerFile(c, asked.slice("/_/".length)) : null;
    if (file !== null) return file;
    const { method } = c.req;
    if (asked === "/mcp" || asked === "/mcp/") {
      return (await limited(c, "help-mcp", PAGES_PER_MINUTE)) ?? mcp(c, workspaceId);
    }
    // The team's site may add a slash at the end, and a form's POST does not survive a forward.
    if (method === "POST" && /^\/_\/vote\/?$/.test(asked)) return vote(c, reached);
    if (method !== "GET" && method !== "HEAD") {
      return c.text("Method not allowed", 405, { allow: "GET, HEAD" });
    }
    const shared = /^\/_\/share\/([a-z0-9-]+)\.jpg$/.exec(asked)?.[1];
    if (shared !== undefined) return picture(c, reached, shared);
    const refused = await limited(c, "help", PAGES_PER_MINUTE);
    if (refused !== null) return refused;
    const searched = /^\/([a-z0-9-]+)\/search\/?$/.exec(asked)?.[1];
    if (searched !== undefined) return search(c, reached, searched);

    return readSlowly(db, workspaceId, async (tx): Promise<Response> => {
      const frame = await readFrame(tx, workspaceId);
      if (frame === null) return c.text("Not found", 404);
      const { center, locales } = frame;
      if (frame.access !== "active" && frame.access !== "read_only") {
        return c.body(String(await closedPage(center.defaultLocale)), 503, {
          "content-type": HTML_TYPE,
          "retry-after": "86400",
          "cache-control": "no-store",
        });
      }
      const site = siteAt(frame, reached);
      const path = normalPath(pathInside(folderUrl, rawPath, (name) => locales.includes(name)));
      // Every page has one address: the team's own domain, once it has one.
      const hasOwnDomain = center.folderUrl === null && center.hostnameVerifiedAt !== null;
      if (hasOwnDomain && !reached.isOwnDomain) {
        return forward(c, site.base + (path ?? "/") + new URL(c.req.url).search);
      }
      if (asked === TOKEN_PATH && center.hostnameToken !== null) {
        return c.body(center.hostnameToken, 200, {
          "content-type": TEXT_TYPE,
          "cache-control": "no-store",
        });
      }
      const missing = async (locale = center.defaultLocale) =>
        show(c, site, await missingShell(tx, site, locale), {
          status: 404,
          cache: "public, max-age=30",
        });
      if (path === null) return missing();
      if (path === "/") return forward(c, site.link(homePath(center.defaultLocale)));
      if (path === "/robots.txt") {
        return c.body(`User-agent: *\nAllow: /\n\nSitemap: ${site.base}/sitemap.xml\n`, 200, {
          "content-type": TEXT_TYPE,
          "cache-control": PAGE_CACHE,
        });
      }
      if (path === "/sitemap.xml") {
        return c.body(await sitemap(tx, site), 200, {
          "content-type": "application/xml; charset=utf-8",
          "cache-control": PAGE_CACHE,
        });
      }
      const llms = /^(?:\/([a-z0-9-]+))?\/llms\.txt$/.exec(path);
      if (llms !== null) {
        const locale = llms[1] ?? center.defaultLocale;
        return locales.includes(locale)
          ? plain(c, await llmsText(tx, site, locale), TEXT_TYPE)
          : missing();
      }
      // A site that passes its folder on may drop the last slash, or add one. A forward to the right
      // spelling would come back the same way and never end.
      const isHere = (to: string) =>
        to === path ||
        (center.folderUrl !== null && to.replace(/\/$/, "") === path.replace(/\/$/, ""));
      const home = homeNamedBy(path);
      if (home !== null && locales.includes(home)) {
        if (!isHere(homePath(home))) return forward(c, site.link(homePath(home)));
        return wantsMarkdown(c)
          ? inPlaceOfPage(c, await llmsText(tx, site, home), site.base + homePath(home))
          : show(c, site, await homeShell(tx, site, urls, home));
      }
      const markdownOf = async (page: ArticlePage) =>
        articleMarkdown(
          page,
          site.base,
          await imagesOf(tx, workspaceId, page.body, (id) => urls.article(frame.publicKey, id)),
        );
      const languageIn = path.split("/").find((part) => locales.includes(part.toLowerCase()));
      if (path.endsWith(".md")) {
        const without = path.slice(0, -".md".length);
        // The page's address ends with a slash, or does not when it comes from Zendesk or Intercom.
        const pages = [
          await findPage(tx, workspaceId, `${without}/`, center.defaultLocale),
          await findPage(tx, workspaceId, without, center.defaultLocale),
        ];
        const found =
          pages.find((one) => one?.kind === "article") ??
          pages.find((one) => one?.kind === "redirect" && one.to.startsWith("/"));
        if (found?.kind === "redirect") {
          return forward(c, site.link(`${found.to.replace(/\/$/, "")}.md`));
        }
        if (found?.kind === "article") {
          return plain(
            c,
            await markdownOf(found.article),
            MARKDOWN_TYPE,
            site.base + found.article.path,
          );
        }
        return missing(languageIn);
      }
      let found = await findPage(tx, workspaceId, path, center.defaultLocale);
      if (found?.kind === "redirect" && isHere(found.to)) {
        found = await findPage(tx, workspaceId, found.to, center.defaultLocale);
      }
      if (found === null) return missing(languageIn);
      if (found.kind === "redirect") {
        return forward(c, found.to.startsWith("/") ? site.link(found.to) : found.to);
      }
      if (found.kind === "collection") {
        const shell = await collectionShell(tx, site, found);
        return shell === null ? missing(found.locale) : show(c, site, shell);
      }
      if (wantsMarkdown(c)) {
        const url = site.base + found.article.path;
        return inPlaceOfPage(c, await markdownOf(found.article), url);
      }
      const { shell, frames } = await articleShell(
        tx,
        site,
        urls,
        found.article,
        c.req.query("thanks") === "1",
      );
      return show(c, site, shell, { frames });
    });
  };

  /** Any host but the server's own can be a help center's. */
  app.use(async (c, next) => {
    const url = new URL(c.req.url);
    const { hostname } = url;
    if (ownHosts.has(hostname)) return next();
    const slug = slugInHost(hosts, hostname);
    const found = await helpCenterAt(db, slug === null ? { hostname } : { slug });
    if (found !== null) {
      return answer(c, { ...found, prefix: "", isOwnDomain: slug === null }, url.pathname);
    }
    // With a help domain, every public name that points here is a help center's. A name with no dot,
    // and an address, are this server's own network.
    const isPublicName = /\.[a-z][a-z0-9-]*$/i.test(hostname);
    if (hosts.domain !== undefined && isPublicName) return c.text("Not found", 404);
    return next();
  });

  // The pages' files for the preview of a design, which the operator app shows.
  app.get(`${PREVIEW_FILES}:name`, (c) => answerFile(c, c.req.param("name")) ?? c.notFound());

  // The address every help center has without a domain.
  app.all("/help/:slug{[a-z0-9-]+}", (c) => c.redirect(`/help/${c.req.param("slug")}/`, 301));
  app.all("/help/:slug{[a-z0-9-]+}/*", async (c) => {
    const slug = c.req.param("slug");
    const found = await helpCenterAt(db, { slug });
    if (found === null) return c.text("Not found", 404);
    const prefix = `/help/${slug}`;
    const path = new URL(c.req.url).pathname.slice(prefix.length);
    return answer(c, { ...found, prefix, isOwnDomain: false }, path);
  });

  // For the proxy, which asks before it gets a certificate for a domain that someone points here.
  app.get("/v1/help/tls-check", async (c) => {
    const domain = (c.req.query("domain") ?? "").toLowerCase();
    if (ownHosts.has(domain)) return c.text("ok");
    if (domain.length > 253 || !/^[a-z0-9.-]+$/.test(domain)) return c.text("no", 400);
    const wait = await rateLimit.hit("help-tls", domain, CERTIFICATES_PER_MINUTE, 60);
    if (wait !== null) return c.text("no", 429, { "retry-after": String(wait) });
    return (await mayHaveCertificate(db, dns, hosts, domain)) ? c.text("ok") : c.text("no", 404);
  });
}
