/** What a button of the article editor writes. */
export type ArticleFormat = "heading" | "bold" | "italic" | "link" | "bullets" | "numbers" | "tip";

/** A change to a text: what goes in the place of `from` to `to`, and what is selected after it. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  select: [from: number, to: number];
}

const MARKS = { bold: "**", italic: "*" };
/** What a line of each kind starts with. `any` finds it on a line that has it already. */
const LINES = {
  heading: { any: /^#{1,6} /, start: () => "## " },
  bullets: { any: /^[-*] /, start: () => "- " },
  numbers: { any: /^\d+[.)] /, start: (index: number) => `${index + 1}. ` },
  tip: { any: /^\|{1,3} /, start: () => "| " },
};
/** The start of a line of any kind, which another kind replaces. */
const ANY_START = /^(?:#{1,6}|[-*]|\d+[.)]|\|{1,3}) /;
const LINK_START = "https://";

function wrap(text: string, from: number, to: number, mark: string): TextEdit {
  const words = text.slice(from, to);
  const isMarked = text.slice(from - mark.length, from) === mark && text.startsWith(mark, to);
  // The star of an italic word next to bold ones belongs to the bold.
  const isBoldStar = mark === "*" && text.slice(from - 2, from) === "**";
  if (isMarked && !isBoldStar) {
    const start = from - mark.length;
    return {
      from: start,
      to: to + mark.length,
      insert: words,
      select: [start, start + words.length],
    };
  }
  const start = from + mark.length;
  return { from, to, insert: `${mark}${words}${mark}`, select: [start, start + words.length] };
}

function lines(text: string, from: number, to: number, kind: keyof typeof LINES): TextEdit {
  const { any, start } = LINES[kind];
  const first = text.lastIndexOf("\n", from - 1) + 1;
  const end = text.indexOf("\n", to);
  const last = end < 0 ? text.length : end;
  const all = text.slice(first, last).split("\n");
  const isOn = all.every((line) => any.test(line));
  const insert = all
    .map((line, index) => (isOn ? "" : start(index)) + line.replace(ANY_START, ""))
    .join("\n");
  // With nothing selected, the caret stays at the end of its line, to type on.
  const until = first + insert.length;
  return { from: first, to: last, insert, select: [from === to ? until : first, until] };
}

/** The change that a button makes to the selected part of an article. A second press takes it back. */
export function formatEdit(
  format: ArticleFormat,
  text: string,
  from: number,
  to: number,
): TextEdit {
  if (format === "bold" || format === "italic") return wrap(text, from, to, MARKS[format]);
  if (format !== "link") return lines(text, from, to, format);
  const words = text.slice(from, to);
  const at = from + words.length + 3;
  const insert = `[${words}](${LINK_START})`;
  // With no words yet, the caret goes between the brackets.
  return {
    from,
    to,
    insert,
    select: words === "" ? [from + 1, from + 1] : [at, at + LINK_START.length],
  };
}
