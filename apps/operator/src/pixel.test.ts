import { expect, test, vi } from "vitest";

// The kit reads the motion setting as it loads, and animates on the browser's frames.
const frames: FrameRequestCallback[] = [];
vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
}));
vi.stubGlobal("requestAnimationFrame", (step: FrameRequestCallback) => frames.push(step));
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal(
  "IntersectionObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
vi.stubGlobal("document", {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
});
const { animate } = await import("./pixel.ts");

/** How many times the art draws in one second of a screen that shows `hz` frames a second. */
function drawsInASecond(hz: number): number {
  frames.length = 0;
  let draws = 0;
  const start = performance.now();
  const loop = animate({} as HTMLCanvasElement, () => {
    draws += 1;
  });
  for (let frame = 1; frame <= hz; frame += 1) frames.shift()?.(start + (frame * 1000) / hz);
  loop.stop();
  return draws;
}

test("pixel art draws about 30 times a second, whatever the screen's rate", () => {
  for (const hz of [60, 120, 144]) {
    expect(drawsInASecond(hz)).toBeGreaterThanOrEqual(28);
    expect(drawsInASecond(hz)).toBeLessThanOrEqual(31);
  }
});
