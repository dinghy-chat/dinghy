import type { Document, Element } from "domhandler";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { articleHtml, parseArticle } from "../../../../packages/widget/src/article-markdown.ts";
import { type HelpPageProblem, helpCenter, helpOldPage } from "../db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../db/tenant.ts";
import { createImportHttp, type Transport } from "../imports/http.ts";
import { type ImportHttp, RetryLater, SourceError } from "../imports/source.ts";
import { homeNamedBy, normalPath, pageNamedBy } from "./addresses.ts";
import { type HelpCenter, readCenter } from "./center.ts";
import { type ArticlePage, findPage, localesOf, shownCollections } from "./content.ts";
import {
  elementsIn,
  findElement,
  hasClass,
  missingWords,
  readHtml,
  sameWords,
  textOf,
  words,
} from "./html.ts";

// Opens each address of the old help center and compares it with the page here, so a team sees what
// is missing before it moves its domain.

const WORKSPACES_PER_STEP = 3;
const PAGES_PER_STEP = 10;
/** Requests to one old help center at a time. */
const PAGES_AT_ONCE = 3;
/** A page that no answer came for is tried again after this. `help_pages_due` has the same time. */
const RETRY_AFTER = sql`now() - interval '10 minutes'`;
/** Old and new pages never have the very same words: a tool adds a caption or a button of its own. */
const MISSING_WORDS_SHARE = 0.05;
const MISSING_WORDS_MIN = 5;
/** Forwards of one address that are followed here. */
const FORWARDS_MAX = 5;
/** Links of one old article that are followed here. */
const LINKS_MAX = 100;

/** Whether more than a few words of `old` are not in `now`. */
function lacksWords(old: string, now: string): boolean {
  const { missing, total } = missingWords(old, now);
  return missing >= MISSING_WORDS_MIN && missing > total * MISSING_WORDS_SHARE;
}

/** The article's own part of an old page: Crisp's, then Zendesk's, then any page's. */
const contentOf = (page: Document): Document | Element =>
  findElement(page, (one) => one.attribs.role === "article") ??
  findElement(page, (one) => hasClass(one, "article-body")) ??
  findElement(page, (one) => one.name === "article") ??
  findElement(page, (one) => one.name === "main") ??
  findElement(page, (one) => one.name === "body") ??
  page;

const language = (locale: string) => locale.toLowerCase().split(/[-_]/)[0];
const isHeading = (element: Element) => /^h[1-6]$/.test(element.name);

/** What differs between an old article and the one here. `links` has its links to other pages. */
function compareArticle(html: string, article: ArticlePage) {
  const page = readHtml(html);
  const old = contentOf(page);
  const now = readHtml(
    articleHtml(
      parseArticle(article.body, {
        link: (href) => href,
        image: (src) => ({ src }),
      }),
    ),
  );
  const problems: HelpPageProblem[] = [];
  const title = findElement(page, (one) => one.name === "h1");
  if (title !== undefined && !sameWords(textOf(title), article.title)) problems.push("title");
  const lang = findElement(page, (one) => one.name === "html")?.attribs.lang;
  if (lang && language(lang) !== language(article.locale)) problems.push("language");

  const headings = new Set(
    [...elementsIn(now)].filter(isHeading).map((one) => words(textOf(one)).join(" ")),
  );
  const isMissing = (one: Element) => {
    const text = words(textOf(one)).join(" ");
    return text !== "" && !headings.has(text) && !sameWords(text, article.title);
  };
  if ([...elementsIn(old)].some((one) => isHeading(one) && isMissing(one))) {
    problems.push("headings");
  }
  if (lacksWords(textOf(old), `${article.title} ${article.description} ${textOf(now)}`)) {
    problems.push("text");
  }
  const imagesIn = (root: Document | Element) =>
    [...elementsIn(root)].filter((one) => one.name === "img");
  const images = imagesIn(now);
  // One that is still at its old address goes away with the old account.
  const isStored = images.every((one) => one.attribs.src?.startsWith("image:"));
  if (images.length < imagesIn(old).length || !isStored) problems.push("images");

  const links = [...elementsIn(old)].flatMap((one) =>
    one.name === "a" && one.attribs.href ? [one.attribs.href] : [],
  );
  return { problems, links };
}

/** The page here at an old address. */
interface PageHere {
  /** Null for one with no words to compare, such as a category. */
  article: ArticlePage | null;
  /** The address it forwards to, for one that came over as a forward. */
  to: string | null;
}

/** The page here at an old address, or null for none. */
async function pageAt(
  tx: Transaction,
  center: HelpCenter,
  locales: string[],
  path: string,
): Promise<PageHere | null> {
  const home = homeNamedBy(path);
  if (path === "/" || (home !== null && locales.includes(home))) return { article: null, to: null };
  let to: string | null = null;
  let found = await findPage(tx, center.workspaceId, path, center.defaultLocale);
  for (let forwards = 0; found?.kind === "redirect" && forwards < FORWARDS_MAX; forwards += 1) {
    to = found.to;
    // A page of another site has nothing here to compare.
    if (!to.startsWith("/")) return { article: null, to };
    found = await findPage(tx, center.workspaceId, to, center.defaultLocale);
  }
  if (found === null || found.kind === "redirect") return null;
  if (found.kind === "collection") {
    // One with no published article has no page.
    const { id, locale } = found;
    const shown = await shownCollections(tx, center.workspaceId, locale);
    if (!shown.some((one) => one.id === id)) return null;
  }
  return { article: found.kind === "article" ? found.article : null, to };
}

async function checkPage(
  db: Database,
  http: ImportHttp,
  center: HelpCenter,
  locales: string[],
  path: string,
): Promise<HelpPageProblem[]> {
  const { workspaceId, formerOrigin, hostname } = center;
  const start = formerOrigin ?? (hostname === null ? null : `https://${hostname}`);
  if (start === null) return ["unreachable"];
  let old: { url: string; text: string };
  try {
    old = await http.page(start + path);
  } catch (error) {
    if (error instanceof SourceError) return ["unreachable"];
    throw error;
  }
  const problems: HelpPageProblem[] = [];
  const ended = new URL(old.url);

  return withWorkspace(db, workspaceId, async (tx) => {
    const here = await pageAt(tx, center, locales, path);
    if (formerOrigin !== null && hostname !== null) {
      const endedPath = normalPath(ended.pathname);
      // A forward to the home page loses the page as much as none does.
      const isSamePage = endedPath !== null && (endedPath === path || endedPath === here?.to);
      if (ended.hostname !== hostname || !isSamePage) problems.push("not_forwarded");
    }
    if (here === null) return [...problems, "missing"];
    if (here.article === null) {
      const isLost = here.to === null && pageNamedBy(path)?.kind === "article";
      return isLost ? [...problems, "address"] : problems;
    }
    const { problems: differences, links } = compareArticle(old.text, here.article);
    problems.push(...differences);
    const base = new URL(start);
    const folder = base.pathname.replace(/\/$/, "");
    const linked = new Set(
      links.flatMap((href) => {
        const url = URL.canParse(href, old.url) ? new URL(href, old.url) : null;
        if (url === null || (url.origin !== base.origin && url.origin !== ended.origin)) return [];
        const local = url.pathname.startsWith(`${folder}/`)
          ? url.pathname.slice(folder.length)
          : url.pathname;
        const normal = normalPath(local);
        // Only a link to a page of the help center. A file has an address of its own.
        return normal !== null && pageNamedBy(normal) !== null ? [normal] : [];
      }),
    );
    for (const to of [...linked].slice(0, LINKS_MAX)) {
      if ((await pageAt(tx, center, locales, to)) === null) {
        problems.push("links");
        break;
      }
    }
    return problems;
  });
}

/** Takes a few addresses that nobody checked, and marks when, so no other worker takes them. */
const claimPages = (tx: Transaction, workspaceId: string) =>
  tx
    .update(helpOldPage)
    .set({ checkedAt: sql`now()` })
    .where(
      and(
        eq(helpOldPage.workspaceId, workspaceId),
        sql`${helpOldPage.path} in (${tx
          .select({ path: helpOldPage.path })
          .from(helpOldPage)
          .where(
            and(
              eq(helpOldPage.workspaceId, workspaceId),
              isNull(helpOldPage.problems),
              or(isNull(helpOldPage.checkedAt), lt(helpOldPage.checkedAt, RETRY_AFTER)),
            ),
          )
          .orderBy(helpOldPage.path)
          .limit(PAGES_PER_STEP)
          .for("update", { skipLocked: true })})`,
      ),
    )
    .returning({ path: helpOldPage.path });

async function checkWorkspace(db: Database, http: ImportHttp, workspaceId: string) {
  const claimed = await withWorkspace(db, workspaceId, async (tx) => {
    const center = await readCenter(tx, workspaceId);
    const pages = await claimPages(tx, workspaceId);
    return center === null ? null : { center, pages, locales: await localesOf(tx, center) };
  });
  if (claimed === null) return;
  const { center, pages, locales } = claimed;
  const waiting = pages.map((page) => page.path);
  const work = async () => {
    for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
      try {
        const problems = await checkPage(db, http, center, locales, path);
        await withWorkspace(db, workspaceId, async (tx) => {
          // A change of the domain has every page checked again, so what this one saw is void. The
          // lock waits for such a change to end.
          const [now] = await tx
            .select({ hostname: helpCenter.hostname, formerOrigin: helpCenter.formerOrigin })
            .from(helpCenter)
            .where(eq(helpCenter.workspaceId, workspaceId))
            .for("share");
          if (now?.hostname !== center.hostname || now.formerOrigin !== center.formerOrigin) return;
          await tx
            .update(helpOldPage)
            .set({ problems })
            .where(and(eq(helpOldPage.workspaceId, workspaceId), eq(helpOldPage.path, path)));
        });
      } catch (error) {
        // The old help center asked to wait. These come again after RETRY_AFTER.
        if (error instanceof RetryLater) return;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: PAGES_AT_ONCE }, work));
}

/** Checks the next old addresses of a few workspaces. True when it found any. */
export async function checkOldPages(
  finder: Database,
  db: Database,
  transport: Transport | undefined,
): Promise<boolean> {
  const due = await finder.execute<{ workspace_id: string }>(
    sql`select workspace_id from help_pages_due(${WORKSPACES_PER_STEP})`,
  );
  const http = createImportHttp({ api: null, transport });
  await Promise.all(due.rows.map((row) => checkWorkspace(db, http, row.workspace_id)));
  return due.rows.length > 0;
}
