import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { MiddlewareHandler } from "hono";
import { accepts } from "./static-files.ts";

const gzipped = promisify(gzip);

/** A smaller answer fits in the first packets of a connection anyway. */
const MIN_BYTES = 4096;

/**
 * Sends a route's JSON gzipped. Only for an answer that holds no secret, such as a key, a token or a
 * signed link, because the size of a compressed answer can give away text next to words that an
 * attacker chose (the BREACH attack). The attacker must also cause many such answers. A session
 * cookie goes along when another site opens a link, so a browser's request is compressed only when
 * it comes from this server's own pages. The mobile apps and API clients send no Sec-Fetch-Site.
 */
export const gzipJson: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.status !== 200) return;
  c.header("vary", "Accept-Encoding, Sec-Fetch-Site", { append: true });
  if (!accepts(c.req.header("accept-encoding"), "gzip")) return;
  if ((c.req.header("sec-fetch-site") ?? "same-origin") !== "same-origin") return;
  const plain = new Uint8Array(await c.res.arrayBuffer());
  const isLarge = plain.length >= MIN_BYTES;
  c.res = new Response(isLarge ? new Uint8Array(await gzipped(plain)) : plain, c.res);
  if (isLarge) c.header("content-encoding", "gzip");
};
