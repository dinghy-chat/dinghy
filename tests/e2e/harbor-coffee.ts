// Harbor Coffee on a real server, for the recordings in readme-demo.spec.ts and docs-pictures.spec.ts:
// the shop's page with the widget, where Elena is signed in, and the inbox of its owner, Nora.
import { readFile } from "node:fs/promises";
import { chromium, devices, expect } from "@playwright/test";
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
import { launcher } from "./widget.ts";

type E2EServer = Awaited<ReturnType<typeof startE2EServer>>;

/** The smallest window that shows the contact's details beside the chat. */
export const INBOX_WINDOW = { width: 1200, height: 750 };
/** A smaller window of the same shape, so the chat in it looks larger. */
const SHOP_WINDOW = { width: 960, height: 600 };
const SHOP_PAGE = `${harbor.SITE}/shop/harbor-house-espresso`;

export const ELENA = {
  userId: "c_1702",
  name: "Elena Rossi",
  email: "elena.rossi@limonaia.example",
  attributes: { plan: "Subscriber", orders: 8, favorite: "Harbor House Espresso" },
};
export const QUESTION = "Hi! My parcel arrived like this";
export const DRAFT =
  "I'm so sorry, Elena! **A new bag ships today**, free of charge. Keep what's left of this one.";
export const THANKS = "Wow, that was fast. Thank you!";

const file = (path: string) => readFile(new URL(`../../apps/operator/${path}`, import.meta.url));

/** The photo of a damaged parcel, as a file input takes it. */
export const parcelPhoto = async () => ({
  name: "parcel.webp",
  mimeType: "image/webp",
  buffer: await file("demo-files/damaged-parcel.webp"),
});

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
@media(min-width:1200px){
body{font-size:17px}
header{height:76px;padding:0 48px}
main{grid-template-columns:520px 1fr;gap:48px;padding:48px}
main>img{width:520px;height:640px}
h1{font-size:38px}
}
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

/** Harbor Coffee, as `chat demo` writes it, with the look of the public demo. */
async function fillShop({ owner, workspace }: E2EServer, skippedChat?: number) {
  const team = await ensureOperators(owner, harbor.TEAM);
  const members = Object.entries(harbor.TEAM).map(([key, { role }]) => ({
    operatorId: teammateId(team, key),
    role,
  }));
  await withWorkspace(owner, workspace.id, (tx) => addMembers(tx, workspace.id, members));
  const CONVERSATIONS = harbor.CONVERSATIONS.filter((_, index) => index !== skippedChat);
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

export async function openHarborCoffee({
  frameWidth,
  beforeLoad,
  skippedChat,
}: {
  /** The width of a screenshot, in pixels. */
  frameWidth: number;
  /** Runs in each page before its own scripts. */
  beforeLoad?: () => void;
  /** A chat to leave out, by its place in the story. */
  skippedChat?: number;
}) {
  const server = await startE2EServer({ "/": { html: shopPage } });
  await fillShop(server, skippedChat);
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
  const newPage = async (viewport: typeof INBOX_WINDOW, timezoneId: string) => {
    const context = await browser.newContext({
      userAgent: devices["Desktop Chrome"].userAgent.replace(
        /\(.*?\)/,
        "(Macintosh; Intel Mac OS X 10_15_7)",
      ),
      viewport,
      deviceScaleFactor: frameWidth / viewport.width,
      locale: "en-US",
      timezoneId,
    });
    if (beforeLoad) await context.addInitScript(beforeLoad);
    context.setDefaultTimeout(10_000);
    return context.newPage();
  };

  const operator = await newPage(INBOX_WINDOW, "America/Los_Angeles");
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

  const visitor = await newPage(SHOP_WINDOW, "Europe/Rome");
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

  return {
    server,
    newPage,
    operator,
    visitor,
    /** Claude suggests a reply, which waits for the operator. */
    async suggest(conversation: string, body: string) {
      const drafted = await operator.request.post(
        `${space}/conversations/${conversation}/messages`,
        { data: { clientId: "draft", body }, headers: { authorization: `Bearer ${token}` } },
      );
      expect(drafted.ok()).toBe(true);
    },
    async close() {
      await browser.close();
      await server.stop();
    },
  };
}
