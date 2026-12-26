import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Context } from "hono";
import { contentHash } from "../../../packages/widget/content-hash.ts";

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);

/** For a file whose URL carries its hash: a new release changes the URL. */
export const VERSIONED_CACHE = "public, max-age=31536000, immutable";

/** A file kept in memory with its compressed forms, which are never made per request. */
export type StaticFile = {
  raw: Uint8Array<ArrayBuffer>;
  br: Uint8Array<ArrayBuffer> | null;
  gzip: Uint8Array<ArrayBuffer> | null;
  /** From the contents, so a changed file gets a new ETag and a new versioned URL. */
  hash: string;
};

// The image of a release never changes its files, so each is read once per process.
const files = new Map<string, Promise<StaticFile | null>>();

// Fonts and PNGs are compressed already.
const isText = (type: string) =>
  type.startsWith("text/") || type.includes("json") || type.includes("svg");

// On the thread pool, since the best brotli takes seconds for the operator app's bundle.
const COMPRESS = {
  br: (raw: Uint8Array) =>
    brotli(raw, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    }),
  gz: (raw: Uint8Array) => gzipped(raw, { level: constants.Z_BEST_COMPRESSION }),
};
type Form = keyof typeof COMPRESS;

/** The name holds the contents' hash, so a file that changed never gets an older one's forms. */
const formPath = (path: string, hash: string, form: Form) => `${path}.${hash}.${form}`;

/** Writes the compressed forms beside a build's files, for the image, whose start then reads them. */
export async function writeCompressed(directory: string): Promise<void> {
  const names = await readdir(directory);
  await Promise.all(
    names
      .filter((name) => /\.(js|css|json|svg|webmanifest)$/.test(name))
      .map(async (name) => {
        const path = join(directory, name);
        const raw = await readFile(path);
        const write = async (form: Form) =>
          writeFile(formPath(path, contentHash(raw), form), await COMPRESS[form](raw));
        await Promise.all([write("br"), write("gz")]);
      }),
  );
}

async function load(path: string, type: string): Promise<StaticFile | null> {
  const raw = await readFile(path).catch(() => null);
  if (raw === null) return null;
  const hash = contentHash(raw);
  if (!isText(type)) return { raw, br: null, gzip: null, hash };
  // Development and the tests have no written forms, so there it compresses.
  const compressed = async (form: Form) =>
    (await readFile(formPath(path, hash, form)).catch(() => null)) ?? COMPRESS[form](raw);
  const [br, gz] = await Promise.all([compressed("br"), compressed("gz")]);
  // Copied out of zlib's buffers, whose type allows shared memory that a response body may not use.
  const smaller = (bytes: Buffer) => (bytes.length < raw.length ? new Uint8Array(bytes) : null);
  return { raw, br: smaller(br), gzip: smaller(gz), hash };
}

/** Reads a file once and keeps it. A missing file is looked for again on the next request. */
export function staticFile(path: string, type: string): Promise<StaticFile | null> {
  const known = files.get(path);
  if (known !== undefined) return known;
  const loading = load(path, type).catch(() => null);
  files.set(path, loading);
  void loading.then((file) => {
    if (file === null) files.delete(path);
  });
  return loading;
}

/** Whether an Accept-Encoding header takes a coding, which `q=0` refuses. */
export function accepts(header: string | undefined, coding: string): boolean {
  return (header ?? "").split(",").some((part) => {
    const [name = "", ...params] = part.split(";").map((piece) => piece.trim());
    if (name.toLowerCase() !== coding) return false;
    const quality = params.find((param) => param.startsWith("q="));
    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

/** Sends the smallest form the client takes, or 304 when it holds this form already. */
export function sendStatic(
  c: Context,
  file: StaticFile,
  headers: Record<string, string>,
): Response {
  const acceptEncoding = c.req.header("accept-encoding");
  const [body, coding] =
    file.br !== null && accepts(acceptEncoding, "br")
      ? [file.br, "br"]
      : file.gzip !== null && accepts(acceptEncoding, "gzip")
        ? [file.gzip, "gzip"]
        : [file.raw, null];
  // Each form has its own strong ETag, because their bytes differ.
  const etag = `"${file.hash}${coding === null ? "" : `-${coding}`}"`;
  const compressible = file.br !== null || file.gzip !== null;
  const common = {
    ...headers,
    etag,
    ...(compressible && { vary: "Accept-Encoding" }),
  };
  const held = (c.req.header("if-none-match") ?? "")
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""));
  if (held.includes(etag) || held.includes("*")) return c.body(null, 304, common);
  return c.body(body, 200, { ...common, ...(coding !== null && { "content-encoding": coding }) });
}
