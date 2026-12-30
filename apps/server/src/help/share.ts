import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import sharp, { type OverlayOptions } from "sharp";
import type { HelpDesign } from "../../../../packages/widget/src/help-design.ts";
import { createTurns } from "../turns.ts";
import { contrast, hexOf, luminance, mixed, NAVY } from "./design.ts";

// The picture that shows with a page's link in a chat or on a social network. It has the page's
// title and the team's logo, beside shapes of the page's own.

export const SHARE_SIZE = { width: 1200, height: 630 };
/** Change it with the look, so no cache keeps the old one. */
const LOOK = 1;

const EDGE = 64;
const TITLE_WIDTH = 640;
/** From the logo to the title. */
const TITLE_GAP = 44;
const LOGO_PX = 104;
/** From the logo to the name. */
const LOGO_GAP = 24;
const NAME_WIDTH = TITLE_WIDTH - LOGO_PX - LOGO_GAP;
/** A text takes the first size it fits in. */
const TITLE_SIZES_PX = [124, 104, 88, 76, 66, 58];
const NAME_SIZES_PX = [60, 40];

/** sharp reads no WOFF2, so these are the heading fonts again: 1 weight, with Latin letters. */
const SHARE_FONTS: Record<HelpDesign["font"], { file: string; family: string; leading: number }> = {
  system: { file: "share-sans.ttf", family: "Dinghy Share Sans", leading: 1.04 },
  sans: { file: "share-sans.ttf", family: "Dinghy Share Sans", leading: 1.04 },
  serif: { file: "share-serif.ttf", family: "Dinghy Share Serif", leading: 1.36 },
  rounded: { file: "share-rounded.ttf", family: "Dinghy Share Rounded", leading: 1.08 },
};
/** The letters that all of them have. */
const LETTERS =
  /^[\u0020-\u007e\u00a0-\u0131\u0134-\u0148\u014a-\u017e\u01a0\u01a1\u01af\u01b0\u0218-\u021b\u1ea0-\u1ef9\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]+$/;

/** A text without what no font here has and nobody misses, or null when it has other letters. */
function drawable(text: string): string | null {
  const plain = text
    .normalize("NFC")
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, "")
    .replaceAll("→", ">")
    .replace(/\s+/g, " ")
    .trim();
  return LETTERS.test(plain) ? plain : null;
}

export interface Share {
  /** What names the page: an article's ID, a category's ID or, for a home page, its language. */
  id: string;
  title: string;
  /** The team's name, or null when these fonts cannot write it. */
  name: string | null;
  logoUpdatedAt: Date | null;
  color: string | null;
  widgetColor: string | null;
  font: HelpDesign["font"];
}

/** What a page's picture shows, or null when the title has letters that these fonts lack. */
export function shareOf(
  frame: { center: { name: string }; primary: string | null; logoUpdatedAt: Date | null },
  design: HelpDesign,
  page: { id: string; title: string },
): Share | null {
  const title = drawable(page.title);
  if (title === null) return null;
  return {
    id: page.id,
    title,
    name: drawable(frame.center.name),
    logoUpdatedAt: frame.logoUpdatedAt,
    color: design.color,
    widgetColor: frame.primary,
    font: design.font,
  };
}

/** Changes with anything that the picture shows. */
export const shareVersion = (share: Share): string =>
  createHash("sha256")
    .update(JSON.stringify([LOOK, share]))
    .digest("base64url")
    .slice(0, 12);
export const sharePath = (share: Share): string =>
  `/_/share/${share.id}.jpg?v=${shareVersion(share)}`;

const xml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

interface Drawn {
  input: Buffer;
  width: number;
  height: number;
}

async function words(
  text: string,
  look: { font: HelpDesign["font"]; size: number; width: number; wrap: "word" | "word-char" },
): Promise<Drawn> {
  const { file, family, leading } = SHARE_FONTS[look.font];
  const { data, info } = await sharp({
    text: {
      // 1024 units of letter spacing are 1 point, which is 1 pixel at 72 dpi.
      text: `<span foreground="#ffffff" letter_spacing="${Math.round(look.size * -0.025 * 1024)}" line_height="${leading / 1.3}">${xml(text)}</span>`,
      font: `${family} ${look.size}`,
      fontfile: fileURLToPath(new URL(`fonts/${file}`, import.meta.url)),
      width: look.width,
      dpi: 72,
      rgba: true,
      wrap: look.wrap,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

/** A text in the largest size that fits, with lines of about the same length. */
async function fitted(
  text: string,
  font: HelpDesign["font"],
  sizes: number[],
  room: { width: number; height: number },
): Promise<Drawn> {
  const smallest = Math.min(...sizes);
  // Only the smallest size breaks a word, when it is longer than a line.
  const at = (part: string, size: number, width = room.width) =>
    words(part, { font, size, width, wrap: size === smallest ? "word-char" : "word" });
  const fits = (one: Drawn) => one.width <= room.width && one.height <= room.height;
  for (const size of sizes) {
    let best = await at(text, size);
    if (!fits(best)) continue;
    // Narrower until it would need 1 more line, so the last line does not hold 1 word.
    for (const share of [0.88, 0.76]) {
      const narrow = await at(text, size, Math.round(room.width * share));
      if (narrow.height > best.height || narrow.width > room.width * share) break;
      best = narrow;
    }
    return best;
  }
  let short = text;
  for (;;) {
    // Whole words, unless the text is 1 long one.
    const cut = short.slice(0, Math.floor(short.length * 0.9));
    short = cut.replace(/\s+\S*$/, "") || cut;
    const drawn = await at(`${short}…`, smallest);
    if (fits(drawn) || short.length < 10) return drawn;
  }
}

/** Enough pixels to know a logo's colors. */
const LOOKED_AT_PX = 48;

/** What a logo is like: its main color when it has a clear one, and what it can stand on. */
async function readLogo(image: Uint8Array) {
  const data = await sharp(image)
    .resize(LOOKED_AT_PX, LOOKED_AT_PX, { fit: "fill" })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  const groups = new Map<number, number[]>();
  let opaque = 0;
  let light = 0;
  for (let at = 0; at < data.length; at += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = data.subarray(at, at + 4);
    if (alpha < 200) continue;
    opaque += 1;
    light += luminance(hexOf([r, g, b]));
    if (Math.max(r, g, b) - Math.min(r, g, b) < 70) continue;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    groups.set(key, [...(groups.get(key) ?? []), at]);
  }
  const main = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  const sum = (part: number) => main.reduce((all, at) => all + (data[at + part] ?? 0), 0);
  return {
    color:
      main.length < opaque * 0.12 ? null : hexOf([0, 1, 2].map((part) => sum(part) / main.length)),
    // A square or round icon has its own ground. A bare mark needs one.
    hasGround: opaque >= LOOKED_AT_PX ** 2 * 0.75,
    isLight: light / Math.max(opaque, 1) > 0.6,
  };
}

/** The colors of a picture: the team's own, and a dark one that goes with it. */
function colorsOf(share: Share, logoColor: string | null) {
  const main = share.color ?? logoColor ?? share.widgetColor ?? NAVY;
  const own = [share.color, share.widgetColor].find((one) => one != null && luminance(one) < 0.04);
  const dark = own ?? mixed(main, "#0c0f10", luminance(main) > 0.4 ? 0.06 : 0.3);
  return { main, dark };
}

/** The logo as an icon, on a ground of its own if it is a bare mark. */
async function logoIcon(
  image: Uint8Array,
  { hasGround, isLight }: { hasGround: boolean; isLight: boolean },
): Promise<Buffer> {
  const inner = hasGround ? LOGO_PX : Math.round(LOGO_PX * 0.72);
  const mark = await sharp(image)
    .resize(inner, inner, { fit: "contain", background: "#0000" })
    .png()
    .toBuffer();
  const corners = `<svg xmlns="http://www.w3.org/2000/svg" width="${LOGO_PX}" height="${LOGO_PX}"><rect width="100%" height="100%" rx="${Math.round(LOGO_PX * 0.24)}"/></svg>`;
  return sharp({
    create: {
      width: LOGO_PX,
      height: LOGO_PX,
      channels: 4,
      background: hasGround ? "#0000" : isLight ? "#1a1f1e" : "#ffffff",
    },
  })
    .composite([{ input: mark }, { input: Buffer.from(corners), blend: "dest-in" }])
    .png()
    .toBuffer();
}

const TILE = 158;
const TILE_COLUMNS = 3;
const TILE_ROWS = 4;

/** Shapes from the page's ID, so each page has its own and always the same. */
function shapes(id: string, { main, dark }: { main: string; dark: string }): string {
  const shown = contrast(main, dark) >= 1.8 ? main : mixed("#ffffff", dark, 0.5);
  const faint = mixed("#ffffff", dark, 0.17);
  const colors =
    luminance(shown) > 0.4
      ? [shown, shown, "#ffffff", faint]
      : [shown, shown, mixed(shown, "#ffffff", 0.4), "#ffffff"];
  const random = createHash("sha512").update(id).digest();
  const half = TILE / 2;
  const quarter = `M0 0H${TILE}A${TILE} ${TILE} 0 0 1 0 ${TILE}Z`;
  const drawn = Array.from({ length: TILE_COLUMNS * TILE_ROWS }, (_, index) => {
    const [kind = 0, one = 0, other = 0, turn = 0] = random.subarray(index * 4, index * 4 + 4);
    const color = colors[one % colors.length] ?? shown;
    const second = colors.filter((each) => each !== color);
    const over = second[other % second.length] ?? dark;
    const shape = [
      `<path d="${quarter}" fill="${color}"/>`,
      `<circle cx="${half}" cy="${half}" r="${half}" fill="${color}"/>`,
      `<rect width="${TILE}" height="${TILE}" fill="${color}"/><path d="${quarter}" fill="${over}"/>`,
      `<path d="M0 0A${half} ${half} 0 0 0 ${TILE} 0ZM0 ${half}A${half} ${half} 0 0 0 ${TILE} ${half}Z" fill="${color}"/>`,
      `<path d="M0 0H${TILE}L0 ${TILE}Z" fill="${color}"/>`,
    ][kind % 5];
    const x = SHARE_SIZE.width - TILE * (TILE_COLUMNS - (index % TILE_COLUMNS));
    const y = TILE * Math.floor(index / TILE_COLUMNS);
    return `<g transform="translate(${x} ${y}) rotate(${(turn % 4) * 90} ${half} ${half})">${shape}</g>`;
  });
  return drawn.join("");
}

async function draw(share: Share, logo: Uint8Array | null): Promise<Buffer> {
  const { width, height } = SHARE_SIZE;
  const known = logo === null ? null : await readLogo(logo);
  const colors = colorsOf(share, known?.color ?? null);
  const layers: OverlayOptions[] = [];
  if (logo !== null && known !== null) {
    layers.push({ input: await logoIcon(logo, known), left: EDGE, top: EDGE });
  }
  if (share.name !== null) {
    const name = await fitted(share.name, share.font, NAME_SIZES_PX, {
      width: NAME_WIDTH,
      height: LOGO_PX,
    });
    layers.push({
      input: name.input,
      left: logo === null ? EDGE : EDGE + LOGO_PX + LOGO_GAP,
      top: Math.round(EDGE + (LOGO_PX - name.height) / 2),
    });
  }
  const title = await fitted(share.title, share.font, TITLE_SIZES_PX, {
    width: TITLE_WIDTH,
    height: height - EDGE * 2 - LOGO_PX - TITLE_GAP,
  });
  // As far from the logo as from the lower edge.
  const top = Math.round((EDGE + LOGO_PX + height - title.height) / 2);
  layers.push({ input: title.input, left: EDGE, top });
  const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${colors.dark}"/>${shapes(share.id, colors)}</svg>`;
  return sharp(Buffer.from(base))
    .composite(layers)
    .flatten({ background: colors.dark })
    .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

const inTurn = createTurns();
const WAITING_MAX = 8;
let waiting = 0;

/** Draws a page's picture as a JPEG, one at a time, or answers null when too many wait. */
export async function drawShare(share: Share, logo: Uint8Array | null): Promise<Buffer | null> {
  if (waiting >= WAITING_MAX) return null;
  waiting += 1;
  return inTurn(() => draw(share, logo)).finally(() => {
    waiting -= 1;
  });
}
