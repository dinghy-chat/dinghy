import { createRoute, z } from "@hono/zod-openapi";
import { eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import type { App } from "./app.ts";
import { operatorPicture } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { errorAnswer, INVALID, NOT_FOUND } from "./errors.ts";
import { PUBLIC_IMAGE_TYPE, STORE_FAILED, type Uploads } from "./uploads.ts";
import { PUBLIC_KEY } from "./workspaces.ts";

/** The address carries the upload's time, so an image can stay in any cache for good. */
const CACHE_FOREVER = "public, max-age=31536000, immutable";

/** The addresses of the public images. Each is null when there is no image. */
export interface ImageUrls {
  logo(publicKey: string, updatedAt: Date | null): string | null;
  picture(operatorId: string, updatedAt: Date | null): string | null;
  /** An image of a help article, which never changes. */
  article(publicKey: string, imageId: string): string;
}

/** Addresses on `origin`: the image origin when there is one, as for every user image. */
export function imageUrls(origin: string): ImageUrls {
  const base = origin.replace(/\/$/, "");
  const at = (path: string, updatedAt: Date | null) =>
    updatedAt === null ? null : `${base}${path}?v=${updatedAt.getTime()}`;
  return {
    logo: (publicKey, updatedAt) => at(`/v1/widget/${publicKey}/logo`, updatedAt),
    picture: (operatorId, updatedAt) => at(`/v1/pictures/${operatorId}`, updatedAt),
    article: (publicKey, imageId) => `${base}/v1/widget/${publicKey}/article-images/${imageId}`,
  };
}

const imageAnswer = {
  description: "The image. Its address changes with each upload, so it caches for a year.",
  content: { [PUBLIC_IMAGE_TYPE]: { schema: z.string().openapi({ format: "binary" }) } },
};
const version = z.object({ v: z.string().optional() });

const logoRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/logo",
  summary: "Get the workspace's logo, as WebP. Use the address that the widget's appearance gives.",
  request: { params: z.object({ key: z.string() }), query: version },
  responses: {
    200: imageAnswer,
    404: errorAnswer("not_found: the key is unknown, its workspace is deleted, or it has no logo"),
  },
});

const pictureRoute = createRoute({
  method: "get",
  path: "/v1/pictures/{operatorId}",
  summary: "Get an operator's picture, as WebP. Use the address that a member or a message gives.",
  request: { params: z.object({ operatorId: z.uuid() }), query: version },
  responses: {
    200: imageAnswer,
    ...INVALID,
    404: errorAnswer("not_found: this operator has no picture"),
  },
});

const articleImageRoute = createRoute({
  method: "get",
  path: "/v1/widget/{key}/article-images/{imageId}",
  summary: "Get an image of a help article. Use the address that the article gives.",
  request: { params: z.object({ key: z.string(), imageId: z.uuid() }) },
  responses: {
    200: {
      description: "The image. It never changes, so it caches for a year.",
      content: {
        "image/*": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    ...INVALID,
    404: errorAnswer("not_found: there is no such image"),
    503: errorAnswer("busy: the storage did not answer. Try again"),
  },
});

/**
 * The logo, the help articles' images and the operators' pictures, to anyone, because an <img> sends no Origin and no token,
 * and these images are public. With a separate image origin, only that origin serves them. Register
 * this before the widget routes, whose access check would refuse a logo.
 */
export function registerPublicImages(
  app: App,
  db: Database,
  uploads: Pick<Uploads, "origin" | "store"> | undefined,
) {
  const filesHost = uploads?.origin === undefined ? undefined : new URL(uploads.origin).host;
  const isElsewhere = (c: Context) =>
    filesHost !== undefined && new URL(c.req.url).host !== filesHost;
  const serve = async (c: Context, read: () => Promise<Uint8Array | null>) => {
    if (isElsewhere(c)) return c.json(NOT_FOUND, 404);
    const data = await read();
    if (data === null) return c.json(NOT_FOUND, 404);
    return c.body(new Uint8Array(data), 200, {
      "content-type": PUBLIC_IMAGE_TYPE,
      "content-length": String(data.byteLength),
      "cache-control": CACHE_FOREVER,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
    }) as never;
  };

  app.openapi(logoRoute, (c) =>
    serve(c, async () => {
      const { key } = c.req.valid("param");
      if (!PUBLIC_KEY.test(key)) return null;
      // Any workspace that is not deleted, as its dashboard shows the logo while the widget is off.
      const result = await db.execute<{ data: Buffer }>(
        sql`select data from workspace_logo_by_key(${key})`,
      );
      return result.rows[0]?.data ?? null;
    }),
  );

  app.openapi(articleImageRoute, async (c) => {
    const { key, imageId } = c.req.valid("param");
    if (uploads === undefined || isElsewhere(c) || !PUBLIC_KEY.test(key)) {
      return c.json(NOT_FOUND, 404);
    }
    const found = await db.execute<{
      storage_key: string;
      content_type: string;
      byte_size: string;
    }>(sql`select * from help_image_by_key(${key}, ${imageId})`);
    const row = found.rows[0];
    if (row === undefined) return c.json(NOT_FOUND, 404);
    const headers = {
      "content-type": row.content_type,
      "content-length": row.byte_size,
      "cache-control": CACHE_FOREVER,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
    };
    // Hono drops a HEAD response's body without closing it, so a HEAD gets none.
    if (c.req.method === "HEAD") return c.body(null, 200, headers) as never;
    const contents = await uploads.store.get(row.storage_key).catch(() => undefined);
    if (contents === undefined) return c.json(STORE_FAILED, 503);
    if (contents === null) return c.json(NOT_FOUND, 404);
    return c.body(contents, 200, headers) as never;
  });

  app.openapi(pictureRoute, (c) =>
    serve(c, async () => {
      const { operatorId } = c.req.valid("param");
      // Global, as the operator is. An account's delete removes its picture.
      const [row] = await db
        .select({ data: operatorPicture.data })
        .from(operatorPicture)
        .where(eq(operatorPicture.operatorId, operatorId));
      return row?.data ?? null;
    }),
  );
}
