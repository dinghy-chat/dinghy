// The widget and the operator app send messages, images and files the same way, so they share this.

/** crypto.randomUUID exists only on secure pages, and a host site can be plain HTTP. */
export function newClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Safari ends the composition before this keydown, and then reports only keyCode 229. */
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Enter sends only where a mouse or trackpad is present. On a phone, the keyboard's return key
 * starts a new line and the Send button sends, as in Messages.
 */
export function enterSends(): boolean {
  return matchMedia("(any-pointer: fine)").matches;
}

/** The server's answers for an upload that no retry can fix. */
export const REFUSED = [400, 413, 507];
/** A broken image asks for new URLs at most this often, so one deleted file cannot cause a loop. */
export const REFRESH_LIMIT_MS = 60_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
/** The other files people may send, by extension. The server checks their first bytes too. */
export const FILE_EXTENSIONS = [
  "pdf",
  "txt",
  "csv",
  "log",
  "json",
  "zip",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "mp4",
  "mov",
] as const;
export type FileExtension = (typeof FILE_EXTENSIONS)[number];

const isFileExtension = (value: string): value is FileExtension =>
  (FILE_EXTENSIONS as readonly string[]).includes(value);

/** A name's extension in lower case, when it is one that people may send. */
export function fileExtension(name: string): FileExtension | null {
  const dot = name.lastIndexOf(".");
  const extension = name.slice(dot + 1).toLowerCase();
  return dot > 0 && isFileExtension(extension) ? extension : null;
}

/** The file picker's `accept`: images, and the other files when this side may send them. */
export const acceptedFiles = (filesAllowed: boolean) =>
  [...IMAGE_TYPES, ...(filesAllowed ? FILE_EXTENSIONS.map((one) => `.${one}`) : [])].join(",");

export const isImage = (file: File) => IMAGE_TYPES.includes(file.type);

/**
 * Draws an image file inside a canvas, centered, for a picked file's thumbnail. A canvas, as the
 * operator app's content policy loads no blob: images. It returns a cleanup that skips a late draw.
 */
export function drawThumbnail(target: HTMLCanvasElement, file: File): () => void {
  let active = true;
  if (typeof createImageBitmap === "function") {
    void createImageBitmap(file)
      .then((bitmap) => {
        if (active) {
          const scale = Math.min(target.width / bitmap.width, target.height / bitmap.height);
          const w = bitmap.width * scale;
          const h = bitmap.height * scale;
          target
            .getContext("2d")
            ?.drawImage(bitmap, (target.width - w) / 2, (target.height - h) / 2, w, h);
        }
        bitmap.close();
      })
      .catch(() => {});
  }
  return () => {
    active = false;
  };
}

/** The longest edge the server keeps. A larger image it resizes anyway, after the whole upload. */
const MAX_IMAGE_EDGE_PX = 2560;
/** A smaller photo goes as it is: resizing it would save little of the upload. */
const SHRINK_FROM_BYTES = 1024 * 1024;
const JPEG_QUALITY = 0.85;

/**
 * A phone's photo, resized to the edge the server keeps before it goes: a 12-megapixel photo of
 * about 4 MB becomes a few hundred KB, which matters on a phone's data. A PNG keeps its
 * transparency, so only a JPEG changes. Any failure sends the original, which the server resizes.
 */
export async function shrinkImage(file: File): Promise<Blob> {
  if (file.type !== "image/jpeg" || file.size < SHRINK_FROM_BYTES) return file;
  try {
    // The photo's EXIF orientation, which a canvas would lose.
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_IMAGE_EDGE_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    // With no context the canvas stays blank, which must never go in the photo's place.
    if (context === null) {
      bitmap.close();
      return file;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const smaller = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );
    return smaller !== null && smaller.size < file.size ? smaller : file;
  } catch {
    return file;
  }
}

/** Why the server would refuse this file, as a text key both apps define, or null. */
export function uploadProblem(
  file: File,
  filesAllowed: boolean,
): "imageWrongType" | "imageTooLarge" | "fileWrongType" | "fileTooLarge" | null {
  if (isImage(file)) return file.size > MAX_IMAGE_BYTES ? "imageTooLarge" : null;
  if (!filesAllowed) return "imageWrongType";
  if (fileExtension(file.name) === null) return "fileWrongType";
  return file.size > MAX_FILE_BYTES ? "fileTooLarge" : null;
}

/**
 * What to tell about an upload the server refused, by its error code, as a text key both apps
 * define. A full workspace is the caller's own text.
 */
export function refusalProblem(code: string | null, file: File) {
  if (code === "too_large") return isImage(file) ? "imageTooLarge" : "fileTooLarge";
  // The browser called it an image, and the server could not read it as one.
  if (isImage(file)) return "imageFailed";
  if (code === "type_not_allowed") return "fileWrongType";
  // The widget's files were turned off after it loaded.
  if (code === "not_an_image") return "imageWrongType";
  return "imageFailed";
}

/** A file's size as both apps show it beside its name, such as 340 kB or 2.4 MB, or 2,4 Mo in French. */
export function fileSize(bytes: number, locale: Intl.LocalesArgument): string {
  const kilobytes = bytes / 1024;
  const isSmall = kilobytes < 1024;
  const digits = isSmall ? 0 : 1;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: isSmall ? "kilobyte" : "megabyte",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(isSmall ? Math.max(1, kilobytes) : kilobytes / 1024);
}

/**
 * Saves a file through a blob URL, and answers the server's status. A link cannot do it: a browser
 * ignores `download` on a link to another origin and opens the address instead, and an old address
 * is gone.
 */
async function saveFile(url: string, name: string): Promise<number> {
  const response = await fetch(url);
  if (response.ok) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href));
  }
  return response.status;
}

/**
 * A click on a file's link. A URL lives 15 minutes, so when the server says this one expired, it
 * asks once for a new one and saves with it. The device's clock does not decide, as it can be
 * wrong. Any other failure ends the click, and the visitor or operator can click again.
 */
export async function saveWithRefresh(
  url: string,
  name: string,
  newUrl: () => Promise<string>,
): Promise<void> {
  try {
    if ((await saveFile(url, name)) === 404) await saveFile(await newUrl(), name);
  } catch {
    // The network failed. Nothing to tell: the link stays, and another click tries again.
  }
}

/**
 * A file link's URLs, starting from the one the link shows. offer() takes each new one. wait()
 * answers the URL after the one that expired: the current one when it changed already, since
 * another file's refresh can come before this file's 404, or else the next one offered, after
 * asking for it. It never answers the expired URL or an empty one.
 */
export function urlWaiter(shown: string) {
  let current = shown;
  let expired = "";
  // A second click's wait replaces the first one's, which then never saves.
  let resolveNext = (_url: string) => {};
  return {
    offer(url: string) {
      current = url;
      if (url && url !== expired) resolveNext(url);
    },
    wait(stale: string, askForUrls: () => void): Promise<string> {
      expired = stale;
      return new Promise((resolve) => {
        if (current && current !== stale) return resolve(current);
        resolveNext = resolve;
        askForUrls();
      });
    },
  };
}

/**
 * Adds a confirmed line in commit order. Pending lines have no seq yet, and stay last. Lines nearly
 * always arrive in order, so it looks for the place from the end, and a replay sorts nothing.
 */
export function inCommitOrder<L extends { seq: bigint | null }>(others: L[], line: L): L[] {
  const confirmed = others.filter((other) => other.seq !== null);
  const seq = line.seq ?? 0n;
  let at = confirmed.length;
  while (at > 0 && (confirmed[at - 1]?.seq ?? 0n) > seq) at -= 1;
  confirmed.splice(at, 0, line);
  return [...confirmed, ...others.filter((other) => other.seq === null)];
}
