import { afterEach, expect, test, vi } from "vitest";
import type { DinghyApi, QueuedCall } from "./shared.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function load(queue: QueuedCall[]) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("Dinghy", { q: queue });
  vi.stubGlobal("__dinghy", undefined);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal(
    "CSSStyleSheet",
    class {
      replaceSync() {}
    },
  );
  const button = { style: { display: "" }, setAttribute() {}, classList: { add() {} } };
  const host = { style: { setProperty() {} }, dataset: {}, attachShadow: () => ({ append() {} }) };
  const appended = vi.fn();
  vi.stubGlobal("document", {
    currentScript: { src: "https://chat.example/widget/loader.js", dataset: { key: "wk_test" } },
    createElement: (tag: string) => (tag === "button" ? button : host),
    body: { append: appended },
  });
  const appearance = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => appearance.promise);
  await import("./loader.ts");
  appearance.resolve(Response.json({ launcher: "hidden" }));
  await globalThis.__dinghy?.appearance;
  expect(appended).toHaveBeenCalledWith(host);
  return { button, api: globalThis.Dinghy as DinghyApi };
}

test("a show queued before the settings arrive overrides a hidden default", async () => {
  const { button, api } = await load([["show"]]);
  expect(button.style.display).not.toBe("none");
  api.hide();
  expect(button.style.display).toBe("none");
});

test("unsubscribing immediately also cancels the initial state callback", async () => {
  const { api, button } = await load([]);
  expect(button.style.display).toBe("none");
  const stopped = vi.fn();
  const active = vi.fn();
  api.on("unread", stopped)();
  api.on("unread", active);
  await Promise.resolve();
  expect(stopped).not.toHaveBeenCalled();
  expect(active).toHaveBeenCalledExactlyOnceWith(0);
});
