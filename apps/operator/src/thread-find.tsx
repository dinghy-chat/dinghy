/** @jsxImportSource react */
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { holdsWords, wordRanges } from "./find.ts";
import { Icon } from "./icons.tsx";
import { t } from "./text.ts";
import { isStatusLine } from "./thread-line.tsx";
import type { Line } from "./thread-lines.ts";

/** The names of the CSS highlights: every match, and the matches in the chosen message. */
const MARKED = "find";
const MARKED_NOW = "find-now";
/** The parts of a message that hold its own words, and not a label or a quote. */
const ITS_WORDS = ".msg, .handoff-text";
const NOT_ITS_WORDS = ".note-label, .quote, .link-card";
/** The elements that start a new line, which no match runs across. */
const BLOCKS = "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, div";

/** The find bar's words, while it is open. */
export interface Find {
  query: string;
  /** Stands for one opening of the bar. A new one starts again at the newest match. */
  opening: object;
  /** Grows each time the operator asks for the bar, so it takes the focus. */
  focusAsks: number;
  setQuery(query: string): void;
  close(): void;
}

/** The IDs of the messages, notes and handoff notes that hold the words, oldest first. */
const foundIds = (lines: Line[], words: string) =>
  lines
    .filter((line) => !line.deleted && !isStatusLine(line) && holdsWords(line.body, words))
    .map((line) => line.id);

/**
 * A range for each occurrence of the words in the text under `root`. It reads the text nodes as
 * one text, so words that a link or bold type splits are found too, with a line break between
 * paragraphs, which the words never hold.
 */
function textRanges(root: Element, words: string): Range[] {
  const pieces: { node: Text; start: number }[] = [];
  let text = "";
  let block: Element | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest(NOT_ITS_WORDS)) continue;
    const nodeBlock = node.parentElement?.closest(BLOCKS) ?? null;
    if (pieces.length > 0 && nodeBlock !== block) text += "\n";
    block = nodeBlock;
    pieces.push({ node, start: text.length });
    text += node.data;
  }
  // The last piece that starts before a position holds it. An end may be the end of a piece.
  const backwards = [...pieces].reverse();
  const ranges: Range[] = [];
  for (const [start, end] of wordRanges(text, words)) {
    const first = backwards.find((piece) => piece.start <= start);
    const last = backwards.find((piece) => piece.start < end);
    if (first === undefined || last === undefined) continue;
    const range = new Range();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    ranges.push(range);
  }
  return ranges;
}

/** The ranges of the words in a message's own text. */
const messageRanges = (message: Element, words: string) =>
  [...message.querySelectorAll(ITS_WORDS)].flatMap((part) => textRanges(part, words));

/** The first occurrence of the words in a message, to scroll a long one to it. */
export const firstMatch = (message: Element, words: string): Range | null =>
  messageRanges(message, words)[0] ?? null;

/** Marks the words in the found messages, without touching the DOM that React draws. */
function useMarks(
  log: RefObject<HTMLDivElement | null>,
  lines: Line[],
  found: { words: string; ids: string[]; chosen: string | null },
) {
  const { words, ids, chosen } = found;
  // biome-ignore lint/correctness/useExhaustiveDependencies: new lines draw new text to mark.
  useEffect(() => {
    // Browsers before 2024 have no CSS highlights, and still find and step through the messages.
    if (!("highlights" in CSS) || log.current === null || ids.length === 0) return;
    const others: Range[] = [];
    const now: Range[] = [];
    for (const id of ids) {
      const message = log.current.querySelector(`#message-${CSS.escape(id)}`);
      if (message !== null) (id === chosen ? now : others).push(...messageRanges(message, words));
    }
    CSS.highlights.set(MARKED, new Highlight(...others));
    CSS.highlights.set(MARKED_NOW, new Highlight(...now));
    return () => {
      CSS.highlights.delete(MARKED);
      CSS.highlights.delete(MARKED_NOW);
    };
  }, [lines, words, ids, chosen]);
}

/**
 * The messages that hold the find bar's words, and the one it shows. Once the thread has loaded,
 * each opening of the bar and each new words go to their newest match, once, unless the operator
 * stepped first. A match that comes in later does not move the log.
 */
export function useFind(
  log: RefObject<HTMLDivElement | null>,
  lines: Line[],
  find: Find | null,
  loaded: boolean,
  jump: (id: string, smoothly: boolean, words: string) => boolean,
) {
  const words = find?.query.trim() ?? "";
  const opening = find?.opening ?? null;
  const ids = useMemo(() => (words === "" ? [] : foundIds(lines, words)), [lines, words]);
  const [picked, setPicked] = useState<{ opening: object; words: string; id: string } | null>(null);
  const isPicked =
    picked !== null &&
    picked.opening === opening &&
    picked.words === words &&
    ids.includes(picked.id);
  const newest = ids.at(-1) ?? null;
  const shown = isPicked ? picked.id : newest;
  const started = useRef<{ opening: object; words: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: jump is new on each render.
  useEffect(() => {
    // Emptied words start again, so the same words typed back go to their newest match.
    if (words === "") started.current = null;
    if (!loaded || opening === null || words === "") return;
    if (started.current?.opening === opening && started.current.words === words) return;
    started.current = { opening, words };
    if (newest === null) return;
    setPicked({ opening, words, id: newest });
    jump(newest, false, words);
  }, [loaded, opening, words, newest]);
  useMarks(log, lines, { words, ids, chosen: shown });

  /** Steps to the older match with -1 and the newer one with 1, around the ends. */
  const step = (by: -1 | 1) => {
    const at = shown === null ? ids.length - 1 : ids.indexOf(shown);
    const id = ids[(at + by + ids.length) % ids.length];
    if (id === undefined || opening === null) return;
    // A step before the thread has loaded keeps its match when the last page comes.
    started.current = { opening, words };
    setPicked({ opening, words, id });
    jump(id, true, words);
  };
  return {
    words,
    count: ids.length,
    loaded,
    /** 1 for the oldest match. */
    position: shown === null ? 0 : ids.indexOf(shown) + 1,
    step,
  };
}

/**
 * The bar over the log that finds words in this conversation. Enter steps to the older match, as
 * it starts at the newest, and Shift+Enter to the newer one. Escape closes it, from any of its
 * controls, and goes no further, so it never leaves the conversation.
 */
export function FindBar({ find, found }: { find: Find; found: ReturnType<typeof useFind> }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (find.focusAsks > 0) input.current?.focus();
  }, [find.focusAsks]);
  const { words, count, position, step } = found;
  return (
    <search
      className="find-bar"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        find.close();
      }}
    >
      <Icon name="search" size={16} />
      <input
        ref={input}
        type="text"
        aria-label={t("findLabel")}
        placeholder={t("findLabel")}
        maxLength={100}
        value={find.query}
        onChange={(event) => find.setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          step(event.shiftKey ? 1 : -1);
        }}
      />
      {words !== "" && (
        <span className="find-count" role="status">
          {!found.loaded
            ? t("loading")
            : count === 0
              ? t("findNone")
              : t("findPosition", { position, count })}
        </span>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={t("findOlder")}
        title={t("findOlder")}
        disabled={count === 0}
        onClick={() => step(-1)}
      >
        <Icon name="arrowUp" size={16} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t("findNewer")}
        title={t("findNewer")}
        disabled={count === 0}
        onClick={() => step(1)}
      >
        <Icon name="arrowDown" size={16} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t("findClose")}
        title={t("findClose")}
        onClick={find.close}
      >
        <Icon name="close" size={16} />
      </button>
    </search>
  );
}
