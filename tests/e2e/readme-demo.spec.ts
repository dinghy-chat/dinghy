import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildDemo } from "../../apps/operator/build.ts";
import {
  DRAFT,
  ELENA,
  INBOX_WINDOW,
  openHarborCoffee,
  parcelPhoto,
  QUESTION,
  THANKS,
} from "./harbor-coffee.ts";
import { conversationId } from "./links.ts";
import { input, launcher } from "./widget.ts";

// Records the frames behind docs/media/demo.gif: one chat at Harbor Coffee, from the shop's page to
// the inbox and back, then the public demo's Visitors, Analytics and Campaigns. It is not a test, so
// it runs only by hand, then scripts/demo-gif.sh turns the frames into the GIF:
//   RECORD_DEMO=<directory> bun x playwright test readme-demo --project=chromium
//   scripts/demo-gif.sh <directory>
const directory = process.env.RECORD_DEMO;

const FRAME_WIDTH = 1800;
/** The question about the V60, by its place in the story. Without it, the counts match the demo's. */
const SKIPPED_CHAT = 4;
/** Any address works: the browser answers it itself, from the demo's files. */
const DEMO_SITE = "https://demo.example";
/** The time between sending and arriving, so the inbox is on screen when the message comes in. */
const ARRIVES_AFTER_MS = 1100;

/** Screenshots have no pointer, so the page draws one where the real mouse events land. */
function drawPointer() {
  if (window !== top) return;
  addEventListener("DOMContentLoaded", () => {
    const arrow = document.createElement("div");
    arrow.popover = "manual";
    arrow.style.cssText =
      "position:fixed;inset:0 auto auto 0;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;width:26px;height:26px;transform:translate(-99px,-99px)";
    arrow.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M3 2v19l5-4.6 3.2 7 3.6-1.6-3.2-7H18.500z" fill="#111" stroke="#fff" stroke-width="1.600" stroke-linejoin="round"/></svg>';
    document.documentElement.append(arrow);
    arrow.showPopover();
    addEventListener(
      "mousemove",
      (event) => {
        arrow.style.visibility = "visible";
        arrow.style.transform = `translate(${event.clientX - 3}px,${event.clientY - 2}px)`;
      },
      true,
    );
    // As on a Mac, typing hides it until the mouse moves, so it covers no text.
    addEventListener(
      "keydown",
      () => {
        arrow.style.visibility = "hidden";
      },
      true,
    );
  });
}

/** Moves the real mouse in small steps along a shallow curve, slower at both ends. */
function pointer(page: Page, x: number, y: number) {
  const place = { x, y };
  const moveTo = async (target: Locator) => {
    const box = await target.boundingBox();
    if (box === null) throw new Error("The pointer's target is not on the page");
    const from = { ...place };
    const to = { x: box.x + Math.min(box.width / 2, 150), y: box.y + box.height / 2 };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const lasts = 260 + distance * 0.55;
    const startedAt = Date.now();
    for (let part = 0; part < 1; ) {
      part = Math.min(1, (Date.now() - startedAt) / lasts);
      const eased = part * part * (3 - 2 * part);
      place.x = from.x + (to.x - from.x) * eased;
      place.y = from.y + (to.y - from.y) * eased + Math.sin(Math.PI * eased) * distance * 0.06;
      await page.mouse.move(place.x, place.y);
      await page.waitForTimeout(12);
    }
  };
  return {
    place,
    moveTo,
    async click(target: Locator) {
      await moveTo(target);
      await page.waitForTimeout(180);
      await page.mouse.down();
      await page.waitForTimeout(80);
      await page.mouse.up();
    },
  };
}

const section = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(name) }).first();

/** Types with a person's uneven rhythm, the same in each recording. */
async function type(page: Page, text: string) {
  for (const [index, letter] of [...text].entries()) {
    await page.keyboard.type(letter);
    await page.waitForTimeout((letter === " " ? 45 : 22) + ((index * 37) % 45));
  }
}

/**
 * Screenshots the page on screen as fast as it can until stopped, and writes an ffmpeg concat list
 * with the real duration of each frame.
 */
async function startCamera(first: Page, into: string) {
  const pointAt = async (page: Page) => ({
    screen: await page.context().newCDPSession(page),
    size: page.viewportSize() ?? INBOX_WINDOW,
  });
  let shot = await pointAt(first);
  let running = true;
  const times: number[] = [];
  const done = (async () => {
    for (let frame = 0; running; frame += 1) {
      const at = Date.now();
      const { screen, size } = shot;
      const { data } = await screen.send("Page.captureScreenshot", {
        format: "png",
        optimizeForSpeed: true,
        // Without a clip, Chrome ignores the page's pixel density.
        clip: { x: 0, y: 0, ...size, scale: FRAME_WIDTH / size.width },
      });
      times.push(at);
      await writeFile(join(into, `${frame}.png`), Buffer.from(data, "base64"));
    }
    times.push(Date.now());
  })();
  return {
    async cutTo(page: Page) {
      shot = await pointAt(page);
    },
    async stop() {
      running = false;
      await done;
      const lines = times
        .slice(0, -1)
        .map(
          (at, frame) => `file '${frame}.png'\nduration ${((times[frame + 1] ?? at) - at) / 1000}`,
        );
      await writeFile(join(into, "frames.txt"), `${lines.join("\n")}\n`);
    },
  };
}

test("record", async () => {
  if (directory === undefined) return test.skip(true, "Set RECORD_DEMO to record");
  test.setTimeout(180_000);
  const frames = join(directory, "frames");
  const demoFiles = join(directory, "demo");
  await mkdir(frames, { recursive: true });
  await mkdir(demoFiles, { recursive: true });
  await buildDemo(demoFiles);
  const { newPage, operator, visitor, suggest, close } = await openHarborCoffee({
    frameWidth: FRAME_WIDTH,
    beforeLoad: drawPointer,
    skippedChat: SKIPPED_CHAT,
  });

  const demo = await newPage(INBOX_WINDOW, "America/Los_Angeles");
  await demo.route(`${DEMO_SITE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const name = pathname.startsWith("/assets/") ? pathname.slice("/assets/".length) : "";
    await route.fulfill({ path: join(demoFiles, name || "index.html") });
  });
  await demo.goto(`${DEMO_SITE}/`);
  await demo.addStyleTag({ content: ".demo-strip { display: none !important }" });
  await section(demo, "Visitors").click();
  await expect(demo.getByRole("heading", { name: "Visitors" })).toBeVisible();

  const elena = pointer(visitor, 560, 330);
  const nora = pointer(operator, 560, 420);
  await visitor.bringToFront();
  await visitor.mouse.move(560, 330);
  await operator.mouse.move(560, 420);

  const camera = await startCamera(visitor, frames);
  await visitor.waitForTimeout(500);
  await elena.click(launcher(visitor));
  await visitor.waitForTimeout(600);
  const chooser = visitor.waitForEvent("filechooser");
  await elena.click(visitor.getByRole("button", { name: /Attach/ }));
  await (await chooser).setFiles(await parcelPhoto());
  await visitor.waitForTimeout(500);
  await elena.click(input(visitor));
  await type(visitor, QUESTION);
  await visitor.waitForTimeout(400);
  // Only the first message waits.
  await visitor.route(
    "**/messages",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ARRIVES_AFTER_MS));
      await route.continue();
    },
    { times: 1 },
  );
  await visitor.keyboard.press("Enter");
  await visitor.waitForTimeout(700);

  await camera.cutTo(operator);
  const row = operator.locator("[data-conversation]", { hasText: ELENA.name });
  await row.waitFor();
  await operator.waitForTimeout(500);
  await nora.click(row);
  await operator.waitForTimeout(1200);
  await suggest(await conversationId(row), DRAFT);
  const card = operator.locator(".sugg");
  await card.waitFor();
  await operator.waitForTimeout(1700);
  await nora.click(card.getByRole("button", { name: "Send" }));
  await expect(visitor.getByText("A new bag ships today")).toBeVisible();
  await operator.waitForTimeout(500);
  await type(visitor, THANKS);
  await visitor.keyboard.press("Enter");
  await expect(operator.locator(".bubble-row", { hasText: THANKS })).toBeVisible();
  await operator.waitForTimeout(900);
  await nora.moveTo(section(operator, "Visitors"));
  await operator.waitForTimeout(150);

  const tour = pointer(demo, nora.place.x, nora.place.y);
  await demo.mouse.move(nora.place.x, nora.place.y);
  await camera.cutTo(demo);
  await demo.waitForTimeout(2600);
  await tour.click(section(demo, "Analytics"));
  await demo.waitForTimeout(2600);
  await tour.click(section(demo, "Campaigns"));
  await demo.waitForTimeout(2600);
  await camera.stop();

  await close();
});
