export type Size = { width: number; height: number };

/** The server stores an image at this size at most, so more pixels only slow the upload. */
export const MAX_IMAGE_EDGE_PX = 2560;
/** A photo above this is saved again as a smaller file. Below it, a screenshot stays as it is. */
const HEAVY_IMAGE_BYTES = 2 * 1024 * 1024;

/** Whether an image goes through the phone's encoder before the upload. */
export const needsShrinking = ({ width, height }: Size, bytes: number | null) =>
  Math.max(width, height) > MAX_IMAGE_EDGE_PX || bytes === null || bytes > HEAVY_IMAGE_BYTES;
