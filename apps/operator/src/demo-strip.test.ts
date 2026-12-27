import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, test, vi } from "vitest";

afterAll(() => vi.unstubAllGlobals());

test("only the demo says that it is one", async () => {
  // The app follows the browser's history from its first import.
  vi.stubGlobal("history", { state: null });
  vi.stubGlobal("addEventListener", () => {});
  const { DemoStrip, demoMode } = await import("./demo-strip.tsx");
  const shown = () => renderToStaticMarkup(createElement(DemoStrip));
  expect(shown()).toBe("");
  demoMode.isOn = true;
  expect(shown()).toContain("Nothing you type leaves your browser.");
});
