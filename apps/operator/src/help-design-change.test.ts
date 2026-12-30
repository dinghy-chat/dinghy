import { expect, test } from "vitest";
import {
  DEFAULT_HELP_DESIGN,
  type HelpDesign,
  NO_HELP_TEXTS,
} from "../../../packages/widget/src/help-design.ts";
import { designChange, wholeAddress, withTemplate } from "./help-design-change.ts";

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
});

test("an address gets its start", () => {
  expect(wholeAddress("acme.test/shop")).toBe("https://acme.test/shop");
  expect(wholeAddress("hi@acme.test")).toBe("mailto:hi@acme.test");
  expect(wholeAddress("http://acme.test")).toBe("http://acme.test");
  expect(wholeAddress(" ")).toBe("");
});
