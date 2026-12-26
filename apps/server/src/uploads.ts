import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import type { Logger } from "pino";
import sharp, { type OutputInfo, type Sharp } from "sharp";
import type { App } from "./app.ts";
import { attachment, importedFile } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { failure, NOT_FOUND, safeErrorFields } from "./errors.ts";
import {
  allowedFileName,
  downloadDisposition,
  FILE_TYPE,
  FILE_TYPES_TEXT,
  startsWith,
} from "./files.ts";
import { StorageFullError } from "./limits.ts";
import {
  ImageSchema,
  type NewAttachment,
  type NewImage,
  type StoredAttachment,
  type StoredImage,
} from "./messages.ts";
import { type ObjectStore, smallKey } from "./storage.ts";
import { MINUTE_MS } from "./time.ts";

/** Whether a database call failed with its outcome unknown, because the connection went away. */
export function lostConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // Drizzle wraps the driver's error in its own, with the original as the cause.
  if (error.cause !== undefined && lostConnection(error.cause)) return true;
  const code = (error as { code?: unknown }).code;
  // A refused connection never reached the server, so nothing was committed.
  if (code === "ECONNREFUSED" || code === "57P03") return false;
  // 08 is Postgres's connection class, 57P a server shutdown, and E… Node's socket errors.
  if (typeof code === "string" && /^(08|57P|E)/.test(code)) return true;
  // pg's message when the ROLLBACK after a dropped commit cannot run. It has no code.
  return /connection terminated|connection.*closed|not queryable/i.test(error.message);
}

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
/**
 * A chat image's longest side once stored. A 12-megapixel photo then takes 380 KB instead of
 * 2.3 MB, and encodes in about 90 ms instead of 145. Text in a screenshot of a large screen stays
 * readable.
 */
const MAX_IMAGE_EDGE_PX = 2560;
/**
 * The bytes one instance holds in uploads at once. It counts bytes and not connections, because a
 * stalled connection holds almost nothing and must not block anyone else's upload.
 */
const MAX_BUFFERED_BYTES = 4 * MAX_FILE_BYTES;
/** One workspace's share of that, so one workspace's visitors cannot block every other's. */
const MAX_WORKSPACE_BUFFERED_BYTES = 2 * MAX_FILE_BYTES;
/**
 * The images waiting to decode. The byte budget cannot limit this, because a tiny file can decode
 * to 16 megapixels, and they would otherwise queue up behind each other for minutes.
 */
const MAX_WAITING_TO_DECODE = 4;
export const MAX_UPLOADS_PER_ADDRESS = 3;
// A slow phone can take minutes over 10 MB, but it keeps sending. Progress is what counts, or one
// byte every so often would hold the budget for the whole of READ_TOTAL_MS.
const READ_IDLE_MS = 30_000;
const READ_PROGRESS_BYTES = 64 * 1024;
const READ_TOTAL_MS = 5 * MINUTE_MS;
const URL_LIFETIME_SECONDS = 15 * 60;
const URL_BUCKET_SECONDS = 5 * 60;
/** Its own key, so an attachment's signature never opens an imported file, or the reverse. */
const IMPORTED_PURPOSE = "imported-file-url";

// Decoding is the expensive part, and images take turns, so one thread per image is enough.
sharp.concurrency(1);
// A cache would keep decoded images in memory after the response.
sharp.cache(false);

// One image decodes at a time in this process. A chain of promises is the whole queue.
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const run = turn.then(work, work);
  turn = run.catch(() => undefined);
  return run;
};

const OUTPUT = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;
type Format = keyof typeof OUTPUT;

export type Refusal =
  | "not_an_image"
  | "type_not_allowed"
  | "too_many_pixels"
  | "too_large"
  | "busy"
  | "too_slow"
  | "storage_full";

/**
 * The format from an upload's first bytes, or null for anything else. libvips has loaders for many
 * formats (SVG, HEIF, TIFF, PDF and more), and this keeps every other loader away from untrusted bytes.
 */
export function imageFormat(bytes: Uint8Array): Format | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  // "RIFF", a 4-byte size, then "WEBP".
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "webp";
  }
  return null;
}

interface ProcessedImage {
  data: Uint8Array;
  contentType: string;
  width: number;
  height: number;
}

/**
 * Decodes an upload and encodes it again with `encode`, which drops any payload hidden in it. The
 * format comes from the bytes, never from a file name or a header. Removing the metadata would
 * remove the orientation too, so the image is turned upright first.
 */
async function reencode(
  bytes: Uint8Array,
  encode: (image: Sharp, format: Format) => Sharp,
): Promise<{ data: Buffer; info: OutputInfo; format: Format } | Refusal> {
  const expected = imageFormat(bytes);
  if (expected === null) return "not_an_image";
  try {
    // limitInputPixels stops a small file that decodes to a huge image, before it decodes.
    const input = () => sharp(bytes, { limitInputPixels: MAX_PIXELS, animated: false });
    const { format } = await input().metadata();
    if (format !== expected) return "not_an_image";
    const { data, info } = await encode(input().rotate(), expected).toBuffer({
      resolveWithObject: true,
    });
    return { data, info, format: expected };
  } catch (error) {
    return error instanceof Error && error.message.includes("pixel limit")
      ? "too_many_pixels"
      : "not_an_image";
  }
}

/** Checks an image, shrinks a large one, and encodes it again in its own format. */
export async function processImage(bytes: Uint8Array): Promise<ProcessedImage | Refusal> {
  const done = await reencode(bytes, (image, format) =>
    image
      .resize(MAX_IMAGE_EDGE_PX, MAX_IMAGE_EDGE_PX, { fit: "inside", withoutEnlargement: true })
      .toFormat(format),
  );
  if (typeof done === "string") return done;
  return {
    data: done.data,
    contentType: OUTPUT[done.format],
    width: done.info.width,
    height: done.info.height,
  };
}

/**
 * As wide as the widget draws a picture on a phone: 300 CSS pixels, at 3 device pixels each. At 720
 * the small text in a screenshot looked soft there.
 */
const SMALL_WIDTH_PX = 900;
const SMALL_TYPE = OUTPUT.webp;
/**
 * The largest small copy worth keeping, as a share of the full picture's bytes. The storage limit
 * counts only the full picture, so this also bounds what a workspace stores beyond its limit.
 */
const SMALL_MAX_SHARE = 0.5;
/** A store that is slow for the copy must not hold up the picture, which works without one. */
const SMALL_PUT_TIMEOUT_MS = 5_000;

/** The small copy of a processed picture, or null when it would save too little or cannot be made. */
export async function smallCopy(processed: Uint8Array): Promise<Uint8Array | null> {
  try {
    const small = await sharp(processed)
      // The width only: a chat draws a tall picture as wide as any other.
      .resize({ width: SMALL_WIDTH_PX, withoutEnlargement: true })
      .webp({ quality: 75, effort: 2 })
      .toBuffer();
    return small.byteLength <= processed.byteLength * SMALL_MAX_SHARE ? small : null;
  } catch {
    return null;
  }
}

/**
 * Stores an upload under a new key, with the small copy of a picture that has one, and answers
 * whether the copy is there. The copy goes first, so nothing is written under a key once its full
 * object is there. A failed copy fails nothing. A failed upload removes both.
 */
export async function putWithSmall(
  store: ObjectStore,
  key: string,
  data: Uint8Array,
  contentType: string,
  small: Uint8Array | null,
): Promise<boolean> {
  const hasSmall =
    small !== null &&
    (await store
      .put(smallKey(key), small, SMALL_TYPE, AbortSignal.timeout(SMALL_PUT_TIMEOUT_MS))
      .then(
        () => true,
        () => false,
      ));
  try {
    await store.put(key, data, contentType);
  } catch (error) {
    // Not awaited: a store that does not answer would hold the upload's bytes for longer.
    void store.delete(key).catch(() => undefined);
    throw error;
  }
  return hasSmall;
}

/** A logo or an operator's picture: public, small, and always WebP. */
export const PUBLIC_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const PUBLIC_IMAGE_TYPE = OUTPUT.webp;
export const PUBLIC_IMAGE_TOO_LARGE = failure("too_large", "This image is over 2 MB.");
const LOGO_SIZE_PX = 256;
const PICTURE_SIZE_PX = 128;

/** Checks a public image, then resizes it and encodes it as WebP. */
async function processPublicImage(
  bytes: Uint8Array,
  resize: (image: Sharp) => Sharp,
): Promise<Buffer | Refusal> {
  const done = await inTurn(() => reencode(bytes, (image) => resize(image).webp()));
  return typeof done === "string" ? done : done.data;
}

/** A logo shrinks to fit a 256-pixel square. */
export const processLogo = (bytes: Uint8Array) =>
  processPublicImage(bytes, (image) =>
    image.resize(LOGO_SIZE_PX, LOGO_SIZE_PX, { fit: "inside", withoutEnlargement: true }),
  );

/** A picture fills a 128-pixel square, cut from its middle. */
export const processPicture = (bytes: Uint8Array) =>
  processPublicImage(bytes, (image) => image.resize(PICTURE_SIZE_PX, PICTURE_SIZE_PX));

/**
 * A link preview's thumbnail fills a 112-pixel square, cut from its middle. Its turn is skipped
 * once `signal` fires, as the preview no longer waits for it.
 */
export const THUMBNAIL_SIZE_PX = 112;
let waitingThumbnails = 0;
export const processThumbnail = async (bytes: Uint8Array, signal: AbortSignal) => {
  // A preview that gave up still holds its image in the queue, so the queue has a limit too.
  if (waitingThumbnails >= MAX_WAITING_TO_DECODE) return "busy";
  waitingThumbnails += 1;
  const done = await inTurn(async () =>
    signal.aborted
      ? ("too_slow" as const)
      : reencode(bytes, (image) => image.resize(THUMBNAIL_SIZE_PX, THUMBNAIL_SIZE_PX).webp()),
  ).finally(() => {
    waitingThumbnails -= 1;
  });
  return typeof done === "string" ? done : done.data;
};

/** The checked bytes of an upload, before they are stored. */
type Checked = { data: Uint8Array; contentType: string } & (
  | { type: "image"; width: number; height: number; small: Uint8Array | null }
  | { type: "file"; name: string }
);

/** Images and the other files people send in the chat. */
export interface Uploads {
  /**
   * Reads, checks and stores an image or a file, then hands it to `commit`. The object stays if
   * `commit` created a message, and goes away if it did not, as on a retry, or if `commit` failed.
   * `filename` is the name the sender gave a file, or null where only images may come.
   */
  receive<T extends { created: boolean }>(
    request: Request,
    workspaceId: string,
    commit: (upload: NewAttachment) => Promise<T>,
    clientAddress: string,
    filename: string | null,
  ): Promise<{ result: T } | { refused: Refusal }>;
  /** As `receive`, for bytes already in memory, such as an email's attachment. */
  receiveBytes<T extends { created: boolean }>(
    bytes: Uint8Array,
    workspaceId: string,
    commit: (upload: NewAttachment) => Promise<T>,
    filename: string | null,
  ): Promise<{ result: T } | { refused: Refusal }>;
  /** As `receive`, for a link preview's thumbnail, which the server made and signed. */
  keepThumbnail<T extends { created: boolean }>(
    webp: Uint8Array,
    workspaceId: string,
    commit: (upload: NewImage) => Promise<T>,
  ): Promise<{ result: T } | { refused: Refusal }>;
  url(workspaceId: string, attachmentId: string): string;
  verify(workspaceId: string, attachmentId: string, expires: string, signature: string): boolean;
  /** As `url`, for a file an import brought, which its own route serves with its own key. */
  importedUrl(workspaceId: string, fileId: string): string;
  verifyImported(workspaceId: string, fileId: string, expires: string, signature: string): boolean;
  /** Signs a link preview, so a reply can carry it back unchanged. */
  signPreview(value: string): string;
  verifyPreview(value: string, signature: string): boolean;
  store: ObjectStore;
  /** The separate origin that serves uploads, from UPLOADS_ORIGIN, or undefined to use the app's. */
  origin: string | undefined;
}

interface UploadsOptions {
  store: ObjectStore;
  secret: string;
  publicUrl: string;
  /**
   * A separate origin for uploads, such as https://files.example.com. Their URLs then
   * use it, and the file route answers only there, so a file can never run in the app's origin.
   */
  origin?: string | undefined;
  readIdleMs?: number;
  /** The clock that URLs expire by, which a browser test moves forward. */
  now?: () => number;
}

export function createUploads({
  store,
  secret,
  publicUrl,
  origin,
  readIdleMs = READ_IDLE_MS,
  now = () => Date.now(),
}: UploadsOptions): Uploads {
  const filesOrigin = origin === undefined ? undefined : new URL(origin).origin;
  let buffered = 0;
  let waitingToDecode = 0;
  const bufferedByWorkspace = new Map<string, number>();
  const uploadsByAddress = new Map<string, number>();

  const hmac = (purpose: string, value: string) =>
    createHmac("sha256", `dinghy-${purpose}:${secret}`).update(value).digest("base64url");
  const sign = (
    workspaceId: string,
    attachmentId: string,
    expires: string,
    purpose = "image-url",
  ) => hmac(purpose, `${workspaceId}/${attachmentId}/${expires}`);
  const matches = (expected: string, signature: string) => {
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(Buffer.from(expected), given);
  };

  /**
   * Only bytes that start as a PNG, JPEG or WebP reach sharp, and they stay images whatever their
   * name. Any other file is stored as it came, so SVG, TIFF and PDF never reach sharp's loaders.
   */
  const check = async (bytes: Uint8Array, filename: string | null): Promise<Checked | Refusal> => {
    if (imageFormat(bytes) === null) {
      if (filename === null) return "not_an_image";
      const name = allowedFileName(filename, bytes);
      return name === null
        ? "type_not_allowed"
        : { type: "file", name, data: bytes, contentType: FILE_TYPE };
    }
    if (bytes.byteLength > MAX_BYTES) return "too_large";
    if (waitingToDecode >= MAX_WAITING_TO_DECODE) return "busy";
    waitingToDecode += 1;
    return inTurn(async () => {
      const processed = await processImage(bytes);
      if (typeof processed === "string") return processed;
      return { type: "image" as const, ...processed, small: await smallCopy(processed.data) };
    }).finally(() => {
      waitingToDecode -= 1;
    });
  };

  /** Stores checked bytes, then hands them to `commit`, as `receive` says. */
  const storeChecked = async <U extends { contentType: string }, T extends { created: boolean }>(
    data: Uint8Array,
    small: Uint8Array | null,
    upload: U,
    workspaceId: string,
    commit: (
      stored: U & {
        attachmentId: string;
        storageKey: string;
        byteSize: number;
        hasSmall: boolean;
      },
    ) => Promise<T>,
  ): Promise<{ result: T } | { refused: Refusal }> => {
    const attachmentId = randomUUID();
    const storageKey = `${workspaceId}/${attachmentId}`;
    const hasSmall = await putWithSmall(store, storageKey, data, upload.contentType, small);
    const discard = () => store.delete(storageKey).catch(() => undefined);
    const result = await commit({
      ...upload,
      attachmentId,
      storageKey,
      byteSize: data.byteLength,
      hasSmall,
    }).catch(async (error: unknown) => {
      // A failed commit frees the object, or one stored as its workspace was purged would stay
      // in the store for good. A lost connection is the exception: the commit may have
      // landed, and a retry then returns that message, so its object must stay.
      if (!lostConnection(error)) await discard();
      // Over the plan's storage, found under the workspace lock: a refusal like the others.
      if (error instanceof StorageFullError) return null;
      throw error;
    });
    if (result === null) return { refused: "storage_full" };
    if (!result.created) await discard();
    return { result };
  };

  const signedUrl = (path: string, purpose: string, workspaceId: string, id: string) => {
    // The same for URL_BUCKET_SECONDS, so the browser's cache serves an image it already has.
    // Each URL still lives at least URL_LIFETIME_SECONDS from when it is handed out.
    const bucket = Math.floor(now() / 1000 / URL_BUCKET_SECONDS) * URL_BUCKET_SECONDS;
    const expires = String(bucket + URL_BUCKET_SECONDS + URL_LIFETIME_SECONDS);
    const signature = sign(workspaceId, id, expires, purpose);
    const base = filesOrigin ?? publicUrl.replace(/\/$/, "");
    return `${base}/v1/${path}/${workspaceId}/${id}?expires=${expires}&signature=${signature}`;
  };
  const verifySigned = (
    purpose: string,
    workspaceId: string,
    id: string,
    expires: string,
    signature: string,
  ) => {
    if (!/^\d{1,12}$/.test(expires) || Number(expires) < now() / 1000) return false;
    return matches(sign(workspaceId, id, expires, purpose), signature);
  };

  /** Checks and stores the bytes, then hands them to `commit`, as `receive` says. */
  const keep = async <T extends { created: boolean }>(
    bytes: Uint8Array,
    workspaceId: string,
    commit: (upload: NewAttachment) => Promise<T>,
    filename: string | null,
  ): Promise<{ result: T } | { refused: Refusal }> => {
    const checked = await check(bytes, filename);
    if (typeof checked === "string") return { refused: checked };
    if (checked.type === "file") {
      const { data, ...upload } = checked;
      return storeChecked(data, null, upload, workspaceId, commit);
    }
    const { data, small, ...upload } = checked;
    return storeChecked(data, small, upload, workspaceId, commit);
  };

  return {
    store,
    origin: filesOrigin,
    keepThumbnail: (webp, workspaceId, commit) =>
      storeChecked(
        webp,
        null,
        {
          type: "image",
          contentType: PUBLIC_IMAGE_TYPE,
          width: THUMBNAIL_SIZE_PX,
          height: THUMBNAIL_SIZE_PX,
        } as const,
        workspaceId,
        commit,
      ),
    receiveBytes(bytes, workspaceId, commit, filename) {
      if (bytes.byteLength > MAX_FILE_BYTES) return Promise.resolve({ refused: "too_large" });
      return keep(bytes, workspaceId, commit, filename);
    },
    async receive(request, workspaceId, commit, clientAddress, filename) {
      // Per address, because a few slow uploads could otherwise fill the budget that every
      // workspace on this server shares.
      const fromAddress = uploadsByAddress.get(clientAddress) ?? 0;
      if (fromAddress >= MAX_UPLOADS_PER_ADDRESS) return { refused: "busy" };
      uploadsByAddress.set(clientAddress, fromAddress + 1);
      let held = 0;
      const budget = (bytes: number) => {
        const ours = bufferedByWorkspace.get(workspaceId) ?? 0;
        if (buffered + bytes > MAX_BUFFERED_BYTES) return false;
        if (ours + bytes > MAX_WORKSPACE_BUFFERED_BYTES) return false;
        buffered += bytes;
        bufferedByWorkspace.set(workspaceId, ours + bytes);
        held += bytes;
        return true;
      };
      try {
        const bytes = await readBody(request, budget, readIdleMs);
        if (typeof bytes === "string") return { refused: bytes };
        return await keep(bytes, workspaceId, commit, filename);
      } finally {
        const uploads = (uploadsByAddress.get(clientAddress) ?? 1) - 1;
        if (uploads > 0) uploadsByAddress.set(clientAddress, uploads);
        else uploadsByAddress.delete(clientAddress);
        buffered -= held;
        const remaining = (bufferedByWorkspace.get(workspaceId) ?? 0) - held;
        if (remaining > 0) bufferedByWorkspace.set(workspaceId, remaining);
        else bufferedByWorkspace.delete(workspaceId);
      }
    },
    url: (workspaceId, attachmentId) => signedUrl("files", "image-url", workspaceId, attachmentId),
    verify: (workspaceId, attachmentId, expires, signature) =>
      verifySigned("image-url", workspaceId, attachmentId, expires, signature),
    importedUrl: (workspaceId, fileId) =>
      signedUrl("imported-files", IMPORTED_PURPOSE, workspaceId, fileId),
    verifyImported: (workspaceId, fileId, expires, signature) =>
      verifySigned(IMPORTED_PURPOSE, workspaceId, fileId, expires, signature),
    signPreview: (value) => hmac("link-preview", value),
    verifyPreview: (value, signature) => matches(hmac("link-preview", value), signature),
  };
}

/** Reads the body up to the limit, counting each chunk against the shared budget. */
async function readBody(
  request: Request,
  budget: (bytes: number) => boolean,
  idleMs: number,
): Promise<Uint8Array | Refusal> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_FILE_BYTES) return "too_large";
  const reader = request.body?.getReader();
  if (reader === undefined) return "not_an_image";
  const startedAt = Date.now();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    let lastProgressAt = startedAt;
    let sinceProgress = 0;
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const stalled = new Promise<"stalled">((resolve) => {
        timer = setTimeout(() => resolve("stalled"), idleMs);
      });
      // The timer is cleared each time, or the race would keep every chunk alive until it fired.
      const next = await Promise.race([reader.read(), stalled]).finally(() => clearTimeout(timer));
      const now = Date.now();
      if (next === "stalled" || now - startedAt > READ_TOTAL_MS) return "too_slow";
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_FILE_BYTES) return "too_large";
      if (!budget(next.value.byteLength)) return "busy";
      chunks.push(next.value);
      sinceProgress += next.value.byteLength;
      if (sinceProgress >= READ_PROGRESS_BYTES) {
        sinceProgress = 0;
        lastProgressAt = now;
      } else if (now - lastProgressAt > idleMs) {
        return "too_slow";
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}

const REFUSALS: Record<Refusal, { status: 400 | 408 | 413 | 503 | 507; message: string }> = {
  not_an_image: { status: 400, message: "Send a PNG, JPEG or WebP image." },
  type_not_allowed: {
    status: 400,
    message: `Send a PNG, JPEG or WebP image, or a file of one of these types: ${FILE_TYPES_TEXT}.`,
  },
  too_many_pixels: { status: 400, message: "This image is over 16 megapixels." },
  too_large: { status: 413, message: "An image can be up to 5 MB, and another file up to 10 MB." },
  too_slow: { status: 408, message: "The upload took too long." },
  busy: { status: 503, message: "Too many uploads at once. Try again." },
  storage_full: { status: 507, message: "This workspace has no room for more images or files." },
};

export function refuseUpload(c: Context, refusal: Refusal) {
  const { status, message } = REFUSALS[refusal];
  if (refusal === "busy") c.header("retry-after", "1");
  // biome-ignore lint/suspicious/noExplicitAny: the routes declare these statuses.
  return c.json(failure(refusal, message), status) as any;
}

/** The routes that the image origin serves: uploads, and the logos and pictures of public-images.ts. */
const FILES_HOST_PATH =
  /^\/v1\/((imported-)?files\/[^/]+\/[^/]+|widget\/[^/]+\/logo|pictures\/[^/]+)$/;

/** The only types the route shows in place. An HTML or SVG body never goes out, whatever is stored. */
const SERVED_TYPES = new Set<string>(Object.values(OUTPUT));

const ImageAttachmentSchema = z
  .object({ type: z.literal("image"), ...ImageSchema.shape })
  .openapi("ImageAttachment");

const FileAttachmentSchema = z
  .object({
    type: z.literal("file"),
    // A download, never shown in place.
    url: z.string(),
    // Cleaned to letters, digits and a few marks, up to 100 characters.
    name: z.string(),
    // In bytes.
    size: z.number(),
  })
  .openapi("FileAttachment");

// Deleted after 12 months, on Dinghy Cloud.
const RemovedAttachmentSchema = z
  .object({ type: z.enum(["image", "file"]), removed: z.literal(true) })
  .openapi("RemovedAttachment");

/** A message's image or file, or what is left of one that was removed. */
export const AttachmentSchema = z
  .union([ImageAttachmentSchema, FileAttachmentSchema, RemovedAttachmentSchema])
  .openapi("Attachment");

/** What a signed file URL adds to ask for the small copy. The signature covers both. */
const SMALL_QUERY = { name: "size", value: "small" };

/** An image as the API shows it, with signed URLs in place of its stored ID. */
export function imageView(
  uploads: Uploads,
  workspaceId: string,
  { attachmentId, width, height, hasSmall }: StoredImage,
): z.infer<typeof ImageSchema> {
  const url = uploads.url(workspaceId, attachmentId);
  return {
    url,
    ...(hasSmall && { previewUrl: `${url}&${SMALL_QUERY.name}=${SMALL_QUERY.value}` }),
    width,
    height,
  };
}

/** The attachment as the API shows it, with a signed URL in place of its stored ID. */
export function attachmentView(
  uploads: Uploads | undefined,
  workspaceId: string,
  attachment: StoredAttachment | null,
) {
  if (attachment === null || "removed" in attachment) return attachment;
  if (uploads === undefined) return null;
  if (attachment.type === "image") {
    return { type: attachment.type, ...imageView(uploads, workspaceId, attachment) };
  }
  const { attachmentId, ...shown } = attachment;
  return { ...shown, url: uploads.url(workspaceId, attachmentId) };
}

const STORE_FAILED = failure("busy", "The file could not be read. Try again.");

/**
 * Serves an image or a file to anyone with a current signed URL, because an <img> or a download
 * link cannot send a bearer token. Only a client that could read the message gets the URL, and it
 * expires in 15 minutes. A file only ever goes out as a download, so it never runs in a browser.
 *
 * With a separate image origin, that origin serves this route and the public images and nothing else,
 * and the app's origin does not serve them. Register this before every other route.
 */
export function registerUploadFiles(app: App, db: Database, uploads: Uploads, logger: Logger) {
  const uuid = z.uuid();
  const filesHost = uploads.origin === undefined ? undefined : new URL(uploads.origin).host;
  const onFilesHost = (url: string) => new URL(url).host === filesHost;
  if (filesHost !== undefined) {
    app.use("*", async (c, next) => {
      const isFile = FILES_HOST_PATH.test(c.req.path);
      if (
        onFilesHost(c.req.url) &&
        !(isFile && (c.req.method === "GET" || c.req.method === "HEAD"))
      ) {
        return c.json(NOT_FOUND, 404);
      }
      await next();
    });
  }
  // The apps read a file to save it. The signed URL is the only key, and no cookie goes along. Every
  // answer has it, a 404 too, so a page on another origin can tell an expired URL from a failure.
  for (const path of ["/v1/files/*", "/v1/imported-files/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.res.headers.set("access-control-allow-origin", "*");
    });
  }

  /**
   * Sends a stored object: an image in place, any other file as a download. With `wantsSmall`, an
   * image goes as its small copy, or in full when the store has none, as after a restore.
   */
  const serve = async (c: Context, row: StoredObject | undefined, wantsSmall = false) => {
    if (row === undefined) return c.json(NOT_FOUND, 404);
    const shown =
      row.filename !== null
        ? { "content-type": FILE_TYPE, "content-disposition": downloadDisposition(row.filename) }
        : SERVED_TYPES.has(row.contentType)
          ? { "content-type": row.contentType, "content-disposition": "inline" }
          : null;
    if (shown === null) return c.json(NOT_FOUND, 404);
    const headers = {
      ...shown,
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "referrer-policy": "no-referrer",
    };
    // Hono drops a HEAD response's body without closing it, so a HEAD gets none.
    const isHead = c.req.method === "HEAD";
    if (wantsSmall && row.filename === null) {
      const small = await uploads.store.get(smallKey(row.storageKey)).catch(() => null);
      if (small !== null) {
        // No row keeps the copy's length, so it goes without one.
        const smallHeaders = { ...headers, "content-type": SMALL_TYPE };
        if (!isHead) return c.body(small, 200, smallHeaders);
        await small.cancel();
        return c.body(null, 200, smallHeaders);
      }
    }
    const fullHeaders = { ...headers, "content-length": String(row.byteSize) };
    if (isHead) return c.body(null, 200, fullHeaders);
    // A stream, so slow readers of a large file cannot hold it in memory many times over.
    const contents = await uploads.store.get(row.storageKey).catch((error: unknown) => {
      logger.error(safeErrorFields(error), "could not read an image or a file");
      return undefined;
    });
    // A failed read is not an expired URL, so an app does not ask for new ones and save it later.
    if (contents === undefined) return c.json(STORE_FAILED, 503);
    if (contents === null) return c.json(NOT_FOUND, 404);
    return c.body(contents, 200, fullHeaders);
  };

  /** The route's IDs and signature, or null when they do not check. */
  const signed = (c: Context, verify: Uploads["verify"], idParam: string) => {
    const workspaceId = c.req.param("workspaceId") ?? "";
    const id = c.req.param(idParam) ?? "";
    const expires = c.req.query("expires") ?? "";
    const signature = c.req.query("signature") ?? "";
    const valid =
      uuid.safeParse(workspaceId).success &&
      uuid.safeParse(id).success &&
      verify(workspaceId, id, expires, signature);
    return valid ? { workspaceId, id } : null;
  };

  app.get("/v1/files/:workspaceId/:attachmentId", async (c) => {
    if (filesHost !== undefined && !onFilesHost(c.req.url)) return c.json(NOT_FOUND, 404);
    const found = signed(c, uploads.verify, "attachmentId");
    if (found === null) return c.json(NOT_FOUND, 404);
    const { workspaceId, id } = found;
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({
          storageKey: attachment.storageKey,
          contentType: attachment.contentType,
          byteSize: attachment.byteSize,
          filename: attachment.filename,
        })
        .from(attachment)
        .where(and(eq(attachment.workspaceId, workspaceId), eq(attachment.id, id))),
    );
    return serve(c, row, c.req.query(SMALL_QUERY.name) === SMALL_QUERY.value);
  });

  // An imported message's file. Only an operator who reads that message gets the URL.
  app.get("/v1/imported-files/:workspaceId/:fileId", async (c) => {
    if (filesHost !== undefined && !onFilesHost(c.req.url)) return c.json(NOT_FOUND, 404);
    const found = signed(c, uploads.verifyImported, "fileId");
    if (found === null) return c.json(NOT_FOUND, 404);
    const { workspaceId, id } = found;
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({
          storageKey: importedFile.storageKey,
          contentType: importedFile.contentType,
          byteSize: importedFile.byteSize,
          filename: importedFile.name,
        })
        .from(importedFile)
        .where(and(eq(importedFile.workspaceId, workspaceId), eq(importedFile.id, id))),
    );
    return serve(c, row);
  });
}

interface StoredObject {
  storageKey: string;
  contentType: string;
  byteSize: number;
  filename: string | null;
}
