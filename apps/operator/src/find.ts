// Finding words in text, as the server's search does: the whole phrase, ignoring case.

/** How many characters a search preview keeps before the words, so they show in one line. */
const LEAD_CHARS = 24;

/** Where each occurrence of the words starts and ends in the text. */
export function wordRanges(text: string, words: string): [start: number, end: number][] {
  const haystack = text.toLowerCase();
  const needle = words.toLowerCase();
  const ranges: [number, number][] = [];
  if (needle === "") return ranges;
  for (
    let at = haystack.indexOf(needle);
    at >= 0;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    ranges.push([at, at + needle.length]);
  }
  return ranges;
}

export const holdsWords = (text: string, words: string) =>
  text.toLowerCase().includes(words.toLowerCase());

/**
 * The text from a little before the words, so a one-line preview shows them. It starts at a whole
 * word, after an ellipsis.
 */
export function aroundWords(text: string, words: string): string {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  if (at <= LEAD_CHARS) return text;
  const lead = text.slice(at - LEAD_CHARS, at);
  const wordStart = lead.search(/\s\S/);
  return `…${text.slice(at - LEAD_CHARS + (wordStart < 0 ? 0 : wordStart + 1))}`;
}
