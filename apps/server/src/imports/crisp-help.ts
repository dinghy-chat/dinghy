import { z } from "@hono/zod-openapi";
import { isToolHost, slugOf } from "../help/addresses.ts";
import { type Imported, type ImportHttp, SourceError, type SourcePage } from "./source.ts";

/** Reads a path of the website's API, and checks the shape of its data. */
type Read = <T extends z.ZodType>(path: string, schema: T) => Promise<z.infer<T>>;

/** The kinds of pages in Crisp. Each has a tree of its own in each language. */
const TYPES = ["articles", "guides", "references", "news"] as const;
type Type = (typeof TYPES)[number];

/** Articles read in one step. Each takes 3 or 4 requests, and may bring images. */
const FILES_PER_STEP = 5;
/** A help center this deep has a folder in itself. */
const FOLDERS_DEEP_MAX = 6;

const Identity = z.object({ name: z.string().nullish(), url: z.string() });
const Count = z.object({ entries: z.number() }).nullish();
const HelpLocale = z.object({
  locale: z.string(),
  statistics: z
    .object({ articles: Count, guides: Count, references: Count, news: Count })
    .partial()
    .nullish(),
});
const Settings = z.object({
  localization: z.object({ writing_locale: z.string().nullish() }).nullish(),
  behavior: z.object({ forbid_indexing: z.boolean().nullish() }).nullish(),
  access: z.object({ restrict_mode: z.string().nullish() }).nullish(),
});
const Entry = z.object({
  type: z.enum(["file", "directory"]),
  slug: z.string(),
  title: z.string().nullish(),
});
const State = z.object({ published: z.boolean().nullish(), hidden: z.boolean().nullish() });
const Metadata = z.object({
  title: z.string().nullish(),
  description: z.string().nullish(),
  state: State.nullish(),
  updated_at: z.number().nullish(),
});
const Content = z.object({ content: z.string().nullish() });
const PageOf = z.object({ url: z.string().nullish() });
const Alternates = z.record(z.string(), z.string().nullable());
const Redirection = z.object({ path: z.string(), target: z.string() });

export const HelpAt = z.object({
  stage: z.literal("help"),
  /** The public address, for the category pages that only the sitemap names. */
  url: z.string(),
  /** The trees left to read, such as `en/articles`. The first is being read. */
  trees: z.array(z.string()),
  /** More than one language, so a page may have translations. */
  hasTranslations: z.boolean(),
  /** Readers need a password or an account, so each article comes in as a draft. */
  isRestricted: z.boolean(),
  /** The folders of the tree left to list. The first is being listed, and "" is its root. */
  folders: z.array(z.string()),
  listPage: z.number().int().min(1),
  /** The files of the current list left to read. */
  files: z.array(z.string()),
  /** The place of the next entry, so the pages keep Crisp's order. */
  position: z.number().int().min(0),
  /** The page of redirections, once every tree is read. */
  redirects: z.number().int().min(1),
});
type HelpAt = z.infer<typeof HelpAt>;

/** What a request that Crisp may refuse for this one page answers, or `none`. */
async function optional<T>(request: Promise<T>, none: T, statuses = [400, 404, 421]): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof SourceError && statuses.includes(error.status ?? 0)) return none;
    throw error;
  }
}

/** A list that Crisp pages by number, from its first page to its first empty one. */
async function allPages<T extends z.ZodType>(read: Read, path: string, schema: T) {
  const rows: z.infer<T>[] = [];
  for (let page = 1; page <= 50; page += 1) {
    const found = await read(`${path}/${page}`, z.array(schema));
    if (found.length === 0) break;
    rows.push(...found);
  }
  return rows;
}

/** Whether not everyone can read it, which is also what an answer without the setting means here. */
const isRestrictedBy = (settings: z.infer<typeof Settings> | null) =>
  settings === null || (settings.access?.restrict_mode ?? "none") !== "none";

const originOf = (url: string) => new URL(url).origin;
const isCrispAddress = (url: string) => isToolHost(new URL(url).hostname);
/** Not on the plan, not allowed for this token, or never set up. */
const NO_HELP_CENTER = [402, 403, 404];

/** The website's help center for Check, or null when it has none that the token can read. */
export async function checkCrispHelp(read: Read) {
  const identity = await optional(read("/helpdesk", Identity), null, NO_HELP_CENTER);
  if (identity === null) return null;
  const locales = await optional(
    allPages(read, "/helpdesk/locales", HelpLocale),
    null,
    NO_HELP_CENTER,
  );
  const settings = await optional(read("/helpdesk/settings", Settings), null, NO_HELP_CENTER);
  // Without the languages, no article can come.
  if (locales === null) return null;
  return {
    articles: locales
      .flatMap((one) => TYPES.map((type) => one.statistics?.[type]?.entries ?? 0))
      .reduce((sum, count) => sum + count, 0),
    helpCenter: {
      url: originOf(identity.url),
      isToolAddress: isCrispAddress(identity.url),
      isRestricted: isRestrictedBy(settings),
    },
  };
}

const EMBEDS: Record<string, (id: string) => string> = {
  youtube: (id) => `https://www.youtube.com/watch?v=${id}`,
  vimeo: (id) => `https://vimeo.com/${id}`,
  dailymotion: (id) => `https://www.dailymotion.com/video/${id}`,
  frame: (url) => url,
};

/**
 * Crisp's own marks as the Markdown that Dinghy reads: a video or a frame becomes a link, which a
 * page shows as a video when it knows the site, and colored text loses its color. The rest is the
 * same in both. Code stays as it is.
 */
function crispMarkdown(content: string): string {
  return content
    .split(/(^```[\s\S]*?^```[^\n]*$|`[^`\n]+`)/m)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(
              /\$\{(youtube|vimeo|dailymotion|frame)\}\[([^\]]*)\]\(([^)\s]+)\)/g,
              (whole, kind: string, label: string, id: string) => {
                const url = EMBEDS[kind]?.(id);
                return url === undefined ? whole : `[${label.trim() || "Video"}](${url})`;
              },
            )
            .replace(/\$\{color\}\[[^\]]*\]\(((?:[^()]|\([^()]*\))*)\)/g, "$1")
            // The size of an image, in the quotes that Markdown wants.
            .replace(
              /(!\[[^\]]*\]\([^)\s]+)\s+=(\d*|auto)x(\d*|auto)\)/g,
              (_, image, wide, high) => {
                return `${image} "=${wide || "auto"}x${high || "auto"}")`;
              },
            ),
    )
    .join("");
}

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const codeIn = (path: string | null) => /-?([a-z0-9]+)\/?$/i.exec(path ?? "")?.[1]?.toLowerCase();
const pathOf = (url: string | null | undefined) =>
  url && URL.canParse(url) ? new URL(url).pathname : null;

/** The categories' addresses from the public sitemap, because the API gives none. */
async function categoryPaths(http: ImportHttp, url: string): Promise<string[]> {
  const paths: string[] = [];
  // A help center behind a password has no sitemap to read.
  for (let page = 1; page <= 20; page += 1) {
    const answer = await http
      .page(`${url}/sitemap-categories-${page}.xml`)
      .catch((error: unknown) => {
        if (error instanceof SourceError) return null;
        throw error;
      });
    const found = [...(answer?.text ?? "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].flatMap(
      ([, loc]) => pathOf(loc) ?? [],
    );
    if (found.length === 0) break;
    paths.push(...found);
  }
  return [...new Set(paths)];
}

/** The address of the category with this name, when one address has its words. */
function categoryPath(paths: string[], locale: string, title: string): string | null {
  const start = `/${locale}/category/${slugOf(title, 1000)}-`;
  const own = paths.filter(
    (path) =>
      decodeURI(path).startsWith(start) &&
      /^[a-z0-9]+\/?$/i.test(decodeURI(path).slice(start.length)),
  );
  return own.length === 1 ? (own[0] ?? null) : null;
}

/** A page's translations by their places in the tree. The first of all is the same for each of them. */
function groupOf(locale: string, type: Type, path: string, others: z.infer<typeof Alternates>) {
  const own = `${locale}/${type}/${path}`;
  const translations = Object.entries(others).flatMap(([one, at]) =>
    at === null || one === locale ? [] : [`${one}/${type}/${at}`],
  );
  return {
    groupSourceId: [own, ...translations].sort()[0] ?? own,
    translationSourceIds: translations,
  };
}

/** The first page: the help center itself, and the trees to read. */
export async function firstHelpPage(read: Read): Promise<SourcePage> {
  const identity = await read("/helpdesk", Identity);
  const locales = await allPages(read, "/helpdesk/locales", HelpLocale);
  const settings = await optional(read("/helpdesk/settings", Settings), null, NO_HELP_CENTER);
  const url = originOf(identity.url);
  const writing = settings?.localization?.writing_locale;
  const defaultLocale = locales.find((one) => one.locale === writing) ?? locales[0];
  if (defaultLocale === undefined) return { items: [], next: null };
  const trees = locales.flatMap(({ locale, statistics }) =>
    TYPES.filter((type) => (statistics?.[type]?.entries ?? (type === "articles" ? 1 : 0)) > 0).map(
      (type) => `${locale}/${type}`,
    ),
  );
  return {
    items: [
      {
        kind: "helpCenter",
        name: identity.name ?? "",
        defaultLocale: defaultLocale.locale,
        url,
        isToolAddress: isCrispAddress(url),
        isIndexed: settings?.behavior?.forbid_indexing !== true,
      },
      ...locales.map(
        ({ locale }): Imported => ({
          kind: "helpPage",
          path: `/${locale}/`,
          title: identity.name ?? "",
        }),
      ),
    ],
    next: {
      stage: "help",
      url,
      trees,
      hasTranslations: locales.length > 1,
      isRestricted: isRestrictedBy(settings),
      folders: [""],
      listPage: 1,
      files: [],
      position: 0,
      redirects: 1,
    },
  };
}

/** One step through the help center: a folder's list, a few of its articles, or the redirections. */
export async function helpPage(read: Read, http: ImportHttp, at: HelpAt): Promise<SourcePage> {
  const [tree] = at.trees;
  if (tree === undefined) return redirectsPage(read, http, at);
  const [locale = "", typeName] = tree.split("/");
  const type = TYPES.find((one) => one === typeName) ?? "articles";
  const [folder] = at.folders;
  const alternates = (path: string) =>
    at.hasTranslations
      ? optional(read(`/helpdesk/tree/alternates/${tree}/${encoded(path)}`, Alternates), {})
      : Promise.resolve({});
  /** The category or the section that holds a path, whose own folder comes before the last slash. */
  const parentOf = (path: string) => {
    // Dinghy has two levels, so what is deeper goes in the section above it.
    const names = path.split("/").slice(0, -1).slice(0, 2);
    return names.length === 0 ? null : `${tree}/${names.join("/")}`;
  };

  if (at.files.length > 0) {
    const files = at.files.slice(0, FILES_PER_STEP);
    const items: Imported[] = [];
    for (const [index, path] of files.entries()) {
      const file = `${tree}/${encoded(path)}`;
      // Null when someone deleted it since the list.
      const about = await optional(read(`/helpdesk/tree/metadata/${file}`, Metadata), null, [404]);
      if (about === null) continue;
      const isShown = about.state?.published !== false && about.state?.hidden !== true;
      const { content } = await optional(read(`/helpdesk/tree/content/${file}`, Content), {});
      const page = isShown ? await optional(read(`/helpdesk/tree/page/${file}`, PageOf), {}) : {};
      const pagePath = pathOf(page.url);
      items.push({
        kind: "helpArticle",
        sourceId: `${tree}/${path}`,
        ...groupOf(locale, type, path, await alternates(path)),
        locale: locale.toLowerCase(),
        title: about.title ?? "",
        description: about.description ?? "",
        body: crispMarkdown(content ?? ""),
        categorySourceId: parentOf(path),
        position: at.position - at.files.length + index,
        path: pagePath,
        code: codeIn(pagePath) ?? null,
        isPublished: isShown && !at.isRestricted,
        updatedAt: about.updated_at ? new Date(about.updated_at) : null,
      });
    }
    return { items, next: { ...at, files: at.files.slice(files.length) } };
  }

  if (folder === undefined) {
    return {
      items: [],
      next: { ...at, trees: at.trees.slice(1), folders: [""], listPage: 1, position: 0 },
    };
  }
  const query = folder === "" ? "" : `?sub_path=${encodeURIComponent(folder)}`;
  const entries = await optional(
    read(`/helpdesk/tree/list/${tree}/${at.listPage}${query}`, z.array(Entry)),
    [],
    [404],
  );
  if (entries.length === 0) {
    return { items: [], next: { ...at, folders: at.folders.slice(1), listPage: 1 } };
  }
  const placed = entries.map((entry, index) => ({
    ...entry,
    path: folder === "" ? entry.slug : `${folder}/${entry.slug}`,
    position: at.position + index,
  }));
  const items: Imported[] = [];
  const folders = placed.filter((entry) => entry.type === "directory");
  const depth = folder === "" ? 0 : folder.split("/").length;
  const paths = depth === 0 && folders.length > 0 ? await categoryPaths(http, at.url) : [];
  for (const { path, title, slug, position } of depth < 2 ? folders : []) {
    const about = await optional(
      read(`/helpdesk/tree/metadata/${tree}/${encoded(path)}`, Metadata),
      null,
    );
    const name = about?.title || title || slug;
    const page = categoryPath(paths, locale, name);
    items.push({
      kind: "helpCategory",
      sourceId: `${tree}/${path}`,
      ...groupOf(locale, type, path, await alternates(path)),
      locale: locale.toLowerCase(),
      name,
      description: about?.description ?? "",
      parentSourceId: parentOf(path),
      position,
      path: page,
      code: codeIn(page) ?? null,
    });
  }
  return {
    items,
    next: {
      ...at,
      folders:
        depth < FOLDERS_DEEP_MAX
          ? [...at.folders, ...folders.map((entry) => entry.path)]
          : at.folders,
      listPage: at.listPage + 1,
      files: placed.flatMap((entry) =>
        entry.type === "file" ? [entry.path.endsWith(".md") ? entry.path : `${entry.path}.md`] : [],
      ),
      position: at.position + entries.length,
    },
  };
}

/** The old addresses that forward somewhere, then the category pages, so the check opens them too. */
async function redirectsPage(read: Read, http: ImportHttp, at: HelpAt): Promise<SourcePage> {
  const found = await optional(
    read(`/helpdesk/redirections/${at.redirects}`, z.array(Redirection)),
    [],
    NO_HELP_CENTER,
  );
  if (found.length > 0) {
    return {
      items: found.map((one) => ({ kind: "helpRedirect", ...one })),
      next: { ...at, redirects: at.redirects + 1 },
    };
  }
  const paths = await categoryPaths(http, at.url);
  return {
    items: paths.map((path) => ({
      kind: "helpPage",
      path,
      title:
        decodeURI(path)
          .split("/")
          .at(-2)
          ?.replace(/-[a-z0-9]+$/, "")
          .replaceAll("-", " ") ?? "",
    })),
    next: null,
  };
}
