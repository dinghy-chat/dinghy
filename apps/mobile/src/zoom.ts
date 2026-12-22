import type { Size } from "./image-size";

// The zoom of a full-screen image, as pure rules so tests run in Node.

export const MAX_ZOOM = 4;
/** What a double tap zooms to. */
export const TAP_ZOOM = 2.5;

export type Point = { x: number; y: number };
/** `x` and `y` move the image from the middle of the screen, in points. */
export type Zoom = Point & { scale: number };
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };

const within = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

/** The zoom inside its limits: no smaller than the screen, and no edge pulled into view. */
export function clampZoom({ scale, x, y }: Zoom, screen: Size): Zoom {
  const kept = Math.min(MAX_ZOOM, Math.max(1, scale));
  return {
    scale: kept,
    x: within(x, (screen.width * (kept - 1)) / 2),
    y: within(y, (screen.height * (kept - 1)) / 2),
  };
}

/**
 * The zoom after a pinch or a drag that started at `start`. The point of the image that was between
 * the fingers stays between them. Points count from the middle of the screen.
 */
export function moveZoom(
  start: Zoom,
  from: { center: Point; distance: number },
  to: { center: Point; distance: number },
  screen: Size,
): Zoom {
  const ratio = from.distance > 0 && to.distance > 0 ? to.distance / from.distance : 1;
  const scale = Math.min(MAX_ZOOM, Math.max(1, start.scale * ratio));
  const grown = scale / start.scale;
  return clampZoom(
    {
      scale,
      x: to.center.x - (from.center.x - start.x) * grown,
      y: to.center.y - (from.center.y - start.y) * grown,
    },
    screen,
  );
}

/** A double tap zooms in on its place, or out again. */
export const tapZoom = (zoom: Zoom, at: Point, screen: Size): Zoom =>
  zoom.scale > 1
    ? NO_ZOOM
    : clampZoom({ scale: TAP_ZOOM, x: at.x * (1 - TAP_ZOOM), y: at.y * (1 - TAP_ZOOM) }, screen);
