import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { wrapInList } from "@tiptap/pm/schema-list";
import { AllSelection, EditorState, TextSelection } from "@tiptap/pm/state";
import { getSchema } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { expect, test } from "vitest";
import { splitSelectedLines } from "./composer-lines.ts";
import { toMarkdown } from "./rich-text.ts";

const schema = getSchema([StarterKit]);
const nodeType = (name: string) => {
  const found = schema.nodes[name];
  if (!found) throw new Error(`Missing node type ${name}`);
  return found;
};
const markType = (name: string) => {
  const found = schema.marks[name];
  if (!found) throw new Error(`Missing mark type ${name}`);
  return found;
};

const p = (...children: ProseMirrorNode[]) => nodeType("paragraph").create(null, children);
const text = (value: string) => schema.text(value);
const linked = (value: string, href: string) =>
  schema.text(value, [markType("link").create({ href })]);
const br = () => nodeType("hardBreak").create();
const makeDoc = (...blocks: ProseMirrorNode[]) => nodeType("doc").create(null, blocks);

/** Runs splitSelectedLines and wraps the resulting selection in a bullet or ordered list. */
function applyList(
  state: EditorState,
  kind: "bulletList" | "orderedList",
): { state: EditorState; markdown: string } {
  let tr = state.tr;
  splitSelectedLines(tr, true);
  let next = state.apply(tr);
  wrapInList(nodeType(kind))(next, (wrapped) => {
    tr = wrapped;
  });
  next = next.apply(tr);
  return { state: next, markdown: toMarkdown(next.doc.toJSON()) };
}

test("bullet list on selected hard-break lines turns only those lines into list items", () => {
  const ios = "https://apps.apple.com/pt/app/shipmail-business-email/id6803963849?l=en-GB";
  const android = "https://play.google.com/store/apps/details?id=to.shipmail.app";
  const doc = makeDoc(
    p(
      text("Intro message :)"),
      br(),
      br(),
      text("iOS: "),
      linked(ios, ios),
      br(),
      text("Android: "),
      linked(android, android),
    ),
  );
  // Select the last two lines (iOS and Android), leaving the intro line unselected.
  const iosStart = 1 + "Intro message :)".length + 2;
  const end = doc.content.size - 1;
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, iosStart, end) });

  const { state: after, markdown } = applyList(state, "bulletList");
  expect(markdown).toBe(`Intro message :)\n\n- iOS: ${ios}\n- Android: ${android}`);
  expect(after.doc.childCount).toBe(2);
  expect(after.doc.child(0).type.name).toBe("paragraph");
  expect(after.doc.child(1).type.name).toBe("bulletList");
  expect(after.doc.child(1).childCount).toBe(2);
});

test("ordered list keeps lines before and after the selection as regular paragraphs", () => {
  const doc = makeDoc(
    p(text("Before"), br(), text("First"), br(), text("Second"), br(), br(), text("After")),
  );
  const firstStart = 1 + "Before".length + 1;
  const secondEnd = firstStart + "First".length + 1 + "Second".length;
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, firstStart, secondEnd),
  });

  const { markdown } = applyList(state, "orderedList");
  expect(markdown).toBe("Before\n\n1. First\n2. Second\n\nAfter");
});

test("selection starting at end of previous line or spanning a blank line ignores unselected lines", () => {
  const doc = makeDoc(p(text("Intro"), br(), br(), text("One"), br(), br(), text("Two")));
  // Start right at the end of "Intro" (before the first hard break) through "Two".
  const introEnd = 1 + "Intro".length;
  const end = doc.content.size - 1;
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, introEnd, end) });

  const { markdown } = applyList(state, "bulletList");
  expect(markdown).toBe("Intro\n\n- One\n- Two");
});

test("collapsed caret on a trailing blank line starts a list on that line without pulling in the text above", () => {
  const doc = makeDoc(p(text("Here are the links:"), br(), br()));
  const end = doc.content.size - 1;
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, end, end) });

  const { state: after } = applyList(state, "bulletList");
  expect(after.doc.childCount).toBe(2);
  expect(after.doc.child(0).type.name).toBe("paragraph");
  expect(after.doc.child(0).textContent).toBe("Here are the links:");
  expect(after.doc.child(1).type.name).toBe("bulletList");
  expect(after.doc.child(1).childCount).toBe(1);
  expect(after.selection.empty).toBe(true);
  expect(after.selection.$from.parent.textContent).toBe("");
});

test("collapsed caret on a middle line turns only that line into a list item and keeps caret offset", () => {
  const doc = makeDoc(p(text("Intro"), br(), text("Item"), br(), text("Outro")));
  const caret = 1 + "Intro".length + 1 + 2; // between "It" and "em"
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, caret, caret) });

  const { state: after, markdown } = applyList(state, "bulletList");
  expect(markdown).toBe("Intro\n\n- Item\n\nOutro");
  expect(after.selection.empty).toBe(true);
  expect(after.selection.$from.parentOffset).toBe(2);
});

test("multi-paragraph selection with hard breaks splits every touched paragraph and preserves backward direction", () => {
  const doc = makeDoc(
    p(text("Intro"), br(), text("One")),
    p(text("Two"), br(), text("Three"), br(), text("Outro")),
  );
  const oneStart = 1 + "Intro".length + 1;
  const para2Start = doc.child(0).nodeSize + 1;
  const threeEnd = para2Start + "Two".length + 1 + "Three".length;
  // Backward selection: anchor at end of "Three", head at start of "One".
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, threeEnd, oneStart),
  });

  const tr = state.tr;
  expect(splitSelectedLines(tr, true)).toBe(true);
  expect(tr.selection.anchor).toBeGreaterThan(tr.selection.head);
  const { markdown } = applyList(state, "bulletList");
  expect(markdown).toBe("Intro\n\n- One\n- Two\n- Three\n\nOutro");
});

test("paragraphs inside a list item are left untouched when toggling lists", () => {
  const item = nodeType("listItem").create(null, p(text("One"), br(), text("Two")));
  const doc = makeDoc(nodeType("bulletList").create(null, [item]));
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 3, 9) });

  expect(splitSelectedLines(state.tr, true)).toBe(false);
});

test("code block mode keeps selected lines together in one paragraph while separating lines before and after", () => {
  const doc = makeDoc(
    p(text("Run:"), br(), text("npm i"), br(), br(), text("npm test"), br(), text("Done")),
  );
  const start = 1 + "Run:".length + 1;
  const end = start + "npm i".length + 2 + "npm test".length;
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, start, end) });

  const tr = state.tr;
  expect(splitSelectedLines(tr, false)).toBe(true);
  const next = state.apply(tr);
  expect(next.doc.childCount).toBe(3);
  expect(next.doc.child(0).textContent).toBe("Run:");
  expect(next.doc.child(1).textBetween(0, next.doc.child(1).content.size, "\n", "\n")).toBe(
    "npm i\n\nnpm test",
  );
  expect(next.doc.child(2).textContent).toBe("Done");
  expect(next.doc.textBetween(next.selection.from, next.selection.to, "\n", "\n")).toBe(
    "npm i\n\nnpm test",
  );
});

test("select all (AllSelection) turns every hard-break line into its own list item", () => {
  const doc = makeDoc(p(text("First"), br(), text("Second"), br(), text("Third")));
  const state = EditorState.create({ doc, selection: new AllSelection(doc) });

  const { markdown } = applyList(state, "bulletList");
  expect(markdown).toBe("- First\n- Second\n- Third");
});

test("partial selection across two lines converts both full lines and preserves selection offsets", () => {
  const doc = makeDoc(p(text("Intro"), br(), text("iOS: app"), br(), text("Android: app")));
  const from = 1 + "Intro".length + 1 + 2; // "S: app"
  const to = 1 + "Intro".length + 1 + "iOS: app".length + 1 + 7; // "Android"
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });

  const { state: after, markdown } = applyList(state, "bulletList");
  expect(markdown).toBe("Intro\n\n- iOS: app\n- Android: app");
  expect(after.selection.$from.parentOffset).toBe(2);
  expect(after.selection.$to.parentOffset).toBe(7);
});
