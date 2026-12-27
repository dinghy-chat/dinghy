import { setImmediate } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import type { OutboundMessage } from "./api.ts";
import { textOf } from "./template-text.tsx";

afterEach(() => vi.unstubAllGlobals());

test("only the newest account read can finish a move, and sign-out cancels pending reads", async () => {
  browserGlobals();
  const { accountReads } = await import("./session.ts");
  const opening = Promise.withResolvers<Response>();
  const moving = Promise.withResolvers<Response>();
  const refresh = Promise.withResolvers<Response>();
  const old = Promise.withResolvers<Response>();
  const requests = [opening, moving, refresh, old];
  vi.stubGlobal("fetch", () => requests.shift()?.promise);
  const show = vi.fn();
  const account = accountReads(show);
  account.load();
  account.move("/invite");
  account.load();
  refresh.resolve(Response.json({ id: "new" }));
  await setImmediate();
  expect(show).toHaveBeenCalledWith({ id: "new" }, "/invite");
  moving.resolve(Response.json({ id: "previous" }));
  opening.resolve(Response.json({ id: "first" }));
  await setImmediate();
  expect(show).toHaveBeenCalledOnce();
  account.load();
  account.cancel();
  old.resolve(Response.json({ id: "signed-out" }));
  await setImmediate();
  expect(show).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(0);
});

function browserGlobals() {
  vi.stubGlobal("history", { state: null });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", { documentElement: { dataset: {} }, addEventListener() {} });
}

test("a local push subscription only counts when the server accepts it", async () => {
  browserGlobals();
  const { syncDevice } = await import("./notifications.tsx");
  const device = { toJSON: () => ({ endpoint: "https://push.example/device" }) };
  vi.stubGlobal("window", { Notification: {}, PushManager: {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({ pushManager: { getSubscription: async () => device } }),
    },
  });
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 403 }));
  await expect(syncDevice()).rejects.toMatchObject({ status: 403 });
  vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
  expect(await syncDevice()).toBe(device);
});

test("only outbound messages from a key carry the automatic label", async () => {
  browserGlobals();
  const { OutboundList } = await import("./outbound.tsx");
  const time = "2026-01-15T10:00:00Z";
  const render = (kind: OutboundMessage["author"]["kind"]) =>
    renderToStaticMarkup(
      createElement(OutboundList, {
        messages: [
          {
            id: "message",
            visitorId: "visitor",
            conversationId: null,
            status: "sent",
            statusReason: null,
            sender: null,
            author: { kind, id: "sender", name: "Alex", via: null },
            body: "Hello",
            createdAt: time,
            sendAt: time,
            readAt: null,
            repliedAt: null,
            dismissedAt: null,
            cancelledAt: null,
          },
        ],
        onCancel() {},
      }),
    );
  expect(render("operator")).not.toContain("Automatic");
  expect(render("key")).toContain("Automatic");
});

test("only a lone editor break is empty, with real breaks preserved in copied ranges", () => {
  class Box {
    dataset = {};
    childNodes: unknown[];
    constructor(children: unknown[]) {
      this.childNodes = children;
    }
    get firstChild() {
      return this.childNodes[0];
    }
    get lastChild() {
      return this.childNodes.at(-1);
    }
  }
  vi.stubGlobal("HTMLElement", Box);
  const br = () => ({ nodeName: "BR" });
  const editor = (...nodes: unknown[]) => textOf(new Box(nodes) as unknown as Node);
  expect(editor(br())).toBe("");
  expect(editor(br(), br())).toBe("\n");
  expect(editor({ textContent: "One" }, br(), { textContent: "Two" })).toBe("One\nTwo");
  expect(textOf({ childNodes: [br()] } as unknown as Node)).toBe("\n");
});

test("the loading sidebar reserves one row for each view", async () => {
  browserGlobals();
  const { NAV } = await import("./shortcuts.tsx");
  const { SideSkeleton } = await import("./skeleton.tsx");
  const html = renderToStaticMarkup(createElement(SideSkeleton));
  expect(html.match(/class="bone-nav"/g)).toHaveLength(NAV.length);
});
