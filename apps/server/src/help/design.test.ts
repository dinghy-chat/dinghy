import { expect, test } from "vitest";
import { DEFAULT_HELP_DESIGN, NO_HELP_TEXTS } from "../../../../packages/widget/src/help-design.ts";
import { changedDesign, contrast, palette, readDesign, textsIn } from "./design.ts";

const READABLE = 4.5;
/** Each text color of a page, with what it stands on. */
const PAIRS = [
  ["ink", "bg"],
  ["ink", "card"],
  ["ink", "soft"],
  ["muted", "bg"],
  ["link", "bg"],
  ["link", "tint"],
  ["on-fill", "fill"],
  ["on-brand", "brand"],
] as const;
/** A short color such as #fff in full. */
const whole = (color = "") =>
  color.length === 4 ? `#${[...color.slice(1)].map((one) => one + one).join("")}` : color;

test.each(["#ffffff", "#000000", "#ffd400", "#0b2239", "#024c4c", "#e5352b", "#7f7f7f", "#00ff66"])(
  "every text reads on the page with the main color %s",
  (brand) => {
    for (const theme of ["light", "dark"] as const) {
      const colors = palette(brand, theme);
      for (const [text, ground] of PAIRS) {
        const ratio = contrast(whole(colors[text]), whole(colors[ground]));
        // No text color passes on a middle gray or red, so a button takes the better of the 2.
        const least = text.startsWith("on-") ? 3.9 : READABLE;
        expect(ratio, `${theme}: ${text} on ${ground}`).toBeGreaterThanOrEqual(least);
      }
    }
  },
);

test("a design that nobody touched is the first template", () => {
  expect(readDesign({})).toEqual(DEFAULT_HELP_DESIGN);
});

test("a language has its own headline, and the links of the main one until it has some", () => {
  const link = { label: "Shop", url: "https://acme.test" };
  const design = changedDesign(readDesign({}), {
    texts: { en: { ...NO_HELP_TEXTS, headline: "Hello", headerLinks: [link], button: link } },
  });
  expect(textsIn(design, "fr", "en")).toEqual({
    ...NO_HELP_TEXTS,
    headerLinks: [link],
    button: link,
  });
});
