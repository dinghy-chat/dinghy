import { type RefObject, useCallback, useEffect, useRef } from "react";

// Motion shows what just changed: a row that moved, a message that came in, a menu that closed. It
// changes no layout and delays nothing, and a device that asks for less motion gets none.

const LEAVE_MS = 120;
const RISE_MS = 180;
const GLIDE_MS = 220;
const BEAT_MS = 260;
/** The rows close a gap once the row that left is mostly gone. */
const GAP_WAIT_MS = 80;
const SETTLE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

export const isLessMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Fades out a copy of an element that is about to go. The element itself goes at once, with its
 * focus and its keys, so nothing waits for the fade.
 */
export function fadeOut(
  element: HTMLElement,
  parent = element.parentElement,
  place: Partial<CSSStyleDeclaration> = {},
) {
  if (parent === null || isLessMotion()) return;
  const copy = element.cloneNode(true) as HTMLElement;
  // A second radio group, label or row must not answer for the real one.
  for (const part of [copy, ...copy.querySelectorAll("[id], [name], [data-conversation]")]) {
    for (const name of ["id", "name", "data-conversation"]) part.removeAttribute(name);
  }
  copy.inert = true;
  copy.ariaHidden = "true";
  copy.classList.add("leaving");
  // Its opening animation must not run again.
  Object.assign(copy.style, { animation: "none", ...place });
  if (element instanceof HTMLDialogElement) {
    // A popover shows over the page as the dialog did, and leaves the page usable.
    copy.removeAttribute("open");
    copy.popover = "manual";
    Object.assign(copy.style, {
      inset: "auto",
      top: `${element.offsetTop}px`,
      left: `${element.offsetLeft}px`,
      width: `${element.offsetWidth}px`,
      height: `${element.offsetHeight}px`,
      maxWidth: "none",
      maxHeight: "none",
      margin: "0",
    });
  }
  const scrolled = [element, ...element.querySelectorAll("*")].map((part) => part.scrollTop);
  parent.append(copy);
  if (copy.popover === "manual") copy.showPopover();
  for (const [index, part] of [copy, ...copy.querySelectorAll("*")].entries()) {
    const top = scrolled[index];
    if (top) part.scrollTop = top;
  }
  copy.animate({ opacity: 0 }, { duration: LEAVE_MS, easing: "ease-in", fill: "forwards" });
  setTimeout(() => copy.remove(), LEAVE_MS);
}

/** Sets `ref` to its element, which fades out when it goes. */
export function useFadeOut<T extends HTMLElement>(ref: RefObject<T | null>) {
  return useCallback(
    (element: T | null) => {
      ref.current = element;
      return () => {
        ref.current = null;
        if (element !== null) fadeOut(element);
      };
    },
    [ref],
  );
}

/** A new message comes up into its place. */
export function rise(element: Element) {
  if (isLessMotion()) return;
  element.animate(
    { opacity: [0, 1], transform: ["translateY(10px)", "none"] },
    { duration: RISE_MS, easing: SETTLE },
  );
}

/** A ref for a count that beats once each time its number changes. */
export function useBeat<T extends HTMLElement>(count: number) {
  const ref = useRef<T>(null);
  const before = useRef(count);
  useEffect(() => {
    if (before.current === count) return;
    before.current = count;
    if (!isLessMotion())
      ref.current?.animate({ scale: [1, 1.25, 1] }, { duration: BEAT_MS, easing: "ease-out" });
  }, [count]);
  return ref;
}

/** Ends the fades in a list that now shows other rows, where a chat that left may be back. */
export function endFades(list: HTMLElement) {
  for (const copy of list.querySelectorAll(":scope > .leaving")) copy.remove();
}

const glides = new WeakMap<Element, Animation>();

/** How far a glide still holds a row from its place, which its rectangle includes. */
const glideOffset = (row: Element) =>
  glides.get(row)?.playState === "running"
    ? new DOMMatrixReadOnly(getComputedStyle(row).transform).m42
    : 0;

export type Places = Map<HTMLElement, DOMRect>;

/** Where a list's rows show now, to read before they change. Null when nothing will move. */
export const placesOf = (list: HTMLElement): Places | null =>
  isLessMotion()
    ? null
    : new Map(
        Array.from(list.children)
          .filter((row): row is HTMLElement => row instanceof HTMLElement && !row.inert)
          .map((row) => [row, row.getBoundingClientRect()]),
      );

/**
 * Moves a list's rows from their `places` to where they are now. A row that left fades out where it
 * was, and a new one fades in. Rows out of the window's sight do not move.
 */
export function glide(list: HTMLElement, places: Places) {
  const rows = Array.from(list.children).filter(
    (row): row is HTMLElement => row instanceof HTMLElement && !row.inert,
  );
  // Read every place before the first write, so the browser lays the list out once.
  const now = rows.map((row) => ({ row, to: row.getBoundingClientRect(), by: glideOffset(row) }));
  const box = list.getBoundingClientRect();
  const isInSight = ({ top, bottom }: { top: number; bottom: number }) =>
    bottom > 0 && top < innerHeight;
  const left = [...places].filter(([row, at]) => !row.isConnected && isInSight(at));
  for (const [row, at] of left) {
    fadeOut(row, list, {
      position: "absolute",
      top: `${at.top - box.top - list.clientTop + list.scrollTop}px`,
      left: `${at.left - box.left - list.clientLeft}px`,
      width: `${at.width}px`,
    });
  }
  const timing: KeyframeAnimationOptions = {
    duration: GLIDE_MS,
    delay: left.length > 0 ? GAP_WAIT_MS : 0,
    easing: SETTLE,
    fill: "backwards",
  };
  for (const { row, to, by } of now) {
    const top = to.top - by;
    const from = places.get(row);
    glides.get(row)?.cancel();
    if (from === undefined) {
      if (isInSight(to)) row.animate({ opacity: [0, 1] }, timing);
      continue;
    }
    if (!isInSight(from) && !isInSight({ top, bottom: top + to.height })) continue;
    // A row from far down the list starts at the window's edge.
    const start = Math.max(-to.height, Math.min(from.top, innerHeight));
    const distance = start - top;
    if (Math.abs(distance) < 1) continue;
    // The row that goes up passes over the ones that make room for it.
    const over =
      distance > 0 ? { zIndex: [1, 1], background: Array(2).fill("var(--surface)") } : {};
    glides.set(
      row,
      row.animate({ transform: [`translateY(${distance}px)`, "none"], ...over }, timing),
    );
  }
}
