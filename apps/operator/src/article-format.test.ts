import { expect, test } from "vitest";
import { type ArticleFormat, formatEdit } from "./article-format.ts";

/** The text after a press with `[` and `]` around the selection, with the new selection marked. */
function press(format: ArticleFormat, marked: string) {
  const from = marked.indexOf("«");
  const to = marked.indexOf("»") - 1;
  const text = marked.replace(/[«»]/g, "");
  const edit = formatEdit(format, text, from, to);
  const after = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  const [start, end] = edit.select;
  return `${after.slice(0, start)}«${after.slice(start, end)}»${after.slice(end)}`;
}

test("a mark goes around the selected words, and a second press takes it back", () => {
  expect(press("bold", "Open «Billing» now")).toBe("Open **«Billing»** now");
  expect(press("bold", "Open **«Billing»** now")).toBe("Open «Billing» now");
  expect(press("italic", "Open *«Billing»* now")).toBe("Open «Billing» now");
  expect(press("italic", "Open **«Billing»** now")).toBe("Open ***«Billing»*** now");
});

test("a list or a heading takes whole lines", () => {
  expect(press("numbers", "First\nSec«ond\nThi»rd")).toBe("First\n«1. Second\n2. Third»");
  expect(press("bullets", "1. O«ne\n2. T»wo")).toBe("«- One\n- Two»");
  expect(press("bullets", "- O«ne\n- T»wo")).toBe("«One\nTwo»");
  expect(press("heading", "Refunds«»")).toBe("## Refunds«»");
  expect(press("heading", "### Refunds«»")).toBe("Refunds«»");
  expect(press("tip", "A tip«»\nMore")).toBe("| A tip«»\nMore");
});

test("a link selects its address, or the place of its words when there are none", () => {
  expect(press("link", "See «the docs»")).toBe("See [the docs](«https://»)");
  expect(press("link", "See «»")).toBe("See [«»](https://)");
});
