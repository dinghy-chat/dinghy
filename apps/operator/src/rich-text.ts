// The composer edits rich text, and messages and drafts stay in the small Markdown that
// packages/widget/src/markdown.ts reads. This writes the editor's content as that Markdown, and
// holds the composer's rules for pastes and link addresses.
import type { JSONContent } from "@tiptap/react";
import { isBareLink, SAFE_LINK } from "../../../packages/widget/src/markdown.ts";

type Mark = NonNullable<JSONContent["marks"]>[number];

/** A run of text and the formats on it, with a line break as "\n". */
interface Run {
  text: string;
  marks: Mark[];
}

const hasMark = (run: Run, type: string) => run.marks.some((mark) => mark.type === type);
const hrefOf = (run: Run): string | undefined => {
  const href = run.marks.find((mark) => mark.type === "link")?.attrs?.href;
  return typeof href === "string" ? href : undefined;
};

/**
 * Puts marks around text, with its spaces outside them: the parser reads `**bold **` as stars,
 * as Markdown does.
 */
function around(text: string, open: string, close: string): string {
  const [, lead = "", core = "", trail = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];
  return core === "" ? text : `${lead}${open}${core}${close}${trail}`;
}

/** Bold or italic: a group of the runs with the mark, between `mark`s. */
const emphasis = (type: string, mark: string) => ({
  group: (run: Run) => (hasMark(run, type) ? mark : undefined),
  wrap: (text: string) => around(text, mark, mark),
});

/**
 * Each level groups the runs that share one format and wraps the group once: a link outside,
 * then bold, then italic. Text that is bold and italic at once becomes `***text***`.
 */
const LEVELS: {
  group(run: Run): string | undefined;
  wrap(text: string, group: string, before: string, after: string): string;
}[] = [
  {
    group: hrefOf,
    wrap: (text, href, before, after) =>
      text.trim() === href &&
      isBareLink(href) &&
      !(/\w$/.test(before) && /^\S/.test(text)) &&
      !(/\S$/.test(text) && /^\S/.test(after))
        ? text
        : // The parser ends the address at its first ")".
          around(text, "[", `](${href.replace(/\(/g, "%28").replace(/\)/g, "%29")})`),
  },
  emphasis("bold", "**"),
  emphasis("italic", "*"),
];

// The widget closes inline code at the first backtick. Leave that text literal.
const inlineCode = (text: string) => (text.includes("`") ? text : around(text, "`", "`"));

function inline(runs: Run[], level = 0): string {
  const step = LEVELS[level];
  if (step === undefined) {
    return runs.map((run) => (hasMark(run, "code") ? inlineCode(run.text) : run.text)).join("");
  }
  let out = "";
  for (let at = 0; at < runs.length; ) {
    const group = step.group(runs[at] as Run);
    let end = at + 1;
    while (end < runs.length && step.group(runs[end] as Run) === group) end += 1;
    const text = inline(runs.slice(at, end), level + 1);
    out += group === undefined ? text : step.wrap(text, group, out, runs[end]?.text ?? "");
    at = end;
  }
  return out;
}

const runsOf = (node: JSONContent): Run[] =>
  (node.content ?? []).map((child) => ({
    text: child.type === "hardBreak" ? "\n" : (child.text ?? ""),
    marks: child.marks ?? [],
  }));

const codeOf = (node: JSONContent) =>
  (node.content ?? []).map((child) => child.text ?? "").join("");

const isList = (node: JSONContent) => node.type === "bulletList" || node.type === "orderedList";

/** A list's items, one line each, as the parser reads only one line for an item. */
function listLines(list: JSONContent): string[] {
  const ordered = list.type === "orderedList";
  const start = Number(list.attrs?.start ?? 1);
  return (list.content ?? []).flatMap((item, index) => {
    const marker = ordered ? `${start + index}.` : "-";
    const children = item.content ?? [];
    const words = children
      .filter((child) => !isList(child))
      // A list item holds one line, so its code block becomes inline code.
      .map((child) => (child.type === "codeBlock" ? inlineCode(codeOf(child)) : block(child)))
      .map((part) => part.replace(/\s*\n\s*/g, " "))
      .join(" ");
    // The parser has no nested lists, so a nested item follows as an item of its own.
    return [`${marker} ${words}`, ...children.filter(isList).flatMap(listLines)];
  });
}

function block(node: JSONContent): string {
  switch (node.type) {
    case "bulletList":
    case "orderedList":
      return listLines(node).join("\n");
    case "codeBlock":
      return `\`\`\`\n${codeOf(node)}\n\`\`\``;
    case "blockquote":
      return (node.content ?? [])
        .map(block)
        .join("\n\n")
        .split("\n")
        .map((line) => (line === "" ? ">" : `> ${line}`))
        .join("\n");
    default:
      return inline(runsOf(node));
  }
}

/** The editor's document as Markdown, with empty paragraphs left out. */
export function toMarkdown(doc: JSONContent): string {
  return (doc.content ?? [])
    .map(block)
    .filter((text) => text.trim() !== "")
    .join("\n\n");
}

const FORMATTED_HTML = /<(strong|b|em|i|a|code|pre|ul|ol|blockquote)[\s>]/i;

/**
 * Whether pasted HTML has formatting of its own. Without it, the paste's text is read as Markdown,
 * as a code editor's HTML holds the marks as plain text.
 */
export const hasFormatting = (html: string): boolean => FORMATTED_HTML.test(html);

const EMAIL = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/;

/**
 * The address for a typed link: mailto: in front of an email address and https:// in front of
 * any other address with no scheme, "" to remove the link,
 * or undefined when no message could hold it.
 */
export function linkHref(typed: string): string | undefined {
  const trimmed = typed.trim();
  if (trimmed === "") return "";
  if (EMAIL.test(trimmed)) return `mailto:${trimmed}`;
  // A scheme, but not the port in "localhost:3000".
  const href = /^[a-z][a-z+.-]*:(?!\d)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return SAFE_LINK.test(href) ? href : undefined;
}
