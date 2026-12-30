import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  ARTICLES_MAX,
} from "../../../../packages/widget/src/shared.ts";
import {
  article,
  helpCenter,
  helpCollection,
  helpImage,
  helpOldPage,
  helpRedirect,
} from "../db/schema.ts";
import { lockWrites, type Transaction } from "../db/tenant.ts";
import { Locale, normalPath, PATH_MAX } from "../help/addresses.ts";
import {
  CATEGORIES_MAX,
  ensureCenter,
  type HelpCenter,
  newHostnameToken,
  readCenter,
  suggestedSlug,
} from "../help/center.ts";
import { givePaths } from "../help/content.ts";
import type { Imported } from "./source.ts";
import type { JobScope, Written } from "./writer.ts";

const NAME_MAX = 100;
const CATEGORY_NAME_MAX = 200;
const DESCRIPTION_MAX = 500;
const SOURCE_ID_MAX = 1000;

type Of<K extends Imported["kind"]> = Extract<Imported, { kind: K }>;
const ofKind = <K extends Imported["kind"]>(items: Imported[], kind: K) =>
  items.filter((item): item is Of<K> => item.kind === kind);

const hashOf = (...parts: (string | null)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The same ID for each translation of a page, in each run of the import. */
const groupIdOf = (scope: JobScope, groupSourceId: string) => {
  const hex = hashOf(scope.workspaceId, scope.source, scope.sourceAccount, groupSourceId);
  // The shape of a version 8 UUID, which holds bytes of the maker's choice.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const sourceIdOf = (scope: JobScope, sourceId: string) =>
  `${scope.source}:${scope.sourceAccount}:${sourceId}`.slice(0, SOURCE_ID_MAX);

/** The images in a text of Markdown that are at an address on the internet. */
export const imageUrlsIn = (body: string): string[] => [
  ...new Set(
    [...body.matchAll(/!\[(?:\\.|[^\]\\])*\]\(<?(https?:\/\/[^\s)>]+)/gi)].flatMap(
      ([, url]) => url ?? [],
    ),
  ),
];

/** A longer image address is not kept, so its image comes again with each import. */
const IMAGE_URL_MAX = 2000;
/** Where an image is, without a signature that changes with each read. Null for one too long to keep. */
export function imageSource(url: string): string | null {
  const isSigned = /[?&](?:expires|signature|x-amz-signature)=/i.test(url);
  const source = isSigned ? url.replace(/\?.*$/, "") : url;
  return source.length > IMAGE_URL_MAX ? null : source;
}

/** The images an earlier page or import stored, by the address in the article. */
export async function knownImages(tx: Transaction, workspaceId: string, urls: string[]) {
  const sources = [...new Set(urls.flatMap((url) => imageSource(url) ?? []))];
  if (sources.length === 0) return new Map<string, string>();
  const rows = await tx
    .select({ id: helpImage.id, sourceUrl: helpImage.sourceUrl })
    .from(helpImage)
    .where(and(eq(helpImage.workspaceId, workspaceId), inArray(helpImage.sourceUrl, sources)));
  const ids = new Map(rows.map((row) => [row.sourceUrl, row.id]));
  return new Map(
    urls.flatMap((url): [string, string][] => {
      const id = ids.get(imageSource(url));
      return id === undefined ? [] : [[url, id]];
    }),
  );
}

/** The addresses that the old help center answered at. A link to one becomes a link in this one. */
const oldBases = (center: HelpCenter) => [
  ...(center.hostname === null ? [] : [`https://${center.hostname}`]),
  ...(center.formerOrigin === null ? [] : [center.formerOrigin]),
];

/** A file that the old tool keeps, such as a PDF. Dinghy keeps no copy of it. */
const TOOL_FILE =
  /\/hc\/(?:[a-z0-9-]+\/)?article_attachments\/|^https:\/\/(?:storage\.crisp\.chat|[^/]*intercomcdn\.(?:com|eu)|[^/]*intercom-attachments[^/]*)\//i;
/** The links of a body that end when the old tool's account does. */
const toolFilesIn = (body: string) =>
  [...body.matchAll(/(!?)\[(?:\\.|[^\]\\])*\]\(<?(https?:\/\/[^\s)>]+)/g)].flatMap(
    ([, bang, url]) => (bang === "" && url !== undefined && TOOL_FILE.test(url) ? [url] : []),
  );

/** The body with its images stored here, and its links to the old help center as paths. */
export function movedBody(body: string, images: Map<string, string>, bases: string[]): string {
  return body.replace(/(\]\(<?)(https?:\/\/[^\s)>]+)/gi, (whole, open: string, url: string) => {
    const image = images.get(url);
    if (image !== undefined) return `${open}image:${image}`;
    const base = bases.find((one) => url.toLowerCase().startsWith(`${one.toLowerCase()}/`));
    if (base === undefined || TOOL_FILE.test(url)) return whole;
    const path = url.slice(base.length);
    const [, page = "", rest = ""] = /^([^?#]*)(.*)$/.exec(path) ?? [];
    return `${open}${normalPath(page) ?? page}${rest}`;
  });
}

/** The help center's own row, from what the old one says. What the team set here already stays. */
async function writeCenter(tx: Transaction, { workspaceId }: JobScope, item: Of<"helpCenter">) {
  const name = item.name.trim().slice(0, NAME_MAX) || "Help center";
  const known = await readCenter(tx, workspaceId);
  const center = await ensureCenter(tx, workspaceId, {
    slug: suggestedSlug(name),
    name,
    defaultLocale: Locale.safeParse(item.defaultLocale).data ?? "en",
  });
  const { hostname } = new URL(item.url);
  await tx
    .update(helpCenter)
    .set({
      ...(known === null && { isIndexed: item.isIndexed }),
      ...(item.isToolAddress && { formerOrigin: item.url }),
      // The records to make are then ready on the Help center page.
      ...(!item.isToolAddress &&
        center.hostname === null &&
        center.folderUrl === null && { hostname, hostnameToken: newHostnameToken() }),
      updatedAt: sql`now()`,
    })
    .where(eq(helpCenter.workspaceId, workspaceId));
}

const entryPath = (path: string | null) => (path === null ? null : normalPath(path));

/**
 * The paths of these that a page from elsewhere has already, in this workspace. Two pages cannot
 * share an address, so the one that comes later gets a new one.
 */
async function takenPaths(
  tx: Transaction,
  table: typeof article | typeof helpCollection,
  workspaceId: string,
  rows: { path: string | null; sourceId: string }[],
) {
  const paths = rows.flatMap(({ path }) => path ?? []);
  if (paths.length === 0) return new Set<string>();
  const found = await tx
    .select({ path: table.path, sourceId: table.sourceId })
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), inArray(table.path, paths)));
  const mine = new Map(rows.map((row) => [row.path, row.sourceId]));
  return new Set(
    found.flatMap(({ path, sourceId }) =>
      path !== null && mine.get(path) !== sourceId ? [path] : [],
    ),
  );
}

/** The groups that another page already fills in the same language, so this one stands alone. */
async function takenGroups(
  tx: Transaction,
  table: typeof article | typeof helpCollection,
  workspaceId: string,
  rows: { groupId: string; locale: string; sourceId: string }[],
) {
  if (rows.length === 0) return new Set<string>();
  const found = await tx
    .select({ groupId: table.groupId, locale: table.locale, sourceId: table.sourceId })
    .from(table)
    .where(
      and(
        eq(table.workspaceId, workspaceId),
        inArray(
          table.groupId,
          rows.map((row) => row.groupId),
        ),
      ),
    );
  const filled = new Map(found.map((row) => [`${row.groupId} ${row.locale}`, row.sourceId]));
  const taken = new Set<string>();
  for (const { groupId, locale, sourceId } of rows) {
    const key = `${groupId} ${locale}`;
    const by = filled.get(key);
    if (by !== undefined && by !== sourceId) taken.add(sourceId);
    else filled.set(key, sourceId);
  }
  return taken;
}

/** The last of each source ID, with one row for each path. */
function distinct<T extends { sourceId: string; path: string | null }>(rows: T[]): T[] {
  const paths = new Set<string>();
  return [...new Map(rows.map((row) => [row.sourceId, row])).values()].map((row) => {
    if (row.path === null || !paths.has(row.path)) {
      if (row.path !== null) paths.add(row.path);
      return row;
    }
    return { ...row, path: null };
  });
}

async function writeCategories(
  tx: Transaction,
  scope: JobScope,
  items: Of<"helpCategory">[],
  out: Written,
) {
  const { workspaceId } = scope;
  if (items.length === 0) return;
  let room =
    CATEGORIES_MAX - (await tx.$count(helpCollection, eq(helpCollection.workspaceId, workspaceId)));
  // A section names its category, so categories are written first.
  for (const isSection of [false, true]) {
    const rows = distinct(
      items
        .filter((item) => (item.parentSourceId !== null) === isSection)
        .map((item) => ({
          ...item,
          sourceId: sourceIdOf(scope, item.sourceId),
          groupId: groupIdOf(scope, item.groupSourceId),
          path: entryPath(item.path),
          name: item.name.trim().slice(0, CATEGORY_NAME_MAX) || "-",
          description: item.description.trim().slice(0, DESCRIPTION_MAX),
        })),
    );
    const ids = rows.flatMap((row) => [
      row.sourceId,
      ...(row.parentSourceId === null ? [] : [sourceIdOf(scope, row.parentSourceId)]),
    ]);
    if (ids.length === 0) continue;
    const known = new Map(
      (
        await tx
          .select()
          .from(helpCollection)
          .where(
            and(eq(helpCollection.workspaceId, workspaceId), inArray(helpCollection.sourceId, ids)),
          )
      ).map((row) => [row.sourceId, row]),
    );
    const paths = await takenPaths(tx, helpCollection, workspaceId, rows);
    const groups = await takenGroups(tx, helpCollection, workspaceId, rows);
    const values = rows.flatMap((row) => {
      const now = known.get(row.sourceId);
      if (now === undefined && room <= 0) {
        out.skipped.push({ name: row.name, reason: "category_limit" });
        return [];
      }
      if (now === undefined) room -= 1;
      const isEdited = now !== undefined && now.importedHash !== hashOf(now.name, now.description);
      const { name, description } = isEdited ? now : row;
      return [
        {
          workspaceId,
          id: now?.id ?? randomUUID(),
          sourceId: row.sourceId,
          locale: row.locale,
          groupId: now?.groupId ?? (groups.has(row.sourceId) ? randomUUID() : row.groupId),
          position: now?.position ?? row.position,
          parentId:
            now !== undefined
              ? now.parentId
              : row.parentSourceId === null
                ? null
                : (known.get(sourceIdOf(scope, row.parentSourceId))?.id ?? null),
          name,
          description,
          path: now?.path ?? (row.path !== null && paths.has(row.path) ? null : row.path),
          code: now?.code ?? row.code,
          importedHash: isEdited ? now.importedHash : hashOf(row.name, row.description),
        },
      ];
    });
    if (values.length === 0) continue;
    await tx
      .insert(helpCollection)
      .values(values)
      .onConflictDoUpdate({
        target: [helpCollection.workspaceId, helpCollection.id],
        set: {
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          path: sql`excluded.path`,
          code: sql`excluded.code`,
          importedHash: sql`excluded.imported_hash`,
        },
      });
  }
}

interface Words {
  title: string;
  description: string;
  body: string;
}
/** What the import wrote, so the next one sees whether the team changed the words or unpublished it. */
const articleHash = ({ title, description, body }: Words, isPublished: boolean) =>
  hashOf(title, description, body, isPublished ? "published" : "draft");

/** Articles come in, or take the old help center's current words, unless the team edited them here. */
async function writeArticles(
  tx: Transaction,
  scope: JobScope,
  items: Of<"helpArticle">[],
  images: Map<string, string>,
  out: Written,
) {
  const { workspaceId } = scope;
  if (items.length === 0) return;
  await lockWrites(tx, "articles", workspaceId);
  const center = await readCenter(tx, workspaceId);
  const bases = center === null ? [] : oldBases(center);
  const rows = distinct(
    items.map((item) => ({
      ...item,
      sourceId: sourceIdOf(scope, item.sourceId),
      groupId: groupIdOf(scope, item.groupSourceId),
      path: entryPath(item.path),
      title: item.title.trim().slice(0, ARTICLE_TITLE_MAX) || "-",
      description: item.description.trim().slice(0, DESCRIPTION_MAX),
      body: movedBody(item.body, images, bases).trim().slice(0, ARTICLE_BODY_MAX),
    })),
    // An empty draft holds nothing to bring.
  ).filter((row) => row.body !== "" || row.isPublished);
  if (rows.length === 0) return;
  const known = new Map(
    (
      await tx
        .select()
        .from(article)
        .where(
          and(
            eq(article.workspaceId, workspaceId),
            inArray(
              article.sourceId,
              rows.map((row) => row.sourceId),
            ),
          ),
        )
    ).map((row) => [row.sourceId, row]),
  );
  const categorySources = rows.flatMap(({ categorySourceId }) =>
    categorySourceId === null ? [] : [sourceIdOf(scope, categorySourceId)],
  );
  const categories = new Map(
    categorySources.length === 0
      ? []
      : (
          await tx
            .select({ id: helpCollection.id, sourceId: helpCollection.sourceId })
            .from(helpCollection)
            .where(
              and(
                eq(helpCollection.workspaceId, workspaceId),
                inArray(helpCollection.sourceId, categorySources),
              ),
            )
        ).map((row) => [row.sourceId, row.id]),
  );
  const paths = await takenPaths(tx, article, workspaceId, rows);
  const groups = await takenGroups(tx, article, workspaceId, rows);
  let room = ARTICLES_MAX - (await tx.$count(article, eq(article.workspaceId, workspaceId)));
  let added = 0;
  const values = rows.flatMap((row) => {
    const now = known.get(row.sourceId);
    if (now === undefined) {
      if (room <= 0) {
        out.skipped.push({ name: row.title.slice(0, 200), reason: "article_limit" });
        return [];
      }
      room -= 1;
      added += 1;
    }
    const isTaken = row.path !== null && paths.has(row.path);
    if (now === undefined && isTaken) {
      out.skipped.push({ name: row.title.slice(0, 200), reason: "address_taken" });
    }
    const isEdited =
      now !== undefined && now.importedHash !== articleHash(now, now.publishedAt !== null);
    if (isEdited && articleHash(row, row.isPublished) !== now.importedHash) {
      out.skipped.push({ name: row.title.slice(0, 200), reason: "edited_here" });
    }
    const words = isEdited ? now : row;
    for (const url of toolFilesIn(words.body)) {
      out.skipped.push({ name: url.slice(0, 200), reason: "file_stays" });
    }
    const updatedAt = row.updatedAt ?? new Date();
    return [
      {
        workspaceId,
        id: now?.id ?? randomUUID(),
        sourceId: row.sourceId,
        locale: row.locale,
        groupId: now?.groupId ?? (groups.has(row.sourceId) ? randomUUID() : row.groupId),
        position: now?.position ?? row.position,
        collectionId:
          now !== undefined
            ? now.collectionId
            : row.categorySourceId === null
              ? null
              : (categories.get(sourceIdOf(scope, row.categorySourceId)) ?? null),
        title: words.title,
        description: words.description,
        body: words.body,
        path: now?.path ?? (isTaken ? null : row.path),
        code: now?.code ?? row.code,
        importedHash: isEdited ? now.importedHash : articleHash(row, row.isPublished),
        publishedAt: isEdited
          ? now.publishedAt
          : row.isPublished
            ? (now?.publishedAt ?? updatedAt)
            : null,
        updatedAt: isEdited ? now.updatedAt : updatedAt,
      },
    ];
  });
  if (values.length > 0) {
    await tx
      .insert(article)
      .values(values)
      .onConflictDoUpdate({
        target: [article.workspaceId, article.id],
        set: {
          title: sql`excluded.title`,
          description: sql`excluded.description`,
          body: sql`excluded.body`,
          path: sql`excluded.path`,
          code: sql`excluded.code`,
          importedHash: sql`excluded.imported_hash`,
          publishedAt: sql`excluded.published_at`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  }
  if (added > 0) out.counts.helpCenter = (out.counts.helpCenter ?? 0) + added;
}

/** Keeps the old addresses, for the check that opens each one and compares it with the page here. */
async function writeOldPages(tx: Transaction, workspaceId: string, items: Imported[]) {
  const pages = new Map<string, string>();
  const add = (path: string | null, title: string) => {
    const normal = entryPath(path);
    if (normal !== null) pages.set(normal, title.trim().slice(0, ARTICLE_TITLE_MAX));
  };
  for (const item of ofKind(items, "helpPage")) add(item.path, item.title);
  for (const item of ofKind(items, "helpCategory")) add(item.path, item.name);
  for (const item of ofKind(items, "helpArticle")) if (item.isPublished) add(item.path, item.title);
  if (pages.size === 0) return;
  await tx
    .insert(helpOldPage)
    .values([...pages].map(([path, title]) => ({ workspaceId, path, title })))
    .onConflictDoUpdate({
      target: [helpOldPage.workspaceId, helpOldPage.path],
      set: { title: sql`excluded.title`, problems: null, checkedAt: null },
    });
}

async function writeRedirects(tx: Transaction, workspaceId: string, items: Of<"helpRedirect">[]) {
  if (items.length === 0) return;
  const center = await readCenter(tx, workspaceId);
  const bases = center === null ? [] : oldBases(center);
  const rows = new Map<string, string>();
  for (const { path, target } of items) {
    const from = normalPath(path);
    const base = bases.find((one) => target.startsWith(`${one}/`));
    const local = base === undefined ? target : target.slice(base.length);
    const to = local.startsWith("/") && !local.startsWith("//") ? normalPath(local) : local;
    const isAddress = to?.startsWith("/") || /^https?:\/\/[^\s]+$/i.test(to ?? "");
    if (from !== null && to !== null && isAddress && to.length <= PATH_MAX && from !== to) {
      rows.set(from, to);
    }
  }
  if (rows.size === 0) return;
  await tx
    .insert(helpRedirect)
    .values([...rows].map(([path, target]) => ({ workspaceId, path, target })))
    .onConflictDoUpdate({
      target: [helpRedirect.workspaceId, helpRedirect.path],
      set: { target: sql`excluded.target` },
    });
}

/** Writes a page's part of the help center, with `images` by the address each had. */
export async function writeHelpCenter(
  tx: Transaction,
  scope: JobScope,
  items: Imported[],
  images: Map<string, string>,
  out: Written,
) {
  const { workspaceId } = scope;
  for (const item of ofKind(items, "helpCenter")) await writeCenter(tx, scope, item);
  const isLanguage = (item: { locale: string }) => Locale.safeParse(item.locale).success;
  await writeCategories(tx, scope, ofKind(items, "helpCategory").filter(isLanguage), out);
  const articles = ofKind(items, "helpArticle").filter(isLanguage);
  await writeArticles(tx, scope, articles, images, out);
  await writeRedirects(tx, workspaceId, ofKind(items, "helpRedirect"));
  await writeOldPages(tx, workspaceId, items);
  if (articles.length > 0) await givePaths(tx, workspaceId);
}
