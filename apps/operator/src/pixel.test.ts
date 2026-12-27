import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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

describe("a scene that nothing changes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
    frames.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs the screen for `seconds` at 60 Hz, and returns how many frames the art asked for. */
  function watch(seconds: number): number {
    let asked = 0;
    for (let frame = 0; frame < seconds * 60; frame += 1) {
      vi.advanceTimersByTime(1000 / 60);
      const step = frames.shift();
      if (step !== undefined) asked += 1;
      step?.(performance.now());
    }
    return asked;
  }

  test("rests after 35 seconds, and moves again once it is drawn again", () => {
    const loop = animate({} as HTMLCanvasElement, () => {});
    expect(watch(34)).toBe(34 * 60);
    watch(2);
    expect(watch(60)).toBe(0);
    loop.redraw();
    expect(watch(34)).toBe(34 * 60);
    watch(2);
    expect(watch(60)).toBe(0);
    loop.stop();
  });

  test("ends its move before it rests", () => {
    // A blink that starts with the last frame, and one drawn frame later is still going.
    let eyesShut = false;
    const loop = animate(
      {} as HTMLCanvasElement,
      (_deltaS, now) => {
        eyesShut = now - start > 34_990 && now - start < 36_000;
      },
      () => eyesShut,
    );
    const start = performance.now();
    watch(35.5);
    expect(eyesShut).toBe(true);
    watch(1);
    expect(eyesShut).toBe(false);
    expect(watch(10)).toBe(0);
    loop.stop();
  });
});

test("the gull takes the second leap even when another fish jumps during its dive", async () => {
  const { createPerch } = await import("./perch.ts");
  const { PALETTE } = await import("./pixel.ts");
  frames.length = 0;
  vi.stubGlobal("devicePixelRatio", 1);
  const orange: number[] = [];
  const ctx = {
    canvas: { width: 110, height: 78 },
    fillStyle: "",
    setTransform() {},
    save() {},
    restore() {},
    clearRect() {},
    fillRect(x: number, y: number) {
      // Only a fish has orange pixels in the air just above the pond.
      if (y >= 46 && y < 58 && ctx.fillStyle === PALETTE.o) orange.push(x);
    },
  };
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    getContext: () => ctx,
  });
  const perch = createPerch(canvas as unknown as HTMLCanvasElement, "big", 1, {
    activity: new EventTarget(),
  });
  const catches: (() => void)[] = [];
  perch.onSecondLeap = (_, take) => catches.push(take);
  for (const clientX of [30, 45, 70]) {
    canvas.dispatchEvent(Object.assign(new Event("click"), { clientX, clientY: 64 }));
  }
  expect(catches).toHaveLength(1);
  catches[0]?.();
  frames.shift()?.(performance.now() + 400);
  perch.stop();
  expect(orange.some((x) => x < 42)).toBe(true);
  expect(orange.some((x) => x >= 45 && x < 58)).toBe(false);
  expect(orange.some((x) => x >= 70)).toBe(true);
});
