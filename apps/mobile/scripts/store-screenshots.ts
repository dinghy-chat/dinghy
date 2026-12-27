// Makes the App Store and Google Play screenshots of the Dinghy Chat app. apps/mobile/STORE.md
// gives the steps.
//
//   node apps/mobile/scripts/store-screenshots.ts capture --app <DinghyChat.app>   (on a Mac)
//   node apps/mobile/scripts/store-screenshots.ts compose
//   node apps/mobile/scripts/store-screenshots.ts capture --platform android --apk <app-release.apk>
//   node apps/mobile/scripts/store-screenshots.ts compose --platform android
//
// `capture` installs a Release build on an iPhone 6.9" simulator or a booted Android emulator,
// signs in to the local server with the seeded Harbor Coffee owner and runs store/screenshots.yaml
// with Maestro, which saves the raw screens. `compose` puts each raw screen under its headline, at
// 1320 x 2868 pixels for iOS and 1080 x 1920 for Android. For Android it also makes the 512 x 512
// icon and the 1024 x 500 feature graphic that Google Play asks for.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Page } from "@playwright/test";
import { LISTING, PLAY_LISTING, PLAY_SLIDES, SLIDES } from "../store/listing.ts";

const MOBILE = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(MOBILE, "../..");
const APP_ID = "chat.dinghy.operator";

type Slide = { name: string; headline: string; accent: string };

/**
 * Each platform's slides and sizes. `scale` shrinks the iOS layout, which the numbers in slideHtml
 * describe, to fit the Android slide.
 */
const PLATFORMS = {
  /** Apple's size for the 6.9" iPhone, which App Store Connect scales down for smaller iPhones. */
  ios: {
    slides: SLIDES as readonly Slide[],
    raw: join(MOBILE, "store/output/raw"),
    composed: join(MOBILE, "store/output/composed/iphone-6.9"),
    width: 1320,
    height: 2868,
    scale: 1,
    /** The phone frame's corner radius, in slide pixels. */
    screenRadius: 118,
  },
  /** Google Play's phone screenshots are 16:9. The whole emulator screen fits under the bubble. */
  android: {
    slides: PLAY_SLIDES as readonly Slide[],
    raw: join(MOBILE, "store/output/raw-android"),
    composed: join(MOBILE, "store/output/composed/android-phone"),
    width: 1080,
    height: 1920,
    scale: 0.68,
    /** Android screens have smaller corners, and a larger radius cuts into the status bar's clock. */
    screenRadius: 40,
  },
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    platform: { type: "string", default: "ios" },
    app: { type: "string" },
    apk: { type: "string" },
    device: { type: "string" },
    email: { type: "string", default: "owner@harborcoffee.example" },
    code: { type: "string", default: process.env.APP_REVIEW_CODE ?? "" },
  },
});
if (values.platform !== "ios" && values.platform !== "android") {
  throw new Error("--platform takes ios or android");
}
const platform = PLATFORMS[values.platform];

const run = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

function deviceId(name: string): string {
  const list = JSON.parse(run("xcrun", ["simctl", "list", "devices", "available", "-j"])) as {
    devices: Record<string, { name: string; udid: string }[]>;
  };
  const device = Object.values(list.devices)
    .flat()
    .find((one) => one.name === name);
  if (device === undefined) throw new Error(`No available simulator named ${name}`);
  return device.udid;
}

function captureIos() {
  if (values.app === undefined) throw new Error("Pass --app with the Release simulator build");
  if (values.code === "") throw new Error("Pass --code or set APP_REVIEW_CODE");
  const udid = deviceId(values.device ?? "iPhone 17 Pro Max");
  try {
    run("xcrun", ["simctl", "boot", udid]);
  } catch {
    // The simulator was already booted.
  }
  run("xcrun", ["simctl", "bootstatus", udid]);
  run("xcrun", ["simctl", "ui", udid, "appearance", "light"]);
  run("xcrun", [
    "simctl",
    "status_bar",
    udid,
    "override",
    "--time",
    "9:41",
    "--dataNetwork",
    "wifi",
    "--wifiBars",
    "3",
    "--cellularBars",
    "4",
    "--batteryState",
    "charged",
    "--batteryLevel",
    "100",
  ]);
  try {
    try {
      run("xcrun", ["simctl", "uninstall", udid, "chat.dinghy.operator"]);
    } catch {
      // The app was not installed.
    }
    run("xcrun", ["simctl", "install", udid, values.app]);
    // The keychain outlives the app, and an old session can point at a workspace a new seed replaced.
    // The reset clears every app's keychain on this simulator, so keep a simulator for screenshots.
    run("xcrun", ["simctl", "keychain", udid, "reset"]);
    runMaestro(udid);
  } finally {
    run("xcrun", ["simctl", "status_bar", udid, "clear"]);
  }
  collectScreens();
}

/** The first emulator that adb lists as ready. */
function emulatorSerial(): string {
  const serial = run("adb", ["devices"])
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([name, state]) => name?.startsWith("emulator-") && state === "device")?.[0];
  if (serial === undefined) throw new Error("No booted Android emulator. Start one first.");
  return serial;
}

function captureAndroid() {
  if (values.apk === undefined) throw new Error("Pass --apk with the release APK");
  if (values.code === "") throw new Error("Pass --code or set APP_REVIEW_CODE");
  const serial = values.device ?? emulatorSerial();
  const adb = (...args: string[]) => run("adb", ["-s", serial, ...args]);
  /** Android's demo mode draws a fixed status bar, as simctl status_bar does on iOS. */
  const demo = (command: string, ...extras: string[]) =>
    adb(
      "shell",
      "am",
      "broadcast",
      "-a",
      "com.android.systemui.demo",
      "-e",
      "command",
      command,
      ...extras,
    );
  adb("wait-for-device");
  adb("shell", "cmd", "uimode", "night", "no");
  adb("shell", "settings", "put", "global", "sysui_demo_allowed", "1");
  demo("enter");
  try {
    demo("clock", "-e", "hhmm", "0941");
    demo("battery", "-e", "level", "100", "-e", "plugged", "false");
    demo("network", "-e", "wifi", "show", "-e", "level", "4");
    demo("network", "-e", "mobile", "show", "-e", "datatype", "none", "-e", "level", "4");
    demo("notifications", "-e", "visible", "false");
    adb("install", "-r", values.apk);
    adb("shell", "pm", "clear", APP_ID);
    runMaestro(serial);
  } finally {
    demo("exit");
  }
  collectScreens();
}

function runMaestro(device: string) {
  rmSync(platform.raw, { recursive: true, force: true });
  mkdirSync(platform.raw, { recursive: true });
  try {
    execFileSync(
      "maestro",
      [
        "--device",
        device,
        "test",
        "--test-output-dir",
        platform.raw,
        join(MOBILE, "store/screenshots.yaml"),
        "-e",
        `EMAIL=${values.email}`,
        "-e",
        `CODE=${values.code}`,
      ],
      { stdio: "inherit" },
    );
  } catch {
    // Node's error holds the command line, and with it the sign-in code.
    throw new Error("Maestro failed. Its output above shows the step.");
  }
}

/** Maestro saves the screens in a takeScreenshot folder, at a depth that differs by version. */
function collectScreens() {
  const raw = platform.raw;
  const saved = globSync(join(raw, "**/takeScreenshot/*.png"));
  for (const file of saved) renameSync(file, join(raw, basename(file)));
  for (const entry of readdirSync(raw, { withFileTypes: true })) {
    if (entry.isDirectory()) rmSync(join(raw, entry.name), { recursive: true });
  }
  const missing = platform.slides.filter((slide) => !existsSync(join(raw, `${slide.name}.png`)));
  if (missing.length > 0) {
    throw new Error(
      `Maestro saved no screen for ${missing.map((slide) => slide.name).join(", ")}. Check store/screenshots.yaml.`,
    );
  }
  console.log(`Raw screens in ${raw}`);
}

const asBase64 = (path: string) => readFileSync(path).toString("base64");
const font = (file: string) =>
  `data:font/woff2;base64,${asBase64(join(ROOT, "site/public/fonts", file))}`;
const GABARITO = `@font-face { font-family: Gabarito; src: url(${font("gabarito-latin-wght-normal.woff2")}); font-weight: 400 900; }`;
const ICON = `data:image/png;base64,${asBase64(join(MOBILE, "assets/icon.png"))}`;

/** iOS pixels at this platform's size. */
const px = (iosPixels: number) => Math.round(iosPixels * platform.scale);

/**
 * The welcome screen's art: a yellow sky over a pixel sea. Every slide shows its own part of one
 * scene five slides wide, so the slides join up as the visitor swipes.
 */
const ART = `data:image/png;base64,${asBase64(join(MOBILE, "assets/sign-in-morning.png"))}`;
/** The art is drawn twice its size on iOS, and its horizon (y 648) sits at this height. */
const ART_SCALE = 2 * platform.scale;
const HORIZON = px(1560);
/** A stretch of the art's sea with nothing on it, repeated along the scene. */
const SEA = { x: 2350, y: 648, width: 458, height: 648 };
/** Sprites cut from the art, in its pixels, and where each sits in the scene: `inset` iOS pixels
 * left of the end of slide `slide`. A sprite that crosses the edge between two slides shows half in
 * each, which joins the slides. */
const SPRITES = [
  { x: 1905, y: 421, width: 401, height: 227, slide: 1, inset: 400 },
  { x: 1263, y: 600, width: 282, height: 262, slide: 2, inset: 282 },
  { x: 140, y: 513, width: 321, height: 137, slide: 3, inset: 321, lift: 820 },
  { x: 702, y: 541, width: 120, height: 109, slide: 4, inset: 120 },
  { x: 1624, y: 513, width: 221, height: 89, slide: 5, inset: 620, lift: 760 },
];

function sprite({ x, y, width, height, slide, inset, lift = 0 }: (typeof SPRITES)[number]): string {
  const top = HORIZON + (y - SEA.y) * ART_SCALE - px(lift);
  const at = slide * platform.width - px(inset);
  return `<i style="left:${at}px;top:${top}px;width:${width * ART_SCALE}px;height:${height * ART_SCALE}px;
    background-position:${-x * ART_SCALE}px ${-y * ART_SCALE}px"></i>`;
}

/**
 * Fills the canvas with the art's clean strip of sea, so no boat from the art shows twice. The
 * block keeps the names local, because the page keeps its script scope from one render to the next.
 */
function seaScript(scale: number) {
  return `<script>
{
const art = new Image();
art.onload = () => {
  const canvas = document.querySelector(".sea");
  const pen = canvas.getContext("2d");
  pen.imageSmoothingEnabled = false;
  pen.fillStyle = "#0f47b4";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  const width = ${SEA.width * scale};
  for (let x = 0; x < canvas.width; x += width) {
    pen.drawImage(art, ${SEA.x}, ${SEA.y}, ${SEA.width}, ${SEA.height}, x, 0, width, ${SEA.height * scale});
  }
  document.body.dataset.ready = "yes";
};
art.src = "${ART}";
}
</script>`;
}

/** One slide: its part of the scene, the headline in a chat bubble, and the whole phone. */
function slideHtml(slide: Slide, index: number, screen: string): string {
  const { width, height, slides } = platform;
  const artWidth = 2808 * ART_SCALE;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${GABARITO}
* { margin: 0; box-sizing: border-box; }
body { width: ${width}px; height: ${height}px; overflow: hidden; position: relative; background: #ffc917; }
.scene { position: absolute; top: 0; left: ${-index * width}px; width: ${slides.length * width}px; height: ${height}px; }
.sea { position: absolute; left: 0; top: ${HORIZON}px; image-rendering: pixelated; }
i { position: absolute; background: url(${ART}) no-repeat; background-size: ${artWidth}px auto; image-rendering: pixelated; }
.bubble { position: absolute; top: ${px(150)}px; left: 50%; transform: translateX(-50%); width: max-content;
  max-width: ${px(1250)}px; padding: ${px(50)}px ${px(56)}px ${px(56)}px; text-align: center; border-radius: ${px(72)}px ${px(72)}px ${px(72)}px ${px(18)}px; background: #fff; box-shadow: 0 ${px(24)}px ${px(60)}px rgba(11, 34, 57, .16);
  font: 800 ${px(104)}px/1.04 Gabarito, sans-serif; letter-spacing: ${px(-2)}px; color: #0b2239; }
.bubble span { display: block; color: #e5352b; }
.phone { position: absolute; top: ${px(700)}px; left: 50%; width: ${px(920)}px; transform: translateX(-50%);
  border-radius: ${platform.screenRadius}px; overflow: hidden; box-shadow: 0 0 0 ${px(16)}px #0b2239, 0 ${px(50)}px ${px(100)}px rgba(11, 34, 57, .45); }
.phone img { display: block; width: 100%; }
</style></head><body>
<div class="scene"><canvas class="sea" width="${slides.length * width}" height="${height - HORIZON}"></canvas>${SPRITES.map(sprite).join("")}</div>
<div class="bubble">${slide.headline}<span>${slide.accent}</span></div>
<div class="phone"><img src="data:image/png;base64,${screen}"></div>
${seaScript(ART_SCALE)}
</body></html>`;
}

/** Google Play's banner: the app's name and subtitle on the sky, over a strip of the same sea. */
/** The sea is drawn at half the art's size, so the strip shows its light and dark bands. */
const FEATURE_GRAPHIC = { width: 1024, height: 500, horizon: 340, seaScale: 0.5 };

function featureGraphicHtml(): string {
  const { width, height, horizon, seaScale } = FEATURE_GRAPHIC;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${GABARITO}
* { margin: 0; box-sizing: border-box; }
body { width: ${width}px; height: ${height}px; overflow: hidden; position: relative; background: #ffc917;
  font-family: Gabarito, sans-serif; color: #0b2239; }
.sea { position: absolute; left: 0; top: ${horizon}px; image-rendering: pixelated; }
.icon { position: absolute; left: 96px; top: 70px; width: 200px; height: 200px; border-radius: 44px;
  box-shadow: 0 0 0 6px #0b2239, 0 18px 40px rgba(11, 34, 57, .3); }
h1 { position: absolute; left: 350px; top: 87px; font-size: 100px; font-weight: 800; line-height: 1; letter-spacing: -2px; }
p { position: absolute; left: 354px; top: 207px; font-size: 38px; font-weight: 600; line-height: 1.2; }
</style></head><body>
<canvas class="sea" width="${width}" height="${height - horizon}"></canvas>
<img class="icon" src="${ICON}">
<h1>${PLAY_LISTING.title}</h1>
<p>${LISTING.subtitle}</p>
${seaScript(seaScale)}
</body></html>`;
}

const ICON_SIZE = 512;

/**
 * The app icon at 512 x 512. Google Play asks for a 32-bit PNG, and a page screenshot of an opaque
 * image drops the alpha channel, while a canvas export keeps it.
 */
async function iconPng(page: Page) {
  const dataUrl = await page.evaluate(
    async ({ src, size }) => {
      const icon = new Image();
      icon.src = src;
      await icon.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const pen = canvas.getContext("2d");
      pen?.drawImage(icon, 0, 0, size, size);
      return canvas.toDataURL("image/png");
    },
    { src: ICON, size: ICON_SIZE },
  );
  return Buffer.from(dataUrl.split(",")[1] ?? "", "base64");
}

async function compose() {
  const { composed, raw, slides, width, height } = platform;
  mkdirSync(composed, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error.message));
  const render = async (html: string) => {
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => document.body.dataset.ready === "yes");
  };
  for (const [index, slide] of slides.entries()) {
    await render(slideHtml(slide, index, asBase64(join(raw, `${slide.name}.png`))));
    await page.screenshot({ path: join(composed, `${slide.name}.png`) });
  }
  if (platform === PLATFORMS.android) {
    await page.setViewportSize({ width: FEATURE_GRAPHIC.width, height: FEATURE_GRAPHIC.height });
    await render(featureGraphicHtml());
    await page.screenshot({ path: join(composed, "feature-graphic.png") });
    writeFileSync(join(composed, "icon-512.png"), await iconPng(page));
  }
  await browser.close();
  console.log(`Composed screenshots in ${composed}`);
}

const USAGE = `Usage: node apps/mobile/scripts/store-screenshots.ts capture --app <path> | compose
       node apps/mobile/scripts/store-screenshots.ts capture --platform android --apk <path> | compose --platform android`;

if (positionals[0] === "capture") {
  if (platform === PLATFORMS.android) captureAndroid();
  else captureIos();
} else if (positionals[0] === "compose") await compose();
else {
  console.log(USAGE);
  process.exitCode = 1;
}
