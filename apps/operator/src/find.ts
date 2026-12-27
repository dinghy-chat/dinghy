// Finding words in text, as the server's search does: the whole phrase, ignoring case. A pattern
// ignores case on the text itself, so a position in it is a position in the text: lowercasing
// first would move every position after a letter such as İ, which lowercases to two.

/** How many characters a search preview keeps before the words, so they show in one line. */
const LEAD_CHARS = 24;

const phrase = (words: string, flags: string) =>
  new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);

/** Where each occurrence of the words starts and ends in the text. */
export function wordRanges(text: string, words: string): [start: number, end: number][] {
  if (words === "") return [];
  return [...text.matchAll(phrase(words, "giu"))].map((found) => [
    found.index,
    found.index + found[0].length,
  ]);
}

export const holdsWords = (text: string, words: string) => phrase(words, "iu").test(text);

/**
 * The text from a little before the words, so a one-line preview shows them. It starts at a whole
 * word, after an ellipsis.
 */
export function aroundWords(text: string, words: string): string {
  const at = text.search(phrase(words, "iu"));
  if (at <= LEAD_CHARS) return text;
  const lead = text.slice(at - LEAD_CHARS, at);
  const wordStart = lead.search(/\s\S/);
  // With no word break the slice can start halfway through a surrogate pair.
  const offset = wordStart < 0 ? Number(/^[\uDC00-\uDFFF]/u.test(lead)) : wordStart + 1;
  return `…${text.slice(at - LEAD_CHARS + offset)}`;
}
