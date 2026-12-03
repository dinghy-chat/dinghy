import { useLayoutEffect, useRef, useState } from "preact/hooks";

const FOLLOW_DISTANCE_PX = 16;

export function useReading(shown: boolean, delivered: bigint) {
  const log = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0n);

  useLayoutEffect(() => {
    if (!shown) {
      follows.current = true;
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
    const layout = () => {
      if (follows.current) element.scrollTop = element.scrollHeight;
      measure();
    };
    const scroll = () => {
      follows.current =
        element.scrollHeight - element.clientHeight - element.scrollTop <= FOLLOW_DISTANCE_PX;
      setFollowing(follows.current);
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
  /** Stops following, so history that opens above the live thread stays in view. */
  function hold() {
    follows.current = false;
    setFollowing(false);
  }
  return { log, following, seen, follow, hold };
}
