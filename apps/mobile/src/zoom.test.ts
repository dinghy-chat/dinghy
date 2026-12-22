import { expect, test } from "vitest";
import { MAX_IMAGE_EDGE_PX, needsShrinking } from "./image-size";
import { clampZoom, MAX_ZOOM, moveZoom, NO_ZOOM, TAP_ZOOM, tapZoom } from "./zoom";

const screen = { width: 400, height: 800 };
const middle = { x: 0, y: 0 };

test("a pinch keeps the point between the fingers in place", () => {
  const from = { center: { x: 50, y: 100 }, distance: 100 };
  const zoom = moveZoom(NO_ZOOM, from, { ...from, distance: 200 }, screen);
  // The image's point under the fingers was at 50, 100 and is drawn at x + 50 * scale.
  expect(zoom).toEqual({ scale: 2, x: -50, y: -100 });
});

test("a zoom stays between the whole image and its limit, with no edge pulled into view", () => {
  const from = { center: middle, distance: 100 };
  expect(moveZoom(NO_ZOOM, from, { center: middle, distance: 10 }, screen)).toEqual(NO_ZOOM);
  expect(moveZoom(NO_ZOOM, from, { center: middle, distance: 9000 }, screen).scale).toBe(MAX_ZOOM);
  expect(clampZoom({ scale: 2, x: 999, y: -999 }, screen)).toEqual({ scale: 2, x: 200, y: -400 });
});

test("one finger drags a zoomed image", () => {
  const start = { scale: 2, x: 0, y: 0 };
  const from = { center: middle, distance: 0 };
  const to = { center: { x: 30, y: -20 }, distance: 0 };
  expect(moveZoom(start, from, to, screen)).toEqual({ scale: 2, x: 30, y: -20 });
});

test("a double tap zooms in and out", () => {
  const zoomed = tapZoom(NO_ZOOM, { x: 10, y: 0 }, screen);
  expect(zoomed.scale).toBe(TAP_ZOOM);
  expect(tapZoom(zoomed, middle, screen)).toBe(NO_ZOOM);
});

test("only a large or heavy photo is saved again before the upload", () => {
  const small = { width: 1200, height: 800 };
  expect(needsShrinking(small, 300_000)).toBe(false);
  expect(needsShrinking(small, 5_000_000)).toBe(true);
  expect(needsShrinking(small, null)).toBe(true);
  expect(needsShrinking({ width: 800, height: MAX_IMAGE_EDGE_PX + 1 }, 300_000)).toBe(true);
});
