import sharp from "sharp";

/** An image of the given size whose bytes do not compress away. */
export function noise(width: number, height: number) {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 2654435761) >>> 24;
  return sharp(raw, { raw: { width, height, channels } });
}

export const png = (width = 40, height = 20) => noise(width, height).png().toBuffer();
export const jpeg = (width = 40, height = 20) => noise(width, height).jpeg().toBuffer();
export const webp = (width = 40, height = 20) => noise(width, height).webp().toBuffer();
