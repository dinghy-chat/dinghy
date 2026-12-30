import { z } from "@hono/zod-openapi";
import { isToolHost } from "../help/addresses.ts";
import { markdownOf } from "../help/html.ts";
import { fromSeconds } from "./read.ts";
import { type Imported, type ImportHttp, SourceError, type SourcePage } from "./source.ts";

/** Articles of one step. Each has all its languages and may bring images. */
const ARTICLES_PER_STEP = 10;
const COLLECTIONS_PER_STEP = 100;

/** Reads a path of Intercom's API, and checks its shape. */
type Read = <T extends z.ZodType>(path: string, schema: T) => Promise<z.infer<T>>;

const HelpCenters = z.object({
  data: z.array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      display_name: z.string().nullish(),
      url: z.string().nullish(),
      default: z.boolean().nullish(),
      website_turned_on: z.boolean().nullish(),
      locales: z.array(z.string()).nullish(),
    }),
  ),
});
/** One language's words. The object also holds its own type, which is a string. */
const Words = z.object({
  title: z.string().nullish(),
  name: z.string().nullish(),
  description: z.string().nullish(),
  body: z.string().nullish(),
  state: z.string().nullish(),
  url: z.string().nullish(),
  updated_at: z.number().nullish(),
});
const Entry = Words.extend({
  id: z.union([z.string(), z.number()]).transform(String),
  default_locale: z.string().nullish(),
  translated_content: z.record(z.string(), z.unknown()).nullish(),
});
const Pages = z.object({ total_pages: z.number().nullish() }).nullish();
const Collections = z.object({
  data: z.array(
    Entry.extend({
      parent_id: z.union([z.string(), z.number()]).transform(String).nullish(),
      order: z.number().nullish(),
      help_center_id: z.union([z.string(), z.number()]).transform(String).nullish(),
    }),
  ),
  pages: Pages,
});
const Articles = z.object({
  data: z.array(
    Entry.extend({
      parent_id: z.union([z.string(), z.number()]).transform(String).nullish(),
      parent_ids: z.array(z.union([z.string(), z.number()]).transform(String)).nullish(),
    }),
  ),
  pages: Pages,
});

export const HelpAt = z.object({
  stage: z.literal("helpCenter"),
  part: z.enum(["collections", "articles"]),
  page: z.number().int().min(1),
  helpCenterId: z.string(),
  /** Its public address. An article at another one belongs to another of the team's help centers. */
  url: z.string(),
  defaultLocale: z.string(),
});
type HelpAt = z.infer<typeof HelpAt>;

/**
 * The address with no language and no slash at its end. On Intercom's own host it holds the team's
 * name, and on the team's it can hold a folder, such as https://acme.com/help.
 */
function baseOf(url: string, locales: string[]) {
  const { origin, hostname, pathname } = new URL(url);
  const names = pathname.split("/").filter((name) => name !== "");
  const last = names.at(-1)?.toLowerCase();
  if (locales.some((locale) => locale.toLowerCase() === last)) names.pop();
  return {
    url: [origin, ...names].join("/"),
    isToolAddress: isToolHost(hostname),
  };
}

/**
 * Whether someone with no account can open a page. Intercom's API does not say who may read an
 * article, and one for some people only must not become public here. `part` is what the page's
 * address holds in every language.
 */
async function isOpenToAll(http: ImportHttp, url: string, part: string): Promise<boolean> {
  try {
    // A sign-in page answers at another address.
    return (await http.page(url)).url.includes(part);
  } catch (error) {
    if (error instanceof SourceError) return false;
    throw error;
  }
}

async function helpCenterOf(read: Read) {
  const { data } = await read("/help_center/help_centers", HelpCenters);
  const own =
    data.find((one) => one.default) ?? data.find((one) => one.website_turned_on) ?? data[0];
  return own?.url && URL.canParse(own.url)
    ? { ...own, ...baseOf(own.url, own.locales ?? ["en"]) }
    : null;
}

/** The workspace's help center for Check, or null when it has none that the token can read. */
export async function checkIntercomHelp(read: Read, http: ImportHttp) {
  try {
    const own = await helpCenterOf(read);
    if (own === null) return null;
    const { total_count: count } = await read(
      "/articles?per_page=1",
      z.object({ total_count: z.number().nullish() }),
    );
    const { url, isToolAddress } = own;
    const isRestricted = !(await isOpenToAll(http, url, url));
    return { articles: count ?? null, helpCenter: { url, isToolAddress, isRestricted } };
  } catch (error) {
    if (error instanceof SourceError && [401, 403, 404].includes(error.status ?? 0)) return null;
    throw error;
  }
}

/** Every language of an entry: the ones it names, or only its own. */
function languagesOf(entry: z.infer<typeof Entry>, defaultLocale: string) {
  const own = entry.default_locale ?? defaultLocale;
  const others = Object.entries(entry.translated_content ?? {}).flatMap(([locale, value]) => {
    const words = Words.safeParse(value);
    return words.success && (words.data.title || words.data.name) ? [[locale, words.data]] : [];
  }) as [string, z.infer<typeof Words>][];
  return others.some(([locale]) => locale === own)
    ? others
    : [[own, entry] as [string, z.infer<typeof Words>], ...others];
}

/** One step through the help center: itself, its collections, then its articles. */
export async function intercomHelpPage(
  read: Read,
  http: ImportHttp,
  at: HelpAt | null,
): Promise<SourcePage> {
  if (at === null) {
    const own = await helpCenterOf(read);
    if (own === null) return { items: [], next: null };
    const [defaultLocale = "en"] = own.locales ?? [];
    const name = own.display_name ?? "";
    return {
      items: [
        {
          kind: "helpCenter",
          name,
          defaultLocale,
          url: own.url,
          isToolAddress: own.isToolAddress,
          isIndexed: true,
        },
        ...(own.locales ?? [defaultLocale]).map(
          (locale): Imported => ({ kind: "helpPage", path: `/${locale}/`, title: name }),
        ),
      ],
      next: {
        stage: "helpCenter",
        part: "collections",
        page: 1,
        helpCenterId: own.id,
        url: own.url,
        defaultLocale,
      },
    };
  }
  const isHere = (url: string | null | undefined) => url?.startsWith(`${at.url}/`) ?? false;
  /** The path after the help center's own address. */
  const pathOf = (url: string | null | undefined) =>
    url && isHere(url) ? url.slice(at.url.length).replace(/[?#].*$/, "") : null;
  const items: Imported[] = [];
  let pages: number;
  if (at.part === "collections") {
    const list = await read(
      `/help_center/collections?page=${at.page}&per_page=${COLLECTIONS_PER_STEP}`,
      Collections,
    );
    pages = list.pages?.total_pages ?? 1;
    const here = list.data.filter(
      (one) => one.help_center_id == null || one.help_center_id === at.helpCenterId,
    );
    const parents = new Map(here.map((one) => [one.id, one.parent_id ?? null]));
    // Dinghy has two levels, and Intercom has three. The third goes beside the second.
    const topOf = (id: string): string => {
      const parent = parents.get(id);
      return parent == null ? id : topOf(parent);
    };
    for (const one of here) {
      const own = one.default_locale ?? at.defaultLocale;
      for (const [locale, words] of languagesOf(one, at.defaultLocale)) {
        items.push({
          kind: "helpCategory",
          sourceId: `${locale}/collection/${one.id}`,
          groupSourceId: `collection/${one.id}`,
          locale: locale.toLowerCase(),
          name: words.name || one.name || "",
          description: words.description ?? "",
          parentSourceId:
            one.parent_id == null ? null : `${locale}/collection/${topOf(one.parent_id)}`,
          position: one.order ?? 0,
          path: pathOf(locale === own ? one.url : words.url),
          code: one.id,
        });
      }
    }
  } else {
    const list = await read(`/articles?page=${at.page}&per_page=${ARTICLES_PER_STEP}`, Articles);
    pages = list.pages?.total_pages ?? 1;
    for (const one of list.data) {
      const own = one.default_locale ?? at.defaultLocale;
      if (one.url && !isHere(one.url)) continue;
      // The last parent is the deepest one.
      const parent = one.parent_id ?? one.parent_ids?.at(-1) ?? null;
      const texts = languagesOf(one, at.defaultLocale).map(([locale, words]) => ({
        locale,
        words,
        url: words.url ?? (locale === own ? one.url : null),
        isPublished: (words.state ?? one.state) === "published",
      }));
      const shown = texts.filter((text) => text.isPublished);
      // Who may read it is the same in every language.
      const page = shown.find((text) => text.url)?.url;
      const isForAll = page ? await isOpenToAll(http, page, `/articles/${one.id}`) : false;
      if (shown.length > 0 && !isForAll) {
        items.push({ kind: "skipped", name: one.title ?? one.id, reason: "not_public" });
      }
      for (const { locale, words, url, isPublished } of texts) {
        const changed = words.updated_at ?? one.updated_at;
        items.push({
          kind: "helpArticle",
          sourceId: `${locale}/article/${one.id}`,
          groupSourceId: `article/${one.id}`,
          locale: locale.toLowerCase(),
          title: words.title || one.title || "",
          description: words.description ?? "",
          body: markdownOf(words.body ?? ""),
          categorySourceId: parent === null ? null : `${locale}/collection/${parent}`,
          position: 0,
          path: pathOf(url),
          code: one.id,
          isPublished: isPublished && isForAll,
          updatedAt: changed == null ? null : fromSeconds(changed),
        });
      }
    }
  }
  if (at.page < pages) return { items, next: { ...at, page: at.page + 1 } };
  return {
    items,
    next: at.part === "collections" ? { ...at, part: "articles", page: 1 } : null,
  };
}
