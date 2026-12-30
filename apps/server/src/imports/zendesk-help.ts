import { z } from "@hono/zod-openapi";
import { markdownOf } from "../help/html.ts";
import { readAs } from "./read.ts";
import { type Imported, type ImportHttp, SourceError, type SourcePage } from "./source.ts";

/** Articles of one step. Each may bring images. */
const ARTICLES_PER_STEP = 10;
const PAGE_SIZE = 100;

const Meta = z.object({ has_more: z.boolean(), after_cursor: z.string().nullish() }).nullish();
const Locales = z.object({ locales: z.array(z.string()), default_locale: z.string() });
const Brands = z.object({
  brands: z.array(
    z.object({
      name: z.string(),
      subdomain: z.string(),
      host_mapping: z.string().nullish(),
      has_help_center: z.boolean().nullish(),
      help_center_state: z.string().nullish(),
    }),
  ),
});
const Entry = z.object({
  id: z.number(),
  html_url: z.string().nullish(),
  description: z.string().nullish(),
  position: z.number().nullish(),
});
const Category = Entry.extend({ name: z.string() });
const Section = Category.extend({
  category_id: z.number().nullish(),
  parent_section_id: z.number().nullish(),
});
const Article = Entry.extend({
  title: z.string(),
  body: z.string().nullish(),
  draft: z.boolean().nullish(),
  section_id: z.number().nullish(),
  user_segment_id: z.number().nullish(),
  user_segment_ids: z.array(z.number()).nullish(),
  edited_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});

const PARTS = ["categories", "sections", "articles"] as const;
export const HelpAt = z.object({
  stage: z.literal("helpCenter"),
  /** The languages left to read. The first is being read. */
  locales: z.array(z.string()),
  part: z.enum(PARTS),
  after: z.string().nullable(),
  /** Readers sign in, so each article comes in as a draft. */
  isRestricted: z.boolean(),
  /** The account's public address, for images that name no domain. */
  url: z.string(),
});
type HelpAt = z.infer<typeof HelpAt>;

const read = <T extends z.ZodType>(http: ImportHttp, url: string, schema: T) =>
  readAs(http, url, schema, "Zendesk");

/** The brand of this subdomain, whose help center the key reads. */
async function brandOf(http: ImportHttp, base: string, subdomain: string) {
  const { brands } = await read(http, `${base}/api/v2/brands?page[size]=${PAGE_SIZE}`, Brands);
  return brands.find((one) => one.subdomain === subdomain);
}

type Brand = z.infer<typeof Brands>["brands"][number];
/** Zendesk says "enabled" for a help center that anyone can open. */
const isRestrictedBy = (brand: Brand | undefined) => brand?.help_center_state !== "enabled";

const addressOf = (base: string, mapping: string | null | undefined) => ({
  url: mapping ? `https://${mapping}` : base,
  isToolAddress: !mapping,
});

/** The account's help center for Check, or null when it has none that the key can read. */
export async function checkZendeskHelp(http: ImportHttp, base: string, subdomain: string) {
  try {
    const brand = await brandOf(http, base, subdomain);
    if (brand?.has_help_center === false) return null;
    const { count } = await read(
      http,
      `${base}/api/v2/help_center/articles?per_page=1`,
      z.object({ count: z.number().nullish() }),
    );
    return {
      articles: count ?? null,
      helpCenter: {
        ...addressOf(base, brand?.host_mapping),
        isRestricted: isRestrictedBy(brand),
      },
    };
  } catch (error) {
    if (error instanceof SourceError && [401, 403, 404].includes(error.status ?? 0)) return null;
    throw error;
  }
}

async function firstPage(
  http: ImportHttp,
  base: string,
  subdomain: string,
): Promise<{ items: Imported[]; next: HelpAt }> {
  const brand = await brandOf(http, base, subdomain);
  const { locales, default_locale: first } = await read(
    http,
    `${base}/api/v2/help_center/locales`,
    Locales,
  );
  const address = addressOf(base, brand?.host_mapping);
  return {
    items: [
      {
        kind: "helpCenter",
        name: brand?.name ?? subdomain,
        defaultLocale: first,
        ...address,
        isIndexed: true,
      },
      ...locales.map(
        (locale): Imported => ({
          kind: "helpPage",
          path: `/hc/${locale}`,
          title: brand?.name ?? subdomain,
        }),
      ),
    ],
    next: {
      stage: "helpCenter",
      locales: [first, ...locales.filter((one) => one !== first)],
      part: "categories",
      after: null,
      isRestricted: isRestrictedBy(brand),
      url: address.url,
    },
  };
}

const pathOf = (url: string | null | undefined) =>
  url && URL.canParse(url) ? new URL(url).pathname : null;

/** One step through the help center, a language at a time: categories, sections, then articles. */
export async function zendeskHelpPage(
  http: ImportHttp,
  base: string,
  subdomain: string,
  at: HelpAt | null,
): Promise<SourcePage> {
  if (at === null) return firstPage(http, base, subdomain);
  const [locale] = at.locales;
  if (locale === undefined) return { items: [], next: null };
  const size = at.part === "articles" ? ARTICLES_PER_STEP : PAGE_SIZE;
  const after = at.after === null ? "" : `&page[after]=${encodeURIComponent(at.after)}`;
  const url = `${base}/api/v2/help_center/${locale}/${at.part}?page[size]=${size}${after}`;
  const entry = (kind: string, one: z.infer<typeof Entry>) => ({
    sourceId: `${locale}/${kind}/${one.id}`,
    groupSourceId: `${kind}/${one.id}`,
    locale: locale.toLowerCase(),
    position: one.position ?? 0,
    path: pathOf(one.html_url),
    code: String(one.id),
  });
  let items: Imported[];
  let meta: z.infer<typeof Meta>;
  if (at.part === "categories") {
    const page = await read(http, url, z.object({ categories: z.array(Category), meta: Meta }));
    meta = page.meta;
    items = page.categories.map((one) => ({
      kind: "helpCategory",
      ...entry("category", one),
      name: one.name,
      description: one.description ?? "",
      parentSourceId: null,
    }));
  } else if (at.part === "sections") {
    const page = await read(http, url, z.object({ sections: z.array(Section), meta: Meta }));
    meta = page.meta;
    // Dinghy has two levels, so a section of a section goes beside it.
    items = page.sections.map((one) => ({
      kind: "helpCategory",
      ...entry("section", one),
      name: one.name,
      description: one.description ?? "",
      parentSourceId: one.category_id == null ? null : `${locale}/category/${one.category_id}`,
    }));
  } else {
    const page = await read(http, url, z.object({ articles: z.array(Article), meta: Meta }));
    meta = page.meta;
    items = page.articles.map((one) => {
      const isForAll = one.user_segment_id == null && (one.user_segment_ids ?? []).length === 0;
      const changed = one.edited_at ?? one.updated_at;
      return {
        kind: "helpArticle",
        ...entry("article", one),
        title: one.title,
        description: "",
        body: markdownOf(one.body ?? "", at.url),
        categorySourceId: one.section_id == null ? null : `${locale}/section/${one.section_id}`,
        // An article that only some people may read comes in as a draft.
        isPublished: one.draft !== true && isForAll && !at.isRestricted,
        updatedAt: changed ? new Date(changed) : null,
      };
    });
  }
  if (meta?.has_more && meta.after_cursor) {
    return { items, next: { ...at, after: meta.after_cursor } };
  }
  const part = PARTS[PARTS.indexOf(at.part) + 1];
  if (part !== undefined) return { items, next: { ...at, part, after: null } };
  const locales = at.locales.slice(1);
  return {
    items,
    next: locales.length === 0 ? null : { ...at, locales, part: "categories", after: null },
  };
}
