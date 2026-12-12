import { useLayoutEffect, useRef, useState } from "preact/hooks";

const FOLLOW_DISTANCE_PX = 16;

export function useReading(shown: boolean, delivered: bigint) {
  const log = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  // Where the log was when this hook last looked, and how far the visitor has scrolled up from the
  // bottom while following, kept across the effect's runs, so a scroll up still counts when a new
  // reply runs the effect again before the scroll event arrives. Content that grows moves neither.
  const lastTop = useRef<number | null>(null);
  const away = useRef(0);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0n);

  useLayoutEffect(() => {
    if (!shown) {
      follows.current = true;
      lastTop.current = null;
      away.current = 0;
      setFollowing(true);
      // The next open measures the restored history, which may end at a lower position.
      setSeen(0n);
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
    const gap = () => element.scrollHeight - element.clientHeight - element.scrollTop;
    const scroll = () => {
      const top = element.scrollTop;
      const moved = lastTop.current === null ? 0 : lastTop.current - top;
      if (gap() <= FOLLOW_DISTANCE_PX) {
        away.current = follows.current ? Math.max(0, away.current + moved) : gap();
        follows.current = true;
      } else if (moved > 0) follows.current = false;
      lastTop.current = top;
      setFollowing(follows.current);
      measure();
    };
    const layout = () => {
      // A scroll up whose event has not arrived yet, such as just before a reply, stops following
      // once the visitor is past the follow distance, as its event would have. Content that shrinks
      // also lowers the position, but leaves it at the bottom.
      const pending = lastTop.current === null ? 0 : lastTop.current - element.scrollTop;
      if (
        follows.current &&
        pending > 0 &&
        away.current + pending > FOLLOW_DISTANCE_PX &&
        gap() > FOLLOW_DISTANCE_PX
      ) {
        follows.current = false;
        setFollowing(false);
      }
      if (follows.current) {
        element.scrollTop = element.scrollHeight;
        away.current = 0;
      }
      lastTop.current = element.scrollTop;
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
