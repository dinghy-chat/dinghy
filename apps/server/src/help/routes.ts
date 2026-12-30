import { setTimeout as delay } from "node:timers/promises";
import { inflateRawSync } from "node:zlib";
import { createRoute, z } from "@hono/zod-openapi";
import { and, asc, desc, eq, inArray, isNotNull, ne, notExists, sql } from "drizzle-orm";
import { ARTICLES_MAX } from "../../../../packages/widget/src/shared.ts";
import { SESSION } from "../api-security.ts";
import type { App } from "../app.ts";
import { forgetAppearances } from "../appearance-cache.ts";
import {
  article,
  HELP_PAGE_PROBLEMS,
  helpCenter,
  helpCollection,
  helpMiss,
  helpOldPage,
  helpRedirect,
  workspace,
} from "../db/schema.ts";
import { type Database, lockWrites, type Transaction, withWorkspace } from "../db/tenant.ts";
import {
  binaryBody,
  errorAnswer,
  FORBIDDEN,
  failure,
  INVALID,
  jsonAnswer,
  jsonBody,
  MEMBER_ERRORS,
  NOT_FOUND,
  okContent,
  ROLE_WRITE_ERRORS,
} from "../errors.ts";
import { createImportHttp, type Transport } from "../imports/http.ts";
import { boundedText, textWithoutNul } from "../inputs.ts";
import type { Limits } from "../limits.ts";
import { type Live, OPERATORS } from "../live.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "../member.ts";
import { changeWorkspace } from "../messages.ts";
import type { ImageUrls } from "../public-images.ts";
import { type RateLimit, tooManyRequests } from "../rate-limit.ts";
import { allowed } from "../team.ts";
import { refuseUpload, type Uploads } from "../uploads.ts";
import { forgetWidgetWorkspaces } from "../workspaces.ts";
import { FolderUrl, Hostname, Locale, RESERVED_SLUGS, Slug } from "./addresses.ts";
import {
  baseOf,
  CATEGORIES_MAX,
  cnameTarget,
  defaultBase,
  ensureCenter,
  forgetHelpHosts,
  type HelpCenter,
  type HelpDns,
  type HelpHosts,
  lockHelpCenter,
  newCenter,
  newHostnameToken,
  proveDomain,
  readCenter,
  slugInHost,
  suggestedSlug,
  txtName,
} from "./center.ts";
import { exampleArticle, frameOf, givePaths, imagesOf, noteDeleted } from "./content.ts";
import { changedDesign, Design, DesignChange, LANGUAGES_MAX, readDesign } from "./design.ts";
import { checkImage, keepImage, renewImages } from "./images.ts";
import { pageHtml, pagePolicy } from "./page-html.ts";
import { articleShell, homeShell, siteOf } from "./pages.ts";
import { isLiveAt, PREVIEW_FILES } from "./site.ts";

const PREFIX = `${WORKSPACE_PREFIX}/{workspaceId}/help-center`;
const NAME_MAX = 100;
const CATEGORY_NAME_MAX = 200;
const CATEGORY_ABOUT_MAX = 500;
/** The searches the list shows, the most frequent first. */
const MISSES_SHOWN = 100;
/** The old addresses with a problem that one answer holds. */
const PROBLEMS_SHOWN = 500;
const CHECKS_PER_MINUTE = 20;
/** The most that fits in an address, which servers cut at 16 KB. */
const PREVIEW_DESIGN_MAX = 12_000;
/** The same once it is unpacked. A design with every field full is smaller. */
const PREVIEW_JSON_MAX_BYTES = 256 * 1024;
/** A domain that takes longer to answer is not live yet. The first request also makes its certificate. */
const LIVE_CHECK_MS = 10_000;

const DnsRecord = z.object({
  type: z.enum(["CNAME", "TXT"]),
  name: z.string(),
  value: z.string(),
});
const Center = z
  .object({
    name: z.string(),
    slug: z.string().openapi({ description: "The name in the default address" }),
    isPublic: z.boolean(),
    isIndexed: z.boolean().openapi({ description: "Whether search engines may show it" }),
    defaultLocale: z.string(),
    url: z.string().openapi({ description: "Its address, which links and search engines use" }),
    defaultUrl: z.string().openapi({ description: "The address it has without a domain" }),
    domain: z
      .object({
        hostname: z.string(),
        isVerified: z.boolean(),
        records: z.array(DnsRecord).openapi({
          description:
            "The TXT record proves the domain before the switch. The CNAME record is the switch",
        }),
      })
      .nullable(),
    folderUrl: z.string().nullable().openapi({
      description: "A folder of the team's own site that forwards here",
    }),
    formerOrigin: z.string().nullable().openapi({
      description: "The old tool's own address for this help center",
    }),
    design: Design,
    headerImageUrl: z.string().nullable().openapi({
      description: "The address of the photo that `design.headerImageId` names",
    }),
  })
  .openapi("HelpCenter");

const Category = z
  .object({
    id: z.string(),
    locale: z.string(),
    groupId: z.string().openapi({ description: "The same in each translation of the category" }),
    parentId: z.string().nullable().openapi({ description: "The category of a section" }),
    name: z.string(),
    description: z.string(),
    url: z.string().nullable(),
  })
  .openapi("HelpCategory");

const OldPage = z
  .object({
    path: z.string(),
    title: z.string(),
    problems: z.array(z.enum(HELP_PAGE_PROBLEMS)),
    checkedAt: z.string(),
  })
  .openapi("HelpOldPage");

const Overview = z.object({
  center: Center.nullable().openapi({ description: "Null before the first save" }),
  suggested: z
    .object({ slug: z.string(), name: z.string(), url: z.string(), defaultLocale: z.string() })
    .openapi({ description: "What the first save gives it, unless the save has its own" }),
  categories: z.array(Category),
  oldPages: z.number().openapi({ description: "How many addresses of an old help center it has" }),
});

const NAME_TAKEN = failure("help_name_taken", "Another help center has this address.");
const BAD_DOMAIN = failure("invalid_request", "This domain belongs to Dinghy. Use your own.");
const LANGUAGE_LIMIT = failure(
  "language_limit",
  `A design can have words in ${LANGUAGES_MAX} languages. Empty the words of one first.`,
);
const CATEGORY_LIMIT = failure(
  "category_limit",
  `A help center can have ${CATEGORIES_MAX} categories.`,
);
const TRANSLATION_EXISTS = failure(
  "translation_exists",
  "This category has a name in this language already.",
);
const WRONG_LANGUAGE = failure("wrong_language", "This category is in another language.");
const NESTED = failure("invalid_request", "A section cannot hold another section.");

const readRoute = createRoute({
  method: "get",
  path: PREFIX,
  security: SESSION,
  summary: "Get the public help center's settings and its categories",
  request: { params: workspaceParams },
  responses: { ...INVALID, 200: jsonAnswer("The help center", Overview), ...MEMBER_ERRORS },
});

const Change = z
  .object({
    name: boundedText(NAME_MAX).optional(),
    slug: Slug.optional(),
    isPublic: z.boolean().optional(),
    isIndexed: z.boolean().optional(),
    defaultLocale: Locale.optional(),
    hostname: Hostname.nullable()
      .optional()
      .openapi({
        type: ["string", "null"],
        description: "The team's own domain, such as help.acme.com. It removes the folder",
      }),
    folderUrl: FolderUrl.nullable()
      .optional()
      .openapi({
        type: ["string", "null"],
        description:
          "A folder of the team's own site, such as https://acme.com/help. It removes the domain",
      }),
    design: DesignChange.optional().openapi({ description: "The parts of the design to change" }),
  })
  .refine((change) => Object.keys(change).length > 0, { message: "Change at least one field" })
  .refine((change) => !(change.hostname && change.folderUrl), {
    message: "Set a domain or a folder, not both",
  });

const changeRoute = createRoute({
  method: "patch",
  path: PREFIX,
  security: SESSION,
  summary: "Set up the public help center or change its settings. Owners and admins only",
  request: { params: workspaceParams, body: jsonBody(Change) },
  responses: {
    200: jsonAnswer("The help center", Overview),
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer(
      `help_name_taken: another help center has this address. language_limit: the design has words in ${LANGUAGES_MAX} languages`,
    ),
  },
});

const checkDomainRoute = createRoute({
  method: "post",
  path: `${PREFIX}/domain/check`,
  security: SESSION,
  summary: "Look for the domain's DNS records now, and connect the domain when one is there",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer(
      "The records",
      z.object({
        cname: z.boolean(),
        txt: z.boolean(),
        isVerified: z.boolean(),
        isLive: z.boolean().openapi({
          description: "Whether the domain shows this help center over https now",
        }),
      }),
    ),
    ...ROLE_WRITE_ERRORS,
    429: errorAnswer("too_many_requests: over the rate limit. Retry after `retry-after`"),
  },
});

const previewRoute = createRoute({
  method: "get",
  path: `${PREFIX}/preview`,
  security: SESSION,
  summary: "Get a page of the help center with a design that nobody saved yet, for the app to show",
  request: {
    params: workspaceParams,
    query: z.object({
      page: z.enum(["home", "article"]).default("home"),
      locale: Locale.optional(),
      design: z.string().max(PREVIEW_DESIGN_MAX).optional().openapi({
        description:
          "The parts of the design that changed: JSON, packed with raw DEFLATE, in base64url",
      }),
    }),
  },
  responses: {
    ...INVALID,
    200: {
      description: "The page. It runs no script, and its links do nothing",
      content: { "text/html": { schema: z.string() } },
    },
    ...MEMBER_ERRORS,
  },
});

const categoryParams = workspaceParams.extend({ categoryId: z.uuid() });
const CategoryAbout = textWithoutNul.trim().max(CATEGORY_ABOUT_MAX);

const addCategoryRoute = createRoute({
  method: "post",
  path: `${PREFIX}/categories`,
  security: SESSION,
  summary: `Add a category or a section of one. Owners and admins only, up to ${CATEGORIES_MAX} per workspace`,
  request: {
    params: workspaceParams,
    body: jsonBody(
      z.object({
        name: boundedText(CATEGORY_NAME_MAX),
        description: CategoryAbout.default(""),
        locale: Locale,
        parentId: z.uuid().nullable().default(null),
        translationOf: z.uuid().optional().openapi({
          description: "The ID of the same category in another language",
        }),
      }),
    ),
  },
  responses: {
    201: jsonAnswer("The category", Category),
    ...ROLE_WRITE_ERRORS,
    404: errorAnswer("not_found: there is no such parent, or no category to translate"),
    409: errorAnswer(
      `category_limit: the workspace has ${CATEGORIES_MAX}. translation_exists: the category has a name in this language. wrong_language: the parent is in another language`,
    ),
  },
});

const changeCategoryRoute = createRoute({
  method: "patch",
  path: `${PREFIX}/categories/{categoryId}`,
  security: SESSION,
  summary: "Rename a category or change its description. Its address stays. Owners and admins only",
  request: {
    params: categoryParams,
    body: jsonBody(
      z
        .object({
          name: boundedText(CATEGORY_NAME_MAX).optional(),
          description: CategoryAbout.optional(),
        })
        .refine((change) => Object.keys(change).length > 0, {
          message: "Change at least one field",
        }),
    ),
  },
  responses: { 200: jsonAnswer("The category", Category), ...ROLE_WRITE_ERRORS },
});

const deleteCategoryRoute = createRoute({
  method: "delete",
  path: `${PREFIX}/categories/{categoryId}`,
  security: SESSION,
  summary:
    "Delete a category and its sections. Its articles stay, in no category. Owners and admins only",
  request: { params: categoryParams },
  responses: { 200: { description: "Deleted", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const orderRoute = createRoute({
  method: "put",
  path: `${PREFIX}/order`,
  security: SESSION,
  summary: "Set the order of a list of categories or articles. Owners and admins only",
  request: {
    params: workspaceParams,
    body: jsonBody(
      z.object({
        kind: z.enum(["categories", "articles"]),
        ids: z.array(z.uuid()).min(1).max(ARTICLES_MAX),
      }),
    ),
  },
  responses: { 200: { description: "Saved", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const Image = z
  .object({
    markdown: z.string().openapi({ description: "What an article's body names it with" }),
    url: z.string(),
    width: z.number(),
    height: z.number(),
  })
  .openapi("HelpImage");

const addImageRoute = createRoute({
  method: "post",
  path: `${PREFIX}/images`,
  security: SESSION,
  summary:
    "Add an image for help articles from a PNG, JPEG, WebP or GIF of at most 5 MB, as the raw request body. Owners and admins only",
  request: { params: workspaceParams, body: binaryBody },
  responses: {
    201: jsonAnswer("The image", Image),
    ...ROLE_WRITE_ERRORS,
    400: errorAnswer(
      "not_an_image: not a PNG, JPEG, WebP or GIF. too_many_pixels: over 16 megapixels",
    ),
    413: errorAnswer("too_large: the image is over 5 MB"),
    507: errorAnswer("storage_full: the workspace has no room for more images or files"),
  },
});

const imagesRoute = createRoute({
  method: "get",
  path: `${PREFIX}/articles/{articleId}/images`,
  security: SESSION,
  summary: "Get the addresses and sizes of the images that an article shows",
  request: { params: workspaceParams.extend({ articleId: z.uuid() }) },
  responses: {
    ...INVALID,
    200: jsonAnswer("The images", z.object({ images: z.array(Image) })),
    ...MEMBER_ERRORS,
  },
});

const missesRoute = createRoute({
  method: "get",
  path: `${PREFIX}/searches`,
  security: SESSION,
  summary: "List the searches of the last 90 days that found no article, the most frequent first",
  request: { params: workspaceParams },
  responses: {
    ...INVALID,
    200: jsonAnswer(
      "The searches",
      z.object({
        searches: z.array(
          z.object({
            query: z.string(),
            locale: z.string(),
            times: z.number(),
            lastAt: z.string(),
          }),
        ),
      }),
    ),
    ...MEMBER_ERRORS,
  },
});

const oldPagesRoute = createRoute({
  method: "get",
  path: `${PREFIX}/old-pages`,
  security: SESSION,
  summary: "Get how the addresses of the old help center compare with the pages here",
  request: { params: workspaceParams },
  responses: {
    ...INVALID,
    200: jsonAnswer(
      "The addresses",
      z.object({
        total: z.number(),
        checked: z.number(),
        withProblems: z.number(),
        forwarded: z.number().openapi({
          description:
            "How many addresses at the old tool's own domain forward to the same page of the team's domain",
        }),
        withoutAddress: z.number().openapi({
          description:
            "How many imported and published articles have a new address, because the old one is not known",
        }),
        pages: z.array(OldPage).openapi({
          description: `Up to ${PROBLEMS_SHOWN} addresses with a problem`,
        }),
      }),
    ),
    ...MEMBER_ERRORS,
  },
});

const checkOldPagesRoute = createRoute({
  method: "post",
  path: `${PREFIX}/old-pages/check`,
  security: SESSION,
  summary: "Compare every address of the old help center again. Owners and admins only",
  request: { params: workspaceParams },
  responses: { 200: { description: "Started", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const categoryColumns = {
  id: helpCollection.id,
  locale: helpCollection.locale,
  groupId: helpCollection.groupId,
  parentId: helpCollection.parentId,
  name: helpCollection.name,
  description: helpCollection.description,
  path: helpCollection.path,
};

function centerView(hosts: HelpHosts, center: HelpCenter, photoAt: (imageId: string) => string) {
  const { hostname, hostnameToken: token } = center;
  const design = readDesign(center.design);
  return {
    name: center.name,
    slug: center.slug,
    isPublic: center.isPublic,
    isIndexed: center.isIndexed,
    defaultLocale: center.defaultLocale,
    url: baseOf(hosts, center),
    defaultUrl: defaultBase(hosts, center.slug),
    domain:
      hostname === null || token === null
        ? null
        : {
            hostname,
            isVerified: center.hostnameVerifiedAt !== null,
            records: [
              { type: "TXT" as const, name: txtName(hostname), value: token },
              { type: "CNAME" as const, name: hostname, value: cnameTarget(hosts, token) },
            ],
          },
    folderUrl: center.folderUrl,
    formerOrigin: center.formerOrigin,
    design,
    headerImageUrl: design.headerImageId === null ? null : photoAt(design.headerImageId),
  };
}

const unpackedJson = (packed: string): unknown => {
  try {
    const bytes = inflateRawSync(Buffer.from(packed, "base64url"), {
      maxOutputLength: PREVIEW_JSON_MAX_BYTES,
    });
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
};

/** Has the worker compare every old address again, also the ones that it opens now. */
const checkAgain = (tx: Transaction, workspaceId: string) =>
  tx
    .update(helpOldPage)
    .set({ problems: null, checkedAt: null })
    .where(eq(helpOldPage.workspaceId, workspaceId));

export interface HelpRoutesOptions {
  db: Database;
  live: Live;
  hosts: HelpHosts;
  dns: HelpDns;
  /** Replaces the network in tests. */
  transport: Transport | undefined;
  limits: Limits;
  uploads: Uploads | undefined;
  urls: ImageUrls;
  rateLimit: RateLimit;
}

/** The operators' side of the public help center. Every member reads it. Owners and admins change it. */
export function registerHelpRoutes(app: App, options: HelpRoutesOptions): void {
  const { db, live, hosts, dns, transport, limits, uploads, urls, rateLimit } = options;

  // Before the routes, so a member's image is refused before it is read.
  app.use(`${WORKSPACE_PREFIX}/:workspaceId/help-center/*`, async (c, next) => {
    if (c.req.method !== "GET" && !allowed.settings(c.get("memberRole"))) {
      return c.json(FORBIDDEN, 403);
    }
    await next();
  });

  const write = async <T extends object | null>(
    workspaceId: string,
    work: (tx: Transaction) => Promise<T>,
  ) => {
    const outcome = await changeWorkspace(db, live, workspaceId, async (tx) => {
      await lockHelpCenter(tx, workspaceId);
      return work(tx);
    });
    // The widget works on the help center's own address, which this can change.
    forgetHelpHosts();
    forgetWidgetWorkspaces();
    forgetAppearances();
    return outcome;
  };

  const freshCenter = async (tx: Transaction, workspaceId: string) => {
    const [row] = await tx
      .select({ name: workspace.name, publicKey: workspace.publicKey })
      .from(workspace)
      .where(eq(workspace.id, workspaceId));
    const [spoken] = await tx
      .select({ locale: article.locale })
      .from(article)
      .where(eq(article.workspaceId, workspaceId))
      .groupBy(article.locale)
      .orderBy(desc(sql`count(*)`), article.locale)
      .limit(1);
    const name = (row?.name ?? "").slice(0, NAME_MAX);
    return {
      publicKey: row?.publicKey ?? "",
      fresh: { slug: suggestedSlug(name), name, defaultLocale: spoken?.locale ?? "en" },
    };
  };

  const overview = async (tx: Transaction, workspaceId: string) => {
    const center = await readCenter(tx, workspaceId);
    const { fresh, publicKey } = await freshCenter(tx, workspaceId);
    const base = center?.isPublic ? baseOf(hosts, center) : null;
    const rows = await tx
      .select(categoryColumns)
      .from(helpCollection)
      .where(eq(helpCollection.workspaceId, workspaceId))
      .orderBy(asc(helpCollection.position), asc(sql`lower(${helpCollection.name})`));
    return {
      center:
        center === null
          ? null
          : centerView(hosts, center, (imageId) => urls.article(publicKey, imageId)),
      suggested: { ...fresh, url: defaultBase(hosts, fresh.slug) },
      categories: rows.map(({ path, ...row }) => ({
        ...row,
        url: base === null || path === null ? null : base + path,
      })),
      oldPages: await tx.$count(helpOldPage, eq(helpOldPage.workspaceId, workspaceId)),
    };
  };

  app.openapi(readRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    return c.json(await withWorkspace(db, id, (tx) => overview(tx, id)), 200);
  });

  app.openapi(changeRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { hostname, folderUrl, design: change, ...rest } = c.req.valid("json");
    const isOwn =
      hostname != null &&
      (hostname === new URL(hosts.publicUrl).hostname ||
        hostname === hosts.domain ||
        slugInHost(hosts, hostname) !== null);
    if (isOwn) return c.json(BAD_DOMAIN, 400);
    if (rest.slug !== undefined && RESERVED_SLUGS.has(rest.slug)) return c.json(NAME_TAKEN, 409);
    const outcome = await write(id, async (tx) => {
      const center = await ensureCenter(tx, id, (await freshCenter(tx, id)).fresh);
      const before = readDesign(center.design);
      const design = change === undefined ? before : changedDesign(before, change);
      if (Object.keys(design.texts).length > LANGUAGES_MAX) return LANGUAGE_LIMIT;
      const photo = before.headerImageId;
      // The worker deletes a photo that nothing shows, 7 days from now.
      if (photo !== null && photo !== design.headerImageId) await renewImages(tx, id, [photo]);
      const moves =
        hostname !== undefined && hostname !== center.hostname
          ? {
              hostname,
              hostnameToken: hostname === null ? null : newHostnameToken(),
              hostnameVerifiedAt: null,
              ...(hostname !== null && { folderUrl: null }),
            }
          : {};
      const folder =
        folderUrl === undefined
          ? {}
          : {
              folderUrl,
              ...(folderUrl !== null && {
                hostname: null,
                hostnameToken: null,
                hostnameVerifiedAt: null,
              }),
            };
      if (rest.slug !== undefined && rest.slug !== center.slug) {
        // The name's owner, in another workspace, shows only through the lookup of a request.
        await lockWrites(tx, "help-slug", rest.slug);
        const taken = await tx.execute<{ workspace_id: string }>(
          sql`select workspace_id from help_center_at(${rest.slug}, null)`,
        );
        if (taken.rows.length > 0) return NAME_TAKEN;
      }
      await tx
        .update(helpCenter)
        .set({
          ...rest,
          ...moves,
          ...folder,
          ...(change !== undefined && { design }),
          updatedAt: sql`now()`,
        })
        .where(eq(helpCenter.workspaceId, id));
      // What the old addresses forward to is checked again for the new domain.
      if ("hostname" in moves || "hostname" in folder) await checkAgain(tx, id);
      await givePaths(tx, id);
      return overview(tx, id);
    });
    return "error" in outcome ? c.json(outcome, 409) : c.json(outcome, 200);
  });

  app.openapi(previewRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { page, locale: asked, design: packed } = c.req.valid("query");
    const change = DesignChange.safeParse(packed === undefined ? {} : unpackedJson(packed));
    if (!change.success) {
      return c.json(failure("invalid_request", z.prettifyError(change.error)), 400);
    }
    const shown = await withWorkspace(db, id, async (tx) => {
      const { fresh } = await freshCenter(tx, id);
      const saved = await readCenter(tx, id);
      const frame = await frameOf(tx, saved ?? newCenter(id, fresh));
      if (frame === null) return null;
      const design = changedDesign(readDesign(frame.center.design), change.data);
      const site = siteOf({ hosts, urls }, frame, design, (path) => path, PREVIEW_FILES);
      const locale = asked ?? frame.center.defaultLocale;
      const first =
        page === "home" ? null : await exampleArticle(tx, id, locale, design.popular[0] ?? null);
      const shell =
        first === null
          ? await homeShell(tx, site, urls, locale)
          : (await articleShell(tx, site, urls, first, false)).shell;
      return { site, shell };
    });
    if (shown === null) return c.json(NOT_FOUND, 404);
    return c.html(await pageHtml(shown.site, shown.shell), 200, {
      "content-security-policy": pagePolicy(shown.site, [], undefined),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
  });

  app.openapi(checkDomainRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const wait = await rateLimit.hit("help-domain", id, CHECKS_PER_MINUTE, 60);
    if (wait !== null) return tooManyRequests(c, wait);
    const records = await proveDomain(db, dns, hosts, id);
    forgetWidgetWorkspaces();
    const center = await withWorkspace(db, id, (tx) => readCenter(tx, id));
    if (center?.hostnameVerifiedAt != null) live.wake(id, OPERATORS);
    const isVerified = center?.hostnameVerifiedAt != null;
    const http = createImportHttp({ api: null, transport });
    const isLive =
      center?.hostnameVerifiedAt != null
        ? await Promise.race([isLiveAt(http, center), delay(LIVE_CHECK_MS, false)])
        : false;
    return c.json({ ...records, isVerified, isLive }, 200);
  });

  const categoryView = async (tx: Transaction, workspaceId: string, categoryId: string) =>
    (await overview(tx, workspaceId)).categories.find((one) => one.id === categoryId) ?? null;

  app.openapi(addCategoryRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { name, description, locale, parentId, translationOf } = c.req.valid("json");
    const outcome = await write(id, async (tx) => {
      const mine = eq(helpCollection.workspaceId, id);
      const all = await tx.select(categoryColumns).from(helpCollection).where(mine);
      if (all.length >= CATEGORIES_MAX) return CATEGORY_LIMIT;
      const original = all.find((one) => one.id === translationOf);
      if (translationOf !== undefined && original === undefined) return NOT_FOUND;
      if (all.some((one) => one.groupId === original?.groupId && one.locale === locale)) {
        return TRANSLATION_EXISTS;
      }
      // A section's translation goes in the translation of its category.
      const originalParent = all.find((one) => one.id === original?.parentId);
      const wantedParent =
        parentId ??
        all.find((one) => one.groupId === originalParent?.groupId && one.locale === locale)?.id ??
        null;
      const parent = all.find((one) => one.id === wantedParent);
      if (wantedParent !== null) {
        if (parent === undefined) return NOT_FOUND;
        if (parent.locale !== locale) return WRONG_LANGUAGE;
        if (parent.parentId !== null) return NESTED;
      }
      const [row] = await tx
        .insert(helpCollection)
        .values({
          workspaceId: id,
          name,
          description,
          locale,
          parentId: wantedParent,
          position: all.length,
          ...(original !== undefined && { groupId: original.groupId }),
        })
        .returning({ id: helpCollection.id });
      if (row === undefined) throw new Error("The category insert returned no row");
      return categoryView(tx, id, row.id);
    });
    if (outcome === null || outcome === NOT_FOUND) return c.json(NOT_FOUND, 404);
    if (outcome === NESTED) return c.json(NESTED, 400);
    return "error" in outcome ? c.json(outcome, 409) : c.json(outcome, 201);
  });

  app.openapi(changeCategoryRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { categoryId } = c.req.valid("param");
    const change = c.req.valid("json");
    const outcome = await write(id, async (tx) => {
      await tx
        .update(helpCollection)
        .set({ ...change, updatedAt: sql`now()` })
        .where(and(eq(helpCollection.workspaceId, id), eq(helpCollection.id, categoryId)));
      return categoryView(tx, id, categoryId);
    });
    return outcome === null ? c.json(NOT_FOUND, 404) : c.json(outcome, 200);
  });

  app.openapi(deleteCategoryRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { categoryId } = c.req.valid("param");
    const outcome = await write(id, async (tx) => {
      const gone = await tx
        .select({
          id: helpCollection.id,
          sourceId: helpCollection.sourceId,
          path: helpCollection.path,
        })
        .from(helpCollection)
        .where(
          and(
            eq(helpCollection.workspaceId, id),
            sql`${categoryId}::uuid in (${helpCollection.id}, ${helpCollection.parentId})`,
          ),
        );
      const ids = gone.map((row) => row.id);
      if (!ids.includes(categoryId)) return null;
      await noteDeleted(tx, id, gone);
      await tx
        .update(article)
        .set({ collectionId: null })
        .where(and(eq(article.workspaceId, id), inArray(article.collectionId, ids)));
      await tx
        .delete(helpCollection)
        .where(and(eq(helpCollection.workspaceId, id), inArray(helpCollection.id, ids)));
      return { ok: true as const };
    });
    return outcome === null ? c.json(NOT_FOUND, 404) : c.json(outcome, 200);
  });

  app.openapi(orderRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { kind, ids } = c.req.valid("json");
    await write(id, async (tx) => {
      const table = kind === "articles" ? article : helpCollection;
      await tx
        .update(table)
        .set({
          position: sql`array_position(array[${sql.join(ids, sql`, `)}]::uuid[], ${table.id})`,
        })
        .where(and(eq(table.workspaceId, id), inArray(table.id, ids)));
      return { ok: true };
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(addImageRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    if (uploads === undefined) return c.json(NOT_FOUND, 404);
    const image = await checkImage(new Uint8Array(await c.req.arrayBuffer()));
    if (typeof image === "string") return refuseUpload(c, image);
    const kept = await keepImage(db, uploads.store, limits, id, image);
    if (kept === null) return refuseUpload(c, "storage_full");
    const [row] = await withWorkspace(db, id, (tx) =>
      tx.select({ publicKey: workspace.publicKey }).from(workspace).where(eq(workspace.id, id)),
    );
    const { width, height } = kept;
    const url = urls.article(row?.publicKey ?? "", kept.id);
    return c.json({ markdown: `image:${kept.id}`, url, width, height }, 201);
  });

  app.openapi(imagesRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const { articleId } = c.req.valid("param");
    const images = await withWorkspace(db, id, async (tx) => {
      const [row] = await tx
        .select({ body: article.body, publicKey: workspace.publicKey })
        .from(article)
        .innerJoin(workspace, eq(workspace.id, article.workspaceId))
        .where(and(eq(article.workspaceId, id), eq(article.id, articleId)));
      if (row === undefined) return null;
      return imagesOf(tx, id, row.body, (imageId) => urls.article(row.publicKey, imageId));
    });
    if (images === null) return c.json(NOT_FOUND, 404);
    return c.json(
      {
        images: [...images].map(([markdown, { src, width = 0, height = 0 }]) => ({
          markdown,
          url: src,
          width,
          height,
        })),
      },
      200,
    );
  });

  app.openapi(missesRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const rows = await withWorkspace(db, id, (tx) =>
      tx
        .select({
          query: helpMiss.query,
          locale: helpMiss.locale,
          times: helpMiss.times,
          lastAt: helpMiss.lastAt,
        })
        .from(helpMiss)
        .where(eq(helpMiss.workspaceId, id))
        .orderBy(desc(helpMiss.times), desc(helpMiss.lastAt))
        .limit(MISSES_SHOWN),
    );
    return c.json(
      { searches: rows.map((row) => ({ ...row, lastAt: row.lastAt.toISOString() })) },
      200,
    );
  });

  app.openapi(oldPagesRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const report = await withWorkspace(db, id, async (tx) => {
      const mine = eq(helpOldPage.workspaceId, id);
      const [counts] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          checked: sql<number>`count(${helpOldPage.problems})::int`,
          withProblems: sql<number>`(count(*) filter (where ${helpOldPage.problems} <> '{}'))::int`,
          reached: sql<number>`(count(*) filter (where not ${helpOldPage.problems} && ${sql`'{not_forwarded,unreachable}'`}))::int`,
        })
        .from(helpOldPage)
        .where(mine);
      const rows = await tx
        .select()
        .from(helpOldPage)
        .where(and(mine, isNotNull(helpOldPage.problems), ne(helpOldPage.problems, sql`'{}'`)))
        .orderBy(asc(helpOldPage.path))
        .limit(PROBLEMS_SHOWN);
      const withoutAddress = await tx.$count(
        article,
        and(
          eq(article.workspaceId, id),
          isNotNull(article.sourceId),
          isNotNull(article.publishedAt),
          notExists(
            tx
              .select({ path: helpOldPage.path })
              .from(helpOldPage)
              .where(and(mine, eq(helpOldPage.path, article.path))),
          ),
          // One whose old address came with a later import, and forwards here.
          notExists(
            tx
              .select({ path: helpRedirect.path })
              .from(helpRedirect)
              .where(and(eq(helpRedirect.workspaceId, id), eq(helpRedirect.target, article.path))),
          ),
        ),
      );
      const center = await readCenter(tx, id);
      const { reached = 0, ...sums } = counts ?? { total: 0, checked: 0, withProblems: 0 };
      return {
        ...sums,
        // Without a domain to forward to, an address that opens shows only the old help center.
        forwarded: center?.formerOrigin != null && center.hostname !== null ? reached : 0,
        withoutAddress,
        pages: rows.map(({ path, title, problems, checkedAt }) => ({
          path,
          title,
          problems: problems ?? [],
          checkedAt: (checkedAt ?? new Date(0)).toISOString(),
        })),
      };
    });
    return c.json(report, 200);
  });

  app.openapi(checkOldPagesRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    await withWorkspace(db, id, (tx) => checkAgain(tx, id));
    return c.json({ ok: true as const }, 200);
  });
}
