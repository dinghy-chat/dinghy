import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { helpImage, storageDeletion } from "../db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "../db/tenant.ts";
import type { Limits } from "../limits.ts";
import type { ObjectStore } from "../storage.ts";
import { processImage, type Refusal } from "../uploads.ts";
import { lockHelpCenter } from "./center.ts";

const GIF_TYPE = "image/gif";
const GIF_PIXELS_MAX = 16_000_000;

export interface CheckedImage {
  data: Uint8Array;
  contentType: string;
  width: number;
  height: number;
}

const isGif = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 6))
    .toString("latin1")
    .match(/^GIF8[79]a$/) !== null;

/**
 * An image of an article, encoded again as a chat's image is. A GIF stays as it came, because a
 * help article often shows steps with one, and encoding its frames would take seconds. It goes out
 * only as image/gif, in a sandbox, so nothing hidden in it can run.
 */
export async function checkImage(bytes: Uint8Array): Promise<CheckedImage | Refusal> {
  if (!isGif(bytes)) return processImage(bytes);
  const found = await sharp(bytes, { limitInputPixels: GIF_PIXELS_MAX })
    .metadata()
    .catch(() => null);
  if (found === null || found.format !== "gif" || !found.width || !found.height) {
    return "not_an_image";
  }
  return { data: bytes, contentType: GIF_TYPE, width: found.width, height: found.height };
}

const helpImageKey = (workspaceId: string) => `${workspaceId}/help-${randomUUID()}`;

/**
 * Stores a checked image, and answers its row, or null when the workspace has no room for it. An
 * import says where it found the image, so its next run does not store it again.
 */
export async function keepImage(
  db: Database,
  store: ObjectStore,
  limits: Limits,
  workspaceId: string,
  image: CheckedImage,
  sourceUrl: string | null = null,
): Promise<{ id: string; width: number; height: number } | null> {
  const storageKey = helpImageKey(workspaceId);
  const byteSize = image.data.byteLength;
  await store.put(storageKey, image.data, image.contentType);
  let kept: { id: string } | undefined;
  try {
    kept = await withWorkspace(db, workspaceId, async (tx) => {
      if (!(await limits.mayStore(tx, workspaceId, byteSize))) return undefined;
      const { width, height, contentType } = image;
      const [row] = await tx
        .insert(helpImage)
        .values({ workspaceId, storageKey, byteSize, width, height, contentType, sourceUrl })
        .returning({ id: helpImage.id });
      return row;
    });
  } finally {
    if (kept === undefined) await store.delete(storageKey);
  }
  return kept === undefined ? null : { id: kept.id, width: image.width, height: image.height };
}

/**
 * Until then, an image may belong to an article that someone still writes, in a tab open for days.
 * `help_images_due` has the same time.
 */
const isOld = sql`${helpImage.createdAt} < now() - interval '7 days'`;

/**
 * Counts images as new from now. Call it for the ones that a change took out of a page, because
 * someone may still write a translation that shows them. The worker deletes them later.
 */
export async function renewImages(
  tx: Transaction,
  workspaceId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(helpImage)
    .set({ createdAt: sql`now()`, checkedAt: null })
    .where(and(eq(helpImage.workspaceId, workspaceId), inArray(helpImage.id, ids)));
}

/** Deletes the old images that no article shows, and that are not the photo of the design. */
async function dropUnusedImages(tx: Transaction, workspaceId: string): Promise<void> {
  const dropped = await tx
    .delete(helpImage)
    .where(
      and(
        eq(helpImage.workspaceId, workspaceId),
        isOld,
        sql`not exists (
          select 1 from (
            select distinct (regexp_matches(a.body, 'image:([0-9a-f-]{36})', 'g'))[1] as id
            from article as a where a.workspace_id = ${workspaceId}
          ) as shown where shown.id = ${helpImage.id}::text)`,
        sql`not exists (
          select 1 from help_center as c
          where c.workspace_id = ${workspaceId} and c.design->>'headerImageId' = ${helpImage.id}::text)`,
      ),
    )
    .returning({ storageKey: helpImage.storageKey });
  if (dropped.length > 0) {
    await tx
      .insert(storageDeletion)
      .values(dropped.map(({ storageKey }) => ({ workspaceId, storageKey })));
  }
}

const IMAGES_PER_STEP = 1000;

/**
 * Looks once at each image 7 days after it came or left an article, and deletes the ones that no
 * article shows.
 */
export async function dropAbandonedImages(finder: Database, db: Database): Promise<void> {
  const due = await finder.execute<{ workspace_id: string }>(
    sql`select workspace_id from help_images_due(${IMAGES_PER_STEP})`,
  );
  for (const { workspace_id: workspaceId } of due.rows) {
    await withWorkspace(db, workspaceId, async (tx) => {
      await lockHelpCenter(tx, workspaceId);
      await dropUnusedImages(tx, workspaceId);
      await tx
        .update(helpImage)
        .set({ checkedAt: sql`now()` })
        .where(and(eq(helpImage.workspaceId, workspaceId), isNull(helpImage.checkedAt), isOld));
    });
  }
}
