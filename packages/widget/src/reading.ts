import { useLayoutEffect, useRef, useState } from "preact/hooks";

const FOLLOW_DISTANCE_PX = 16;

export function useReading(shown: boolean, delivered: bigint) {
  const log = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0n);

  useLayoutEffect(() => {
    const element = log.current;
    if (!shown || !element) return;
    const history = element.firstElementChild;
    if (!history) return;
    function measure() {
      if (!element || !history) return;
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
    }
    function layout() {
      if (follows.current && element) element.scrollTop = element.scrollHeight;
      measure();
    }
    function scroll() {
      if (!element) return;
      follows.current =
        element.scrollHeight - element.clientHeight - element.scrollTop <= FOLLOW_DISTANCE_PX;
      setFollowing(follows.current);
      measure();
    }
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

  useLayoutEffect(() => {
    if (!shown) {
      follows.current = true;
      setFollowing(true);
    }
  }, [shown]);
  return { log, following, seen };
}
