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
    // Content that grows after a scroll to the bottom, such as an animated card, also leaves a gap
    // under the view. Only a scroll up from the last position stops following.
    let lastTop = element.scrollTop;
    const layout = () => {
      if (follows.current) element.scrollTop = element.scrollHeight;
      lastTop = element.scrollTop;
      measure();
    };
    const scroll = () => {
      const top = element.scrollTop;
      if (element.scrollHeight - element.clientHeight - top <= FOLLOW_DISTANCE_PX) {
        follows.current = true;
      } else if (top < lastTop) follows.current = false;
      lastTop = top;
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
  return { log, following, seen, follow };
}
