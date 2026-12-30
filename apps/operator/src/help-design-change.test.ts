import { inflateRawSync } from "node:zlib";
import { expect, test } from "vitest";
import {
  DEFAULT_HELP_DESIGN,
  type HelpDesign,
  NO_HELP_TEXTS,
} from "../../../packages/widget/src/help-design.ts";
import {
  designChange,
  packed,
  shownChange,
  wholeAddress,
  withTemplate,
} from "./help-design-change.ts";

const saved = DEFAULT_HELP_DESIGN;

test("another template brings its look, and keeps what the team chose", () => {
  expect(withTemplate(saved, "cover")).toMatchObject({
    header: "image",
    font: "serif",
    corners: "square",
  });
  const own: HelpDesign = { ...saved, font: "rounded", header: "plain" };
  expect(withTemplate(own, "cover")).toMatchObject({
    header: "plain",
    font: "rounded",
    corners: "square",
  });
});

test("the guide never keeps a photo header, which it does not show", () => {
  const photo: HelpDesign = { ...saved, header: "image" };
  expect(withTemplate(photo, "guide").header).toBe("color");
});

test("a save sends the parts that changed, without empty rows", () => {
  expect(designChange(saved, { ...saved })).toEqual({});
  const shop = { label: " Shop ", url: "https://acme.test" };
  const texts = {
    ...NO_HELP_TEXTS,
    suggestions: ["Refunds", " "],
    headerLinks: [shop, { label: "", url: "" }],
  };
  expect(designChange(saved, { ...saved, font: "serif", texts: { en: texts } })).toEqual({
    font: "serif",
    texts: {
      en: {
        ...NO_HELP_TEXTS,
        suggestions: ["Refunds"],
        headerLinks: [{ label: "Shop", url: "https://acme.test" }],
      },
    },
  });
  // A new row with nothing in it is no change.
  const blank = { ...NO_HELP_TEXTS, suggestions: [""] };
  expect(designChange(saved, { ...saved, texts: { en: blank } })).toEqual({});
});

test("the database's own order of keys is no change", () => {
  const stored = {
    button: { url: "https://acme.test", label: "Account" },
    headline: "Hi",
    footerLinks: [],
    headerLinks: [],
    suggestions: [],
  };
  const design: HelpDesign = { ...saved, texts: { en: stored } };
  expect(designChange(design, { ...design })).toEqual({});
  const icons: HelpDesign = { ...saved, icons: { a: "truck", b: "coffee" } };
  expect(designChange(icons, { ...icons, icons: { b: "coffee", a: "truck" } })).toEqual({});
  expect(designChange(icons, { ...icons, icons: { b: "truck", a: "truck" } })).not.toEqual({});
});

test("the preview of a language has the unsaved links of the main one", () => {
  const texts = { en: NO_HELP_TEXTS, fr: NO_HELP_TEXTS, de: NO_HELP_TEXTS };
  expect(shownChange({ font: "serif", texts }, "fr", "en")).toEqual({
    font: "serif",
    texts: { en: NO_HELP_TEXTS, fr: NO_HELP_TEXTS },
  });
  expect(shownChange({ texts: { de: NO_HELP_TEXTS } }, "fr", "en")).toEqual({});
});

test("a full design in 2 languages fits in an address", async () => {
  const links = (locale: string, many: number) =>
    Array.from({ length: many }, (_, at) => ({
      label: `お問い合わせと配送についてのご案内 ${at}`,
      url: `https://acme.test/${locale}/help-and-contact/page-${at}?from=help-center`,
    }));
  const words = (locale: string) => ({
    headline: "どのようなご用件でしょうか",
    suggestions: ["配送", "返金", "解約", "請求書"],
    headerLinks: links(locale, 5),
    button: links(locale, 1)[0] ?? null,
    footerLinks: links(locale, 8),
  });
  const text = JSON.stringify({ ...saved, texts: { ja: words("ja"), en: words("en") } });
  const small = await packed(text);
  expect(small).toMatch(/^[\w-]+$/);
  // Some proxies cut an address at 8 KB.
  expect(small.length).toBeLessThan(4_000);
  expect(inflateRawSync(Buffer.from(small, "base64url")).toString("utf8")).toBe(text);
});

test("an address gets its start", () => {
  expect(wholeAddress("acme.test/shop")).toBe("https://acme.test/shop");
  expect(wholeAddress("hi@acme.test")).toBe("mailto:hi@acme.test");
  expect(wholeAddress("http://acme.test")).toBe("http://acme.test");
  expect(wholeAddress(" ")).toBe("");
});
