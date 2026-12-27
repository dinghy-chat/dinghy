import { describe, expect, test } from "vitest";
import { aroundWords, holdsWords, wordRanges } from "./find.ts";

describe("wordRanges", () => {
  test("finds every occurrence, ignoring case", () => {
    expect(wordRanges("Refund? REFUND the refund", "refund")).toEqual([
      [0, 6],
      [8, 14],
      [19, 25],
    ]);
  });

  test("does not overlap occurrences", () => {
    expect(wordRanges("aaaa", "aa")).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });

  test("keeps positions after a letter that lowercases to two", () => {
    expect(wordRanges("İstanbul order", "order")).toEqual([[9, 14]]);
  });

  test("takes the words as text, not a pattern", () => {
    expect(wordRanges("costs $5 (or more)", "$5 (or")).toEqual([[6, 12]]);
  });

  test("finds nothing for no words", () => {
    expect(wordRanges("text", "")).toEqual([]);
  });
});

test("holdsWords ignores case", () => {
  expect(holdsWords("My Invoice is wrong", "invoice is")).toBe(true);
  expect(holdsWords("My Invoice is wrong", "invoices")).toBe(false);
});

describe("aroundWords", () => {
  test("keeps a short lead as it is", () => {
    expect(aroundWords("Where is my invoice?", "invoice")).toBe("Where is my invoice?");
  });

  test("a lead without spaces never starts with half an emoji", () => {
    const tail = `${"a".repeat(23)}invoice`;
    expect(aroundWords(`😀${tail}`, "invoice")).toBe(`…${tail}`);
  });

  test("starts a long lead at a whole word", () => {
    const text = "Hello there, I bought the yearly plan last week and the invoice is wrong";
    expect(aroundWords(text, "invoice")).toBe("…plan last week and the invoice is wrong");
  });
});
