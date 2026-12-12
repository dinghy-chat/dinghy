const HEX_COLOR = /^#?([0-9a-f]{6})$/i;

/** A pasted or typed color as the server stores it, such as `7B2723;` as `#7b2723`, or null. */
export function hexColor(text: string): string | null {
  const digits = HEX_COLOR.exec(text.replace(/[\s;]/g, ""))?.[1];
  return digits === undefined ? null : `#${digits.toLowerCase()}`;
}

export interface Shade {
  hue: number;
  saturation: number;
  brightness: number;
}

/** Hue in degrees, saturation and brightness as fractions of the color plane. */
export function shadeOf(hex: string): Shade {
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  const r = channel(1);
  const g = channel(3);
  const b = channel(5);
  const brightness = Math.max(r, g, b);
  const range = brightness - Math.min(r, g, b);
  if (!range) return { hue: 0, saturation: 0, brightness };
  const sector =
    brightness === r
      ? (g - b) / range
      : brightness === g
        ? 2 + (b - r) / range
        : 4 + (r - g) / range;
  return { hue: ((sector + 6) % 6) * 60, saturation: range / brightness, brightness };
}

export function shadeHex({ hue, saturation, brightness }: Shade): string {
  const channel = (offset: number) => {
    const k = (hue / 60 + offset) % 6;
    const value = brightness * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}
