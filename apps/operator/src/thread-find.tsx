/** @jsxImportSource react */
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { holdsWords, wordRanges } from "./find.ts";
import { Icon } from "./icons.tsx";
import { t } from "./text.ts";
import { isStatusLine } from "./thread-line.tsx";
import type { Line } from "./thread-lines.ts";

/** Fewer characters would mark most of the thread. */
const FIND_MIN = 2;
/** The names of the CSS highlights: every match, and the matches in the chosen message. */
const MARKED = "find";
const MARKED_NOW = "find-now";
/** The parts of a bubble that are not its message's own words. */
const NOT_ITS_WORDS = ".note-label, .quote, .link-card";

/** The find bar's words, while it is open. */
export interface Find {
  query: string;
  /** Grows each time the operator asks for the bar, so it takes the focus. */
  focusAsks: number;
  setQuery(query: string): void;
  close(): void;
}

/** The IDs of the messages and notes that hold the words, oldest first. */
const foundIds = (lines: Line[], words: string) =>
  lines
    .filter(
      (line) =>
        !line.deleted &&
        line.handoff === null &&
        !isStatusLine(line) &&
        holdsWords(line.body, words),
    )
    .map((line) => line.id);

/** A range for each occurrence of the words in the text under `root`. */
function textRanges(root: Element, words: string): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest(NOT_ITS_WORDS)) continue;
    for (const [start, end] of wordRanges(node.textContent ?? "", words)) {
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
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
      const bubble = log.current.querySelector(`#message-${CSS.escape(id)} .msg`);
      if (bubble !== null) (id === chosen ? now : others).push(...textRanges(bubble, words));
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
 * The messages that hold the find bar's words, and the one it shows. It shows the newest until the
 * operator steps to another, and scrolls to it.
 */
export function useFind(
  log: RefObject<HTMLDivElement | null>,
  lines: Line[],
  find: Find | null,
  jump: (id: string, smoothly: boolean) => boolean,
) {
  const query = find?.query.trim() ?? "";
  const words = query.length >= FIND_MIN ? query : "";
  const ids = useMemo(() => (words === "" ? [] : foundIds(lines, words)), [lines, words]);
  const [picked, setPicked] = useState<{ words: string; id: string } | null>(null);
  const pickedId = picked?.words === words && ids.includes(picked.id) ? picked.id : null;
  const newest = pickedId === null ? (ids.at(-1) ?? null) : null;
  const chosen = pickedId ?? newest;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new newest match scrolls.
  useEffect(() => {
    if (newest !== null) jump(newest, false);
  }, [newest]);
  useMarks(log, lines, { words, ids, chosen });

  /** Steps to the older match with -1 and the newer one with 1, around the ends. */
  const step = (by: -1 | 1) => {
    if (ids.length === 0) return;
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
 * it starts at the newest, and Shift+Enter to the newer one. Escape closes it.
 */
export function FindBar({ find, found }: { find: Find; found: ReturnType<typeof useFind> }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (find.focusAsks > 0) input.current?.focus();
  }, [find.focusAsks]);
  const { words, count, position, step } = found;
  return (
    <search className="find-bar">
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
          if (event.key === "Escape") find.close();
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
