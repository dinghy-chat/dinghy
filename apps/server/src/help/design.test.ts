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
  ["on-brand", "glow"],
  ["on-brand", "shade"],
  ["on-brand", "chip"],
  ["muted", "soft"],
] as const;
/** Every mix of 6 steps of red, green and blue, and the grays that neither text color reads on. */
const STEPS = ["00", "33", "66", "99", "cc", "ff"];
const BRANDS = STEPS.flatMap((r) => STEPS.flatMap((g) => STEPS.map((b) => `#${r}${g}${b}`)));

test.each([...BRANDS, "#ffd400", "#0b2239", "#e5352b", "#7f7f7f", "#808080", "#00ff66"])(
  "every text reads on the page with the main color %s",
  (brand) => {
    for (const theme of ["light", "dark"] as const) {
      const colors = palette(brand, theme);
      for (const [text, ground] of PAIRS) {
        const ratio = contrast(colors[text] ?? "", colors[ground] ?? "");
        expect(ratio, `${theme}: ${text} on ${ground}`).toBeGreaterThanOrEqual(READABLE);
      }
    }
  },
);

test("a color that text reads on stays as the team chose it", () => {
  for (const color of ["#0b2239", "#024c4c", "#ffd400", "#00ff00"])
    expect(palette(color, "light")).toMatchObject({ brand: color, fill: color });
});

test("a language whose words are all empty leaves the design", () => {
  const hello = { ...NO_HELP_TEXTS, headline: "Hello" };
  const design = changedDesign(readDesign({}), { texts: { en: hello, fr: hello } });
  expect(changedDesign(design, { texts: { fr: NO_HELP_TEXTS } }).texts).toEqual({ en: hello });
});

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
