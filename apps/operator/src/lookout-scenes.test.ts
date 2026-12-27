import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({
  matches: false,
}));
const { PALETTE: P } = await import("./pixel.ts");
const { drawLapping } = await import("./pond.ts");
const { drawScope, drawSweep } = await import("./lookout-scenes.ts");

/** A canvas that keeps the color of each pixel drawn, and counts the pixels. */
function fakeCanvas() {
  const pixels = new Map<string, string>();
  let painted = 0;
  const ctx = {
    fillStyle: "",
    fillRect(x: number, y: number, w: number, h: number) {
      for (let j = 0; j < h; j += 1) {
        for (let i = 0; i < w; i += 1) pixels.set(`${x + i},${y + j}`, ctx.fillStyle);
      }
      painted += w * h;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, pixels, painted: () => painted };
}

/** The sonar as it was drawn before the still scope was kept apart: every pixel on each frame. */
function drawWhole(ctx: CanvasRenderingContext2D, time: number) {
  const CX = 55;
  const S = { cy: 38, r: 30, turnPerS: 1.6, trail: 0.9, glow: 0.12, beam: 0.45, pingS: 2.5 };
  const { cy, r } = S;
  const fill = (color: string, x: number, y: number, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const sweep = (time * S.turnPerS) % (Math.PI * 2);
  const ping = ((time % S.pingS) / S.pingS) * r;
  for (let y = -r - 1; y <= r + 1; y += 1) {
    for (let x = -r - 1; x <= r + 1; x += 1) {
      const d = Math.hypot(x, y);
      if (d > r + 1) continue;
      let color: string = d > r ? P.k : d < r * 0.55 ? P["9"] : P.k;
      if (d <= r) {
        const isGrid =
          Math.abs(d - r / 3) < 0.5 || Math.abs(d - (2 * r) / 3) < 0.5 || x === 0 || y === 0;
        if (isGrid) color = P["0"];
        const angle = (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2);
        const behind = (sweep - angle + Math.PI * 2) % (Math.PI * 2);
        if (behind < S.trail) color = behind < S.glow ? P.l : behind < S.beam ? P.p : P.b;
        if (ping > 3 && Math.abs(d - ping) < 0.6) color = P.s;
      }
      fill(color, CX + x, cy + y);
    }
  }
  fill(P.y, CX - 1, cy - 1, 2, 2);
  for (const [x, y] of [
    [0, -r - 3],
    [0, r + 2],
    [-r - 3, 0],
    [r + 2, 0],
  ] as const) {
    fill(P.Y, CX + x - 1, cy + y, 2, 2);
  }
  fill(P.t, CX - 16, cy + r + 4, 32, 3);
  fill(P.T, CX - 16, cy + r + 6, 32, 1);
}

test("the water keeps its two-pixel dashes on both sides of the post", () => {
  const { ctx, pixels } = fakeCanvas();
  drawLapping(ctx, 10, -8, 7, 0, 4, 0);
  expect([...pixels.keys()]).toEqual(["2,0", "3,0", "6,0", "7,0", "10,0", "11,0", "14,0", "15,0"]);
});

test("the still scope and the sweep over it draw the same sonar as before", () => {
  for (const time of [0, 0.4, 1.3, 2.2, 3.9, 7.1]) {
    const whole = fakeCanvas();
    drawWhole(whole.ctx, time);
    const split = fakeCanvas();
    drawScope(split.ctx);
    drawSweep(split.ctx, time);
    expect(split.pixels).toEqual(whole.pixels);
  }
});

test("each frame of the sonar paints a small part of the scope", () => {
  const scope = fakeCanvas();
  drawScope(scope.ctx);
  for (const time of [0, 1.3, 2.2]) {
    const frame = fakeCanvas();
    drawSweep(frame.ctx, time);
    expect(frame.painted()).toBeLessThan(scope.painted() / 4);
  }
});
