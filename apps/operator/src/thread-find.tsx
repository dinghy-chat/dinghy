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

/** The find bar's words, while it is open. */
export interface Find {
  query: string;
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
 * one text, so words that a link or bold type splits are found too.
 */
function textRanges(root: Element, words: string): Range[] {
  const pieces: { node: Text; start: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest(NOT_ITS_WORDS)) continue;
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
      for (const part of message?.querySelectorAll(ITS_WORDS) ?? []) {
        (id === chosen ? now : others).push(...textRanges(part, words));
      }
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
 * The messages that hold the find bar's words, and the one it shows. New words go to their newest
 * match. A match that comes in later does not move the log, nor does a match the operator stepped to.
 */
export function useFind(
  log: RefObject<HTMLDivElement | null>,
  lines: Line[],
  find: Find | null,
  jump: (id: string, smoothly: boolean) => boolean,
) {
  const words = find?.query.trim() ?? "";
  const ids = useMemo(() => (words === "" ? [] : foundIds(lines, words)), [lines, words]);
  const [picked, setPicked] = useState<{ words: string; id: string } | null>(null);
  const chosen = picked?.words === words && ids.includes(picked.id) ? picked.id : null;
  const newest = ids.at(-1) ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: jump is new on each render.
  useEffect(() => {
    if (chosen !== null || newest === null) return;
    setPicked({ words, id: newest });
    jump(newest, false);
  }, [chosen, newest, words]);
  useMarks(log, lines, { words, ids, chosen });

  /** Steps to the older match with -1 and the newer one with 1, around the ends. */
  const step = (by: -1 | 1) => {
    const at = chosen === null ? ids.length - 1 : ids.indexOf(chosen);
    const id = ids[(at + by + ids.length) % ids.length];
    if (id === undefined) return;
    setPicked({ words, id });
    jump(id, true);
  };
  return {
    words,
    count: ids.length,
    /** 1 for the oldest match. */
    position: chosen === null ? 0 : ids.indexOf(chosen) + 1,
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
          {count === 0 ? t("findNone") : t("findPosition", { position, count })}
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
