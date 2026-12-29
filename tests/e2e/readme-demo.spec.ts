import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices, expect, type Locator, type Page, test } from "@playwright/test";
import { buildDemo } from "../../apps/operator/build.ts";
import { upsertContact } from "../../apps/server/src/contact-fields.ts";
import { withWorkspace } from "../../apps/server/src/db/tenant.ts";
import {
  addMembers,
  ensureOperators,
  fillWorkspace,
  teammateId,
} from "../../apps/server/src/demo.ts";
import * as harbor from "../../apps/server/src/demo-harbor.ts";
import { startE2EServer } from "../../apps/server/test/e2e-server.ts";
import type { DinghyApi } from "../../packages/widget/src/shared.ts";
import { openLink } from "./links.ts";
import { input, launcher } from "./widget.ts";

// Records the frames behind docs/media/demo.gif: one chat at Harbor Coffee, from the shop's page to
// the inbox and back, then the public demo's Visitors, Analytics and Campaigns. It is not a test, so it runs only
// by hand, then scripts/demo-gif.sh turns the frames into the GIF:
//   RECORD_DEMO=<directory> bun x playwright test readme-demo --project=chromium
//   scripts/demo-gif.sh <directory>
const directory = process.env.RECORD_DEMO;

/** The smallest window that shows the contact's details beside the chat. */
const INBOX = { width: 1200, height: 750 };
/** A smaller window of the same shape, so the chat in it looks larger. */
const SHOP = { width: 960, height: 600 };
const FRAME_WIDTH = 1800;
const SHOP_PAGE = `${harbor.SITE}/shop/harbor-house-espresso`;
/** Any address works: the browser answers it itself, from the demo's files. */
const DEMO_SITE = "https://demo.example";
/** The time between sending and arriving, so the inbox is on screen when the message comes in. */
const ARRIVES_AFTER_MS = 1100;

/** The question about the V60, by its place in the story. */
const SKIPPED_CHAT = 4;

const ELENA = {
  userId: "c_1702",
  name: "Elena Rossi",
  email: "elena.rossi@limonaia.example",
  attributes: { plan: "Subscriber", orders: 8, favorite: "Harbor House Espresso" },
};
const QUESTION = "Hi! My parcel arrived like this";
const PHOTO = "demo-files/damaged-parcel.webp";
const DRAFT =
  "I'm so sorry, Elena! **A new bag ships today**, free of charge. Keep what's left of this one.";
const THANKS = "Wow, that was fast. Thank you!";

const file = (path: string) => readFile(new URL(`../../apps/operator/${path}`, import.meta.url));

const shopPage = `<!doctype html><html lang="en"><title>Harbor House Espresso · Harbor Coffee</title>
<style>
@font-face{font-family:Gabarito;src:url(/files/gabarito.woff2);font-weight:400 900}
@font-face{font-family:Hanken;src:url(/files/hanken.woff2);font-weight:100 900}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 Hanken;background:#fbf6ec;color:#17302f}
header{display:flex;gap:28px;align-items:center;height:62px;padding:0 36px;border-bottom:1px solid #e9dfcb}
header b{display:flex;gap:12px;align-items:center;margin-right:auto;font:700 20px Gabarito;color:#024b4d}
header img{width:34px;height:34px;border-radius:9px}
main{display:grid;grid-template-columns:400px 1fr;gap:36px;padding:32px 36px}
main>img{width:400px;height:430px;object-fit:cover;border-radius:20px}
h1{margin:6px 0 10px;font:700 34px/1.1 Gabarito;color:#024b4d}
p{margin:0 0 18px;max-width:360px}
.price{font:700 24px Gabarito}
.grinds{display:flex;flex-wrap:wrap;gap:10px;margin:10px 0 28px;max-width:340px}
.grinds span{padding:6px 14px;border:1.5px solid #d9ccb2;border-radius:99px;background:#fff}
.add{display:inline-block;padding:12px 28px;border-radius:99px;background:#024b4d;color:#fff;font-weight:650}
</style>
<header><b><img src="/files/logo.webp" alt="">Harbor Coffee</b><span>Shop</span><span>Subscriptions</span><span>Brew guides</span><span>Cart</span></header>
<main><img src="/files/flat-white.webp" alt="">
<div><small>Whole bean or ground, 250 g</small><h1>Harbor House Espresso</h1>
<p>Chocolate and caramel notes that come through in milk. Roasted every Monday and Thursday.</p>
<div class="price">$18.50</div><br><strong>Grind</strong>
<div class="grinds"><span>Whole bean</span><span>Espresso</span><span>Moka</span><span>V60</span><span>French press</span></div>
<span class="add">Add to cart</span></div></main>
<script src="{{API}}/widget/loader.js" data-key="{{PUBLIC_KEY}}" async></script>`;

const SHOP_FILES: Record<string, string> = {
  "gabarito.woff2": "public/fonts/gabarito-latin-wght-normal.woff2",
  "hanken.woff2": "public/fonts/hanken-grotesk-latin-wght-normal.woff2",
  "logo.webp": "demo-files/logo.webp",
  "flat-white.webp": "demo-files/flat-white.webp",
};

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
    size: page.viewportSize() ?? INBOX,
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

/** Harbor Coffee, as `chat demo` writes it, with the look of the public demo. */
async function openShop({ owner, workspace }: Awaited<ReturnType<typeof startE2EServer>>) {
  const team = await ensureOperators(owner, harbor.TEAM);
  const members = Object.entries(harbor.TEAM).map(([key, { role }]) => ({
    operatorId: teammateId(team, key),
    role,
  }));
  await withWorkspace(owner, workspace.id, (tx) => addMembers(tx, workspace.id, members));
  // One waiting chat less than the public demo, so with Elena's the counts match.
  const CONVERSATIONS = harbor.CONVERSATIONS.filter((_, index) => index !== SKIPPED_CHAT);
  const data = { ...harbor, CONVERSATIONS };
  await fillWorkspace(owner, { workspaceId: workspace.id, data, team });
  const { userId, ...fields } = ELENA;
  const { visitorId } = await withWorkspace(owner, workspace.id, (tx) =>
    upsertContact(tx, workspace.id, userId, fields, Date.now()),
  );
  const database = owner.$client;
  await database.query("update visitor set country = 'IT' where id = $1", [visitorId]);
  await database.query("update workspace set name = $1, allowed_origins = $2 where id = $3", [
    harbor.WORKSPACE_NAME,
    [harbor.SITE],
    workspace.id,
  ]);
  await database.query(
    `update widget_settings set title = $1, greeting = $2, primary_color = '#024b4d',
       accent_color = '#c2571a', header_faces = 'chosen', header_members = $3
     where workspace_id = $4`,
    [
      harbor.WORKSPACE_NAME,
      "Hi! Ask us about coffee, your order or wholesale. We usually reply in a few minutes.",
      [teammateId(team, "nora")],
      workspace.id,
    ],
  );
}

test("record", async () => {
  if (directory === undefined) return test.skip(true, "Set RECORD_DEMO to record");
  test.setTimeout(180_000);
  const frames = join(directory, "frames");
  const demoFiles = join(directory, "demo");
  await mkdir(frames, { recursive: true });
  await mkdir(demoFiles, { recursive: true });
  await buildDemo(demoFiles);
  const server = await startE2EServer({ "/": { html: shopPage } });
  await openShop(server);
  await server.openTabs(
    [...harbor.LIVE.anonymous, ...harbor.LIVE.anonymous].map((tab) => ({
      ...tab,
      page: `${harbor.SITE}${tab.page}`,
    })),
  );
  const shopHtml = await (await fetch(`${server.hostOrigin}/`)).text();

  // The shop's address is public and the test server is on 127.0.0.1, which Chrome's private network
  // protection blocks. Only this recording turns it off; a real site never meets it.
  const browser = await chromium.launch({
    args: [
      "--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks",
    ],
  });
  const newPage = async (viewport: typeof INBOX, timezoneId: string) => {
    const context = await browser.newContext({
      userAgent: devices["Desktop Chrome"].userAgent.replace(
        /\(.*?\)/,
        "(Macintosh; Intel Mac OS X 10_15_7)",
      ),
      viewport,
      deviceScaleFactor: FRAME_WIDTH / viewport.width,
      locale: "en-US",
      timezoneId,
    });
    await context.addInitScript(drawPointer);
    context.setDefaultTimeout(10_000);
    return context.newPage();
  };

  const operator = await newPage(INBOX, "America/Los_Angeles");
  await operator.addInitScript(() => localStorage.setItem("dinghy.compact", "yes"));
  await openLink(operator, await server.signInLink(harbor.TEAM.nora.email));
  await expect(operator.getByRole("heading", { name: "Inbox" })).toBeVisible();
  const api = `${server.apiOrigin}/v1/operator`;
  const space = `${api}/workspaces/${server.workspace.id}`;
  const headers = { origin: server.apiOrigin };
  const logo = await file("demo-files/logo.webp");
  const uploads = [
    await operator.request.put(`${space}/widget/logo`, { data: logo, headers }),
    await operator.request.put(`${api}/me/picture`, {
      data: await file("demo-files/nora.webp"),
      headers,
    }),
  ];
  for (const upload of uploads) expect(upload.ok()).toBe(true);
  const key = await operator.request.post(`${space}/api-keys`, {
    data: { name: "Claude", level: "conversations" },
    headers,
  });
  const { token } = (await key.json()) as { token: string };
  await operator.reload();
  await expect(operator.getByText("Megan Doyle")).toBeVisible();

  const visitor = await newPage(SHOP, "Europe/Rome");
  await visitor.route(`${harbor.SITE}/**`, async (route) => {
    const name = route.request().url().split("/files/")[1];
    const path = name === undefined ? undefined : SHOP_FILES[name];
    await route.fulfill(
      path === undefined
        ? { contentType: "text/html; charset=utf-8", body: shopHtml }
        : { body: await file(path) },
    );
  });
  await visitor.goto(SHOP_PAGE);
  await launcher(visitor).waitFor();
  const identity = await server.hostToken(ELENA.userId);
  await visitor.evaluate(
    (signed) => (window as Window & { Dinghy: DinghyApi }).Dinghy.identify(signed),
    identity,
  );
  await visitor.waitForTimeout(1500);

  const demo = await newPage(INBOX, "America/Los_Angeles");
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
  await (await chooser).setFiles({
    name: "parcel.webp",
    mimeType: "image/webp",
    buffer: await file(PHOTO),
  });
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
  const conversation = await row.getAttribute("data-conversation");
  await operator.waitForTimeout(500);
  await nora.click(row);
  await operator.waitForTimeout(1200);
  const drafted = await operator.request.post(`${space}/conversations/${conversation}/messages`, {
    data: { clientId: "draft", body: DRAFT },
    headers: { authorization: `Bearer ${token}` },
  });
  expect(drafted.ok()).toBe(true);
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

  await browser.close();
  await server.stop();
});
