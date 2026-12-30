import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  ARTICLE_BODY_MAX,
  ARTICLE_TITLE_MAX,
  ARTICLES_MAX,
} from "../../../../packages/widget/src/shared.ts";
import {
  article,
  helpCenter,
  helpCollection,
  helpDeleted,
  helpImage,
  helpOldPage,
  helpRedirect,
} from "../db/schema.ts";
import type { Transaction } from "../db/tenant.ts";
import { Locale, normalPath, PATH_MAX } from "../help/addresses.ts";
import {
  CATEGORIES_MAX,
  ensureCenter,
  type HelpCenter,
  newHostnameToken,
  readCenter,
  suggestedSlug,
} from "../help/center.ts";
import { givePaths, imageIdsIn } from "../help/content.ts";
import { dropUnusedImages } from "../help/images.ts";
import type { Imported } from "./source.ts";
import type { SkipReason } from "./types.ts";
import { type JobScope, skippedEntry, type Written } from "./writer.ts";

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

/**
 * The images an earlier page or import stored, by the address in the article. They count as new from
 * now, so none goes as unused before the article that shows it is there.
 */
export async function knownImages(tx: Transaction, workspaceId: string, urls: string[]) {
  const sources = [...new Set(urls.flatMap((url) => imageSource(url) ?? []))];
  if (sources.length === 0) return new Map<string, string>();
  const rows = await tx
    .update(helpImage)
    .set({ createdAt: sql`now()`, checkedAt: null })
    .where(and(eq(helpImage.workspaceId, workspaceId), inArray(helpImage.sourceUrl, sources)))
    .returning({ id: helpImage.id, sourceUrl: helpImage.sourceUrl });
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
function movedBody(body: string, images: Map<string, string>, bases: string[]): string {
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
  const { hostname, pathname } = new URL(item.url);
  // The team's site shows it in a folder, so a DNS record of its own would move the whole site.
  const isInFolder = !item.isToolAddress && pathname !== "/";
  await tx
    .update(helpCenter)
    .set({
      ...(known === null && { isIndexed: item.isIndexed }),
      ...((item.isToolAddress || isInFolder) && { formerOrigin: item.url }),
      // The records to make are then ready on the Help center page.
      ...(!item.isToolAddress &&
        !isInFolder &&
        center.hostname === null &&
        center.folderUrl === null && { hostname, hostnameToken: newHostnameToken() }),
      updatedAt: sql`now()`,
    })
    .where(eq(helpCenter.workspaceId, workspaceId));
}

const entryPath = (path: string | null) => (path === null ? null : normalPath(path));

/** What the import knows of an entry before it writes it. */
interface Arriving {
  sourceId: string;
  path: string | null;
  groupId: string;
  locale: string;
  /** The IDs of its other translations. */
  translationIds: string[];
  /** For an article with no address: what the import wrote for its words. */
  importedHash?: string;
}
/** Where an entry goes: its row here, if it has one, and the group it shares with its translations. */
interface Place {
  id: string | null;
  groupId: string;
  /** Another page here has its address. Two pages cannot share one, so this one gets a new one. */
  isPathTaken: boolean;
  /** The team deleted it here after an earlier import, so it stays out. */
  isDeletedHere: boolean;
}

/**
 * Finds the place of each entry. A tool may give a page a new ID, as Crisp does for one that moves to
 * another folder, so a page of the same account at the same address is the same page. A draft has no
 * address, so its words tell.
 */
async function placesOf(
  tx: Transaction,
  table: typeof article | typeof helpCollection,
  scope: JobScope,
  rows: Arriving[],
): Promise<Map<string, Place>> {
  const { workspaceId } = scope;
  const arriving = new Set(rows.map((row) => row.sourceId));
  const paths = rows.flatMap(({ path }) => path ?? []);
  const hashes = rows.flatMap(({ importedHash }) => importedHash ?? []);
  const found = await tx
    .select({
      id: table.id,
      sourceId: table.sourceId,
      path: table.path,
      groupId: table.groupId,
      importedHash: table.importedHash,
    })
    .from(table)
    .where(
      and(
        eq(table.workspaceId, workspaceId),
        or(
          inArray(
            table.sourceId,
            rows.flatMap((row) => [row.sourceId, ...row.translationIds]),
          ),
          inArray(table.path, paths),
          and(isNull(table.path), inArray(table.importedHash, hashes)),
        ),
      ),
    );
  // Also the ones that the team wrote here, which have no ID in the tool.
  const members = await tx
    .select({ groupId: table.groupId, locale: table.locale })
    .from(table)
    .where(
      and(
        eq(table.workspaceId, workspaceId),
        inArray(table.groupId, [...new Set([...rows, ...found].map((one) => one.groupId))]),
      ),
    );
  const deleted = await tx
    .select({ sourceId: helpDeleted.sourceId, path: helpDeleted.path })
    .from(helpDeleted)
    .where(
      and(
        eq(helpDeleted.workspaceId, workspaceId),
        or(inArray(helpDeleted.sourceId, [...arriving]), inArray(helpDeleted.path, paths)),
      ),
    );
  const isOfAccount = (sourceId: string | null) => sourceId?.startsWith(sourceIdOf(scope, ""));
  const bySource = new Map(found.map((one) => [one.sourceId, one]));
  const byPath = new Map(found.map((one) => [one.path, one]));
  const groups = new Map(found.map((one) => [one.sourceId, one.groupId]));
  const drafts = new Map(
    found.flatMap((one) => (one.path === null ? [[one.importedHash, one] as const] : [])),
  );
  const filled = new Set(members.map((one) => `${one.groupId} ${one.locale}`));
  const movedIds = new Set<string>();
  return new Map(
    rows.map((row): [string, Place] => {
      const atPath = row.path === null ? undefined : byPath.get(row.path);
      const before = atPath ?? drafts.get(row.importedHash ?? "");
      const isMoved =
        isOfAccount(before?.sourceId ?? null) &&
        !arriving.has(before?.sourceId ?? "") &&
        // 2 drafts may have the same words.
        !movedIds.has(before?.id ?? "");
      const now = bySource.get(row.sourceId) ?? (isMoved ? before : undefined);
      if (isMoved && now === before) movedIds.add(before?.id ?? "");
      let groupId = now?.groupId;
      if (groupId === undefined) {
        const [shared = row.groupId] = row.translationIds.flatMap((one) => groups.get(one) ?? []);
        // Another page already fills the group in this language, so this one stands alone.
        groupId = filled.has(`${shared} ${row.locale}`) ? randomUUID() : shared;
      }
      groups.set(row.sourceId, groupId);
      filled.add(`${groupId} ${row.locale}`);
      return [
        row.sourceId,
        {
          id: now?.id ?? null,
          groupId,
          isPathTaken: atPath !== undefined && atPath.id !== now?.id,
          isDeletedHere:
            now === undefined &&
            deleted.some(
              (one) =>
                one.sourceId === row.sourceId ||
                (one.path !== null && one.path === row.path && isOfAccount(one.sourceId)),
            ),
        },
      ];
    }),
  );
}

/** The categories here with these IDs in the old tool. */
async function categoryIds(tx: Transaction, workspaceId: string, sourceIds: string[]) {
  if (sourceIds.length === 0) return new Map<string | null, string>();
  const rows = await tx
    .select({ id: helpCollection.id, sourceId: helpCollection.sourceId })
    .from(helpCollection)
    .where(
      and(eq(helpCollection.workspaceId, workspaceId), inArray(helpCollection.sourceId, sourceIds)),
    );
  return new Map(rows.map((row) => [row.sourceId, row.id]));
}

/** The parts that an article and a category share, with the IDs as this workspace keeps them. */
const entryOf = (scope: JobScope, item: Of<"helpArticle"> | Of<"helpCategory">) => ({
  sourceId: sourceIdOf(scope, item.sourceId),
  groupId: groupIdOf(scope, item.groupSourceId),
  translationIds: (item.translationSourceIds ?? []).map((one) => sourceIdOf(scope, one)),
  path: entryPath(item.path),
});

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
          ...entryOf(scope, item),
          parentSourceId:
            item.parentSourceId === null ? null : sourceIdOf(scope, item.parentSourceId),
          name: item.name.trim().slice(0, CATEGORY_NAME_MAX) || "-",
          description: item.description.trim().slice(0, DESCRIPTION_MAX),
        })),
    );
    if (rows.length === 0) continue;
    const places = await placesOf(tx, helpCollection, scope, rows);
    const parents = await categoryIds(
      tx,
      workspaceId,
      rows.flatMap((row) => row.parentSourceId ?? []),
    );
    const ids = [...places.values()].flatMap(({ id }) => id ?? []);
    const known = new Map(
      ids.length === 0
        ? []
        : (
            await tx
              .select()
              .from(helpCollection)
              .where(
                and(eq(helpCollection.workspaceId, workspaceId), inArray(helpCollection.id, ids)),
              )
          ).map((row) => [row.id, row]),
    );
    const values = rows.flatMap((row) => {
      const place = places.get(row.sourceId);
      if (place === undefined) return [];
      if (place.isDeletedHere) {
        out.skipped.push({ name: row.name, reason: "deleted_here" });
        return [];
      }
      const now = known.get(place.id ?? "");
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
          groupId: place.groupId,
          position: now?.position ?? row.position,
          parentId: now !== undefined ? now.parentId : (parents.get(row.parentSourceId) ?? null),
          name,
          description,
          path: now?.path ?? (place.isPathTaken ? null : row.path),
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
          sourceId: sql`excluded.source_id`,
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

/** Whether everyone can read it there, so it may be public here. */
const isShownBy = (item: Of<"helpArticle">) => item.isPublished && !item.isRestricted;

/**
 * Articles come in, or take the old help center's current words, unless the team edited or deleted
 * them here. Answers the old addresses of articles that have another one here.
 */
async function writeArticles(
  tx: Transaction,
  scope: JobScope,
  items: Of<"helpArticle">[],
  images: Map<string, string>,
  out: Written,
): Promise<Of<"helpRedirect">[]> {
  const { workspaceId } = scope;
  if (items.length === 0) return [];
  const center = await readCenter(tx, workspaceId);
  const bases = center === null ? [] : oldBases(center);
  const skip = (name: string, reason: SkipReason) => out.skipped.push(skippedEntry(name, reason));
  const rows = distinct(
    items.map((item) => ({
      ...item,
      ...entryOf(scope, item),
      isPublished: isShownBy(item),
      title: item.title.trim().slice(0, ARTICLE_TITLE_MAX) || "-",
      description: item.description.trim().slice(0, DESCRIPTION_MAX),
      body: movedBody(item.body, images, bases).trim(),
    })),
  ).filter((row) => {
    if (row.body.length > ARTICLE_BODY_MAX) skip(row.title, "too_long");
    // An empty draft holds nothing to bring. A page that readers see is one to look at.
    else if (row.body === "" && row.isPublished) skip(row.title, "empty");
    return row.body !== "" && row.body.length <= ARTICLE_BODY_MAX;
  });
  if (rows.length === 0) return [];
  const places = await placesOf(
    tx,
    article,
    scope,
    rows.map((row) => ({
      ...row,
      ...(row.path === null && { importedHash: articleHash(row, row.isPublished) }),
    })),
  );
  const ids = [...places.values()].flatMap(({ id }) => id ?? []);
  const known = new Map(
    ids.length === 0
      ? []
      : (
          await tx
            .select()
            .from(article)
            .where(and(eq(article.workspaceId, workspaceId), inArray(article.id, ids)))
        ).map((row) => [row.id, row]),
  );
  const categories = await categoryIds(
    tx,
    workspaceId,
    rows.flatMap(({ categorySourceId }) =>
      categorySourceId === null ? [] : [sourceIdOf(scope, categorySourceId)],
    ),
  );
  let room = ARTICLES_MAX - (await tx.$count(article, eq(article.workspaceId, workspaceId)));
  let added = 0;
  // Published there, and not for everyone.
  const restricted = new Set(
    items.flatMap((item) =>
      item.isPublished && item.isRestricted ? [sourceIdOf(scope, item.sourceId)] : [],
    ),
  );
  const forwards: Of<"helpRedirect">[] = [];
  const values = rows.flatMap((row) => {
    const place = places.get(row.sourceId);
    if (place === undefined) return [];
    if (place.isDeletedHere) {
      skip(row.title, "deleted_here");
      return [];
    }
    const now = known.get(place.id ?? "");
    if (row.isRestricted && now != null && now.publishedAt !== null) {
      // Its new words may be for some people only, and a draft would take a live page away.
      skip(row.title, "stays_public");
      return [];
    }
    if (restricted.has(row.sourceId)) skip(row.title, "not_public");
    if (now === undefined) {
      if (room <= 0) {
        skip(row.title, "article_limit");
        return [];
      }
      room -= 1;
      added += 1;
      if (place.isPathTaken) skip(row.title, "address_taken");
    }
    if (row.isPublished && row.path === null && now?.path == null) {
      skip(row.title, "address_unknown");
    }
    if (now?.path != null && row.path !== null && now.path !== row.path && !place.isPathTaken) {
      forwards.push({ kind: "helpRedirect", path: row.path, target: now.path });
    }
    const isEdited =
      now !== undefined && now.importedHash !== articleHash(now, now.publishedAt !== null);
    if (isEdited && articleHash(row, row.isPublished) !== now.importedHash) {
      skip(row.title, "edited_here");
    }
    const words = isEdited ? now : row;
    for (const url of toolFilesIn(words.body)) skip(url, "file_stays");
    const updatedAt = row.updatedAt ?? new Date();
    return [
      {
        workspaceId,
        id: now?.id ?? randomUUID(),
        sourceId: row.sourceId,
        locale: row.locale,
        groupId: place.groupId,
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
        path: now?.path ?? (place.isPathTaken ? null : row.path),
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
          sourceId: sql`excluded.source_id`,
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
    const shown = new Set(values.flatMap((row) => imageIdsIn(row.body)));
    const hadOthers = [...known.values()].some((row) =>
      imageIdsIn(row.body).some((id) => !shown.has(id)),
    );
    if (hadOthers) await dropUnusedImages(tx, workspaceId);
  }
  if (added > 0) out.counts.helpCenter = (out.counts.helpCenter ?? 0) + added;
  return forwards;
}

/** Keeps the old addresses, for the check that opens each one and compares it with the page here. */
async function writeOldPages(tx: Transaction, workspaceId: string, items: Imported[]) {
  const pages = new Map<string, string>();
  const add = (path: string | null, title: string) => {
    const normal = entryPath(path);
    if (normal !== null) pages.set(normal, title.trim().slice(0, ARTICLE_TITLE_MAX));
  };
  for (const item of ofKind(items, "helpRedirect")) add(item.path, item.path);
  for (const item of ofKind(items, "helpPage")) add(item.path, item.title);
  for (const item of ofKind(items, "helpCategory")) add(item.path, item.name);
  for (const item of ofKind(items, "helpArticle")) if (isShownBy(item)) add(item.path, item.title);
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

/**
 * Writes a page's part of the help center, with `images` by the address each had. The transaction
 * holds `lockHelpCenter`.
 */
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
  const forwards = await writeArticles(tx, scope, articles, images, out);
  await writeRedirects(tx, workspaceId, [...forwards, ...ofKind(items, "helpRedirect")]);
  await writeOldPages(tx, workspaceId, items);
  if (articles.length > 0) await givePaths(tx, workspaceId);
}
