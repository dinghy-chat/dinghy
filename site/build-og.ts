/**
 * Renders a 1200x630 share image for the home page, each content page and the rest of the site into
 * site/public, with Chromium and the site's own styles and fonts. The images are committed, because
 * the Site workflow does not run Chromium. Run `bun run og:build` after a page's title, price, logo
 * or scene changes. A scene is a wordless 1200x630 drawing in site/share-art, named like its share
 * image. Its left half is empty for the headline, and a logo goes on each magenta board in it.
 * It needs uv, which runs Pillow to cut each image to a palette of 256 colors, a third of its size.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { headingOf } from "./build-docs.ts";
import { escape } from "./markdown.ts";
import { OG_SIZE, shareHeadline, shareName } from "./metadata.ts";
import { CONTENT_PAGES, isIndex, type Page, PUBLIC } from "./pages.ts";
import { stylesheet } from "./styles.ts";

/** A made-up origin, so the card loads the site's files by their root-relative paths. */
const ORIGIN = "http://og.dinghy.test";
/** How many cards render at the same time. */
const TABS = 8;

const STYLE = `
body { width: 1200px; height: 630px; margin: 0; overflow: hidden; }
.og-scene { position: absolute; inset: 0; width: 1200px; height: 630px; }
.og-board { position: absolute; padding: 9px; background: #fff; }
.og-board img { width: 100%; height: 100%; object-fit: contain; }
.og-brand { position: absolute; left: 52px; top: 34px; display: flex; align-items: center; gap: 12px; color: var(--navy); font: 800 44px/1 var(--display); letter-spacing: -.02em; }
.og-brand img { width: 58px; height: 58px; }
.og-text { position: absolute; left: 50px; }
.og-text h1 { margin: 0; font-weight: 900; line-height: .95; letter-spacing: -.035em; text-wrap: balance; }
.og-pill { display: inline-block; margin-top: 26px; padding: 9px 22px 11px; border-radius: 18px; background: var(--navy); color: #fff; font: 800 38px/1 var(--display); }
.og-pill img { width: 46px; height: 46px; margin: -4px 12px -6px -10px; padding: 5px; border-radius: 11px; background: #fff; object-fit: contain; vertical-align: middle; }
.og-prices { display: flex; gap: 12px; margin: 26px 0 14px; }
.og-price { display: flex; align-items: center; gap: 11px; padding: 10px 20px 11px 11px; border-radius: 22px; background: var(--navy); color: #fff; font: 900 60px/1 var(--display); letter-spacing: -.03em; }
.og-price img { width: 58px; height: 58px; padding: 6px; border-radius: 14px; background: #fff; object-fit: contain; }
.og-price.is-dinghy { background: var(--yellow); color: var(--navy); }
.og-per { color: var(--navy); font: 700 34px/1 var(--body); }
.og-red .og-brand, .og-red h1 { color: var(--cream); }
.og-red .og-brand img { padding: 8px; border-radius: 50%; background: var(--yellow); }
.og-sail { position: absolute; left: 943px; top: 138px; color: var(--cream); font: 900 188px/.8 var(--display); letter-spacing: -.06em; transform: rotate(-5deg); }
.og-sail small { display: block; margin: 18px 0 0 6px; font-size: 46px; line-height: 1; letter-spacing: -.01em; }
.og-rival { position: absolute; left: 226px; top: 458px; display: flex; align-items: center; gap: 10px; padding: 9px 20px 9px 11px; border-radius: 18px; background: var(--navy); color: #fff; font: 800 38px/1 var(--display); }
.og-rival img { width: 42px; height: 42px; border-radius: 10px; }
.og-rival::after { content: ""; position: absolute; left: -13px; top: 17px; border: 13px solid transparent; border-right-color: var(--navy); border-left: 0; }
`;

/**
 * Puts each logo on its magenta board, then picks the width that allows the largest headline between
 * the logo and the sea, clear of the drawing. `data-ready` says what is wrong, or is empty.
 */
const SCRIPT = `
await document.fonts.ready;
await Promise.all([...document.images].map((image) => image.decode()));
const canvas = new OffscreenCanvas(1200, 630).getContext("2d", { willReadFrequently: true });
canvas.drawImage(document.querySelector(".og-scene"), 0, 0, 1200, 630);

const { data: scene } = canvas.getImageData(0, 0, 1200, 630);
const isMagenta = (x, y) => {
  const i = (y * 1200 + x) * 4;
  return scene[i] > 170 && scene[i + 1] < 110 && scene[i + 2] > 170;
};
const boards = [];
for (let x = 0, board; x < 1200; x++) {
  const rows = [];
  for (let y = 0; y < 630; y++) if (isMagenta(x, y)) rows.push(y);
  if (rows.length < 20) { board = undefined; continue; }
  if (!board) boards.push((board = { left: x, top: 630, bottom: 0 }));
  board.right = x;
  board.top = Math.min(board.top, rows[0]);
  board.bottom = Math.max(board.bottom, rows.at(-1));
}
const logos = [...document.querySelectorAll(".og-board")];
logos.forEach((logo, index) => {
  const { left = 0, right = 0, top = 0, bottom = 0 } = boards[index] ?? {};
  Object.assign(logo.style, { left: left - 3 + "px", top: top - 3 + "px", width: right - left + 7 + "px", height: bottom - top + 7 + "px" });
});

const text = document.querySelector(".og-text");
const title = text.querySelector("h1");
const isSky = ({ left, top, width, height }) => {
  const { data } = canvas.getImageData(left, top + height * 0.1, width + 28, height * 0.8);
  for (let i = 0; i < data.length; i += 4)
    if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) > 30) return false;
  return true;
};
const lines = document.createRange();
lines.selectNodeContents(title);
const others = [...text.querySelectorAll("span")];
const fits = () =>
  text.offsetHeight <= 385 && title.scrollWidth <= text.clientWidth &&
  [...lines.getClientRects(), ...others.map((element) => element.getBoundingClientRect())].every(isSky);
let best = { size: 0 };
for (const width of [440, 510, 590, 740, 900]) {
  text.style.width = width + "px";
  for (let size = 124; size > Math.max(best.size, 50); size--) {
    title.style.fontSize = size + "px";
    if (fits()) best = { size, width };
  }
}
text.style.width = best.width + "px";
title.style.fontSize = best.size + "px";
document.body.dataset.ready =
  boards.length !== logos.length ? "has " + boards.length + " boards for " + logos.length + " logos" : best.size ? "" : "leaves no room for the headline";
`;

/** A guide's own logo, or the logo of each tool that the page's address names. */
function logosOf(page: Page): string[] {
  if (page.logo) return [`/img/logos/${page.logo}.svg`];
  const tools = page.path.replace(/^.*\//, "").replace(/-pricing$/, "").split("-vs-");
  return tools.map((tool) => `/share-art/logos/${tool}.webp`).filter((path) => existsSync(join("site", path)));
}

/** Both prices for 5 people, or for the second volume of a tool that charges by volume. A free tool has none. */
function priceDuel({ versus }: Page, logo: string): string {
  const row = versus?.prices.find(({ size }) => size === "5 people") ?? versus?.prices[1];
  const lowest = row?.price.match(/^\$[1-9]\d*/)?.[0];
  if (!row || !lowest) return "";
  const price = row.price === lowest ? lowest : `${lowest}+`;
  return `<div class="og-prices"><span class="og-price"><img src="${logo}" alt="">${price}</span><span class="og-price is-dinghy"><img src="/favicon.svg" alt="">$9</span></div><span class="og-per">a month for ${escape(row.size)}</span>`;
}

/** With the rival's logo, the text cannot read as a fact about Dinghy. */
const pill = (text: string | undefined, logo?: string) =>
  text ? `<span class="og-pill">${logo ? `<img src="${logo}" alt="">` : ""}${escape(text)}</span>` : "";

interface Card {
  /** The scene's file name, without .webp. */
  scene: string;
  headline: string;
  /** What goes under the headline. */
  detail?: string;
  /** What goes over the drawing. */
  overlay?: string;
  isRed?: boolean;
  /** Where the headline starts, in pixels from the top, for a short headline that would leave the sky empty. */
  textTop?: number;
}

const documentOf = ({ scene, headline, detail = "", overlay = "", isRed = false, textTop = 110 }: Card) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><link rel="stylesheet" href="/css/site.css"><style>${STYLE}</style></head>
<body${isRed ? ' class="og-red"' : ""}>
  <img class="og-scene" src="/share-art/${scene}.webp" alt="">${overlay}
  <div class="og-brand"><img src="/favicon.svg" alt="">dinghy</div>
  <div class="og-text" style="top: ${textTop}px"><h1>${escape(headline)}</h1>${detail}</div>
  <script type="module">${SCRIPT}</script>
</body>
</html>`;

function pageCard(page: Page): Card {
  const logos = logosOf(page);
  const isFreeTool = page.group === "Free tools" && !isIndex(page);
  return {
    scene: shareName(page),
    headline: shareHeadline(page, headingOf(page)),
    detail: priceDuel(page, logos[0] ?? "") || pill(page.stat ?? (isFreeTool ? "Free" : undefined), page.versus && logos[0]),
    overlay: logos.map((logo) => `<span class="og-board"><img src="${logo}" alt=""></span>`).join(""),
    isRed: page.group === "Templates",
  };
}

const HOME: Card = {
  scene: "home",
  headline: "Live chat, 80% cheaper than Crisp",
  overlay: `<span class="og-sail">$9<small>a month</small></span><span class="og-rival"><img src="/logos/crisp-256.png" alt="">$45</span>`,
};
/** The docs and the other small pages share this card. */
const SITE_CARD: Card = {
  scene: "site",
  headline: "Open-source live chat for your website",
  detail: pill("$9 a month, or self-host"),
};

const ABOUT_CARD: Card = { scene: "about", headline: "About Dinghy", textTop: 186 };

const cards = [
  { file: join(PUBLIC, "og.png"), card: HOME },
  { file: join(PUBLIC, "img/og/site.png"), card: SITE_CARD },
  { file: join(PUBLIC, "img/og/about.png"), card: ABOUT_CARD },
  ...CONTENT_PAGES.map((page) => ({ file: join(PUBLIC, `img/og/${shareName(page)}.png`), card: pageCard(page) })),
];
const css = stylesheet();
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: OG_SIZE[0], height: OG_SIZE[1] } });
await context.route(`${ORIGIN}/**`, (route) => {
  const { pathname, searchParams } = new URL(route.request().url());
  if (pathname === "/css/site.css") return route.fulfill({ contentType: "text/css", body: css });
  const entry = cards[Number(searchParams.get("card"))];
  return pathname === "/" && entry
    ? route.fulfill({ contentType: "text/html", body: documentOf(entry.card) })
    : route.fulfill({ path: join(pathname.startsWith("/share-art/") ? "site" : PUBLIC, pathname) });
});
mkdirSync(join(PUBLIC, "img/og"), { recursive: true });
/** The tabs share one queue, so each takes the next card when it is done. */
const queue = cards.entries();
const problems: string[] = [];
await Promise.all(
  Array.from({ length: TABS }, async () => {
    const tab = await context.newPage();
    for (const [index, { file, card }] of queue) {
      await tab.goto(`${ORIGIN}/?card=${index}`);
      await tab.waitForSelector("body[data-ready]");
      const problem = await tab.getAttribute("body", "data-ready");
      if (problem) problems.push(`site/share-art/${card.scene}.webp ${problem}.`);
      await tab.screenshot({ path: file, type: "png" });
    }
  }),
);
await browser.close();
if (problems.length > 0) throw new Error(problems.join("\n"));

const QUANTIZE = `
import sys
from PIL import Image
for file in sys.argv[1:]:
    Image.open(file).convert("RGB").quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(file, optimize=True)
`;
const quantized = spawnSync("uvx", ["--with", "pillow", "python", "-I", "-c", QUANTIZE, ...cards.map(({ file }) => file)], { stdio: "inherit" });
if (quantized.status !== 0) throw new Error("uvx could not cut the share images to 256 colors.");
console.log(`Wrote ${cards.length} share images.`);
