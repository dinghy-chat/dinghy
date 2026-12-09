import { useLayoutEffect, useRef, useState } from "preact/hooks";

const FOLLOW_DISTANCE_PX = 16;

export function useReading(shown: boolean, delivered: bigint) {
  const log = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  // Where the log was when this hook last looked, kept across the effect's runs, so a scroll up
  // still counts when a new reply runs the effect again before the scroll event arrives.
  const lastTop = useRef<number | null>(null);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0n);

  useLayoutEffect(() => {
    if (!shown) {
      follows.current = true;
      lastTop.current = null;
      setFollowing(true);
      return;
    }
    const element = log.current;
    if (!element) return;
    const history = element.firstElementChild;
    if (!history) return;
    const measure = () => {
      const bottom = element.getBoundingClientRect().bottom;
      const entries = history.querySelectorAll<HTMLElement>("[data-seq]");
      let low = 0;
      let high = entries.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if ((entries[mid]?.getBoundingClientRect().top ?? Infinity) < bottom) low = mid + 1;
        else high = mid;
      }
      const seq = BigInt(entries[low - 1]?.dataset.seq ?? 0);
      setSeen(seq < delivered ? seq : delivered);
    };
    // Content that grows after a scroll to the bottom, such as an animated card, also leaves a gap
    // under the view. Only a scroll up from the last position stops following. A layout checks it
    // too, because the scroll event of a move it would undo has not arrived yet.
    const track = () => {
      const top = element.scrollTop;
      if (element.scrollHeight - element.clientHeight - top <= FOLLOW_DISTANCE_PX) {
        follows.current = true;
      } else if (lastTop.current !== null && top < lastTop.current) follows.current = false;
      lastTop.current = top;
      setFollowing(follows.current);
    };
    const layout = () => {
      track();
      if (follows.current) element.scrollTop = element.scrollHeight;
      lastTop.current = element.scrollTop;
      measure();
    };
    const scroll = () => {
      track();
      measure();
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(element);
    observer.observe(history);
    element.addEventListener("scroll", scroll);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", scroll);
    };
  }, [shown, delivered]);

  function follow() {
    follows.current = true;
    setFollowing(true);
    // Scroll after Preact inserts the outgoing line.
    requestAnimationFrame(() => {
      if (log.current) log.current.scrollTop = log.current.scrollHeight;
    });
  }
  return { log, following, seen, follow };
}
