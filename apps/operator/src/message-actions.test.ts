import { expect, test } from "vitest";
import { editorAfterSave, lineMenu, quoteOf } from "./message-actions.tsx";
import { seenReason } from "./receipts.tsx";
import type { Line } from "./thread-lines.ts";

const editing = (draft: string) => ({ id: "m1", draft, problem: null });

test("a saved edit closes the editor that still holds the text it sent", () => {
  expect(editorAfterSave(editing("Hello there "), "m1", "Hello there")).toBeNull();
});

test("text typed while the edit saved keeps the editor open with it", () => {
  const newer = editing("Hello there, again");
  expect(editorAfterSave(newer, "m1", "Hello there")).toBe(newer);
});

test("a save of another line leaves the open editor alone", () => {
  const other = { ...editing("Hello there"), id: "m2" };
  expect(editorAfterSave(other, "m1", "Hello there")).toBe(other);
  expect(editorAfterSave(null, "m1", "Hello there")).toBeNull();
});

const mine = (kind: "text" | "note"): Line => ({
  id: "m1",
  seq: 5n,
  body: "Hello",
  attachment: null,
  link: null,
  fromVisitor: false,
  kind,
  createdAt: "2026-11-12T10:00:00.000Z",
  authorOperatorId: "me",
  authorApiKeyId: null,
  authorName: "Me",
  status: "sent",
  replyTo: null,
  editedAt: null,
  deleted: false,
  via: null,
  handoff: null,
  mentions: [],
  outboundId: null,
  sender: null,
  button: null,
});
const who = { meId: "me", isAdmin: false, canWrite: true, canReply: true };
// The visitor read past the line.
const readPast = { readSeq: "9", emails: [], notEmailed: [] };
const noop = () => {};
const act = {
  saveReply: noop,
  saveArticle: noop,
  reply: noop,
  copyText: noop,
  edit: noop,
  info: noop,
  copyLink: noop,
  remove: noop,
};
const menuOf = (line: Line) => lineMenu(line, who, seenReason(line, readPast), act);

test("a note offers no quote in a reply, and its author edits it after the visitor read past it", () => {
  const items = menuOf(mine("note"));
  expect(items.map((item) => item.label)).toEqual([
    "Copy text",
    "Edit",
    "Info",
    "Copy link",
    "Delete",
  ]);
  expect(items.find((item) => item.label === "Edit")?.unavailable).toBeUndefined();
});

test("a read reply still offers Edit with a warning", () => {
  const items = menuOf(mine("text"));
  expect(items.map((item) => item.label)).toContain("Reply");
  const edit = items.find((item) => item.label === "Edit");
  expect(edit).toMatchObject({ hint: "Already read", onSelect: act.edit });
  expect(edit?.unavailable).toBeUndefined();
});

test("email still blocks an edit after the visitor reads the reply in chat", () => {
  const line = mine("text");
  const receipts = { ...readPast, emails: [{ fromSeq: "4", toSeq: "6", sent: true }] };
  const items = lineMenu(line, who, seenReason(line, receipts), act);
  expect(items.find((item) => item.label === "Edit")?.unavailable).toBe("Already sent by email");
});

test("only my sent public answers can start a saved reply", () => {
  const answer = mine("text");
  const offers = (line: Line) => menuOf(line).some((item) => item.label === "Save as reply");
  expect(offers(answer)).toBe(true);
  expect(offers({ ...answer, seq: null })).toBe(false);
  expect(offers({ ...answer, deleted: true })).toBe(false);
  expect(offers({ ...answer, authorOperatorId: "other" })).toBe(false);
  expect(
    lineMenu(answer, { ...who, canWrite: false }, null, act).some(
      (item) => item.label === "Save as reply",
    ),
  ).toBe(false);
});

test("a file's quote shows its name", () => {
  const file: Line = {
    ...mine("text"),
    body: "",
    kind: "file",
    attachment: {
      type: "file",
      name: "invoice.pdf",
      size: 2048,
      url: "https://chat.example.com/f",
    },
  };
  expect(quoteOf(file, "Me").text).toBe("invoice.pdf");
  const removed: Line = { ...file, attachment: { type: "file", removed: true } };
  expect(quoteOf(removed, "Me").text).toBe("");
});

test("an admin can start a help article from their own reply, and a member cannot", () => {
  const labels = (isAdmin: boolean, line: Line) =>
    lineMenu(line, { ...who, isAdmin }, null, act).map((item) => item.label);
  expect(labels(true, mine("text"))).toContain("Save as help article");
  expect(labels(false, mine("text"))).not.toContain("Save as help article");
  expect(labels(true, mine("note"))).not.toContain("Save as help article");
});
