import { useLayoutEffect, useRef, useState } from "preact/hooks";

const FOLLOW_DISTANCE_PX = 16;

export function useReading(shown: boolean, delivered: bigint) {
  const log = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  // Where the log was when this hook last looked, and where it last sat at the bottom, kept across
  // the effect's runs, so a scroll up still counts when a new reply runs the effect again first.
  const lastTop = useRef<number | null>(null);
  const bottomTop = useRef<number | null>(null);
  const [following, setFollowing] = useState(true);
  const [seen, setSeen] = useState(0n);

  useLayoutEffect(() => {
    if (!shown) {
      follows.current = true;
      lastTop.current = null;
      bottomTop.current = null;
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
    const gap = () => element.scrollHeight - element.clientHeight - element.scrollTop;
    const remember = () => {
      lastTop.current = element.scrollTop;
      if (gap() < 1) bottomTop.current = element.scrollTop;
    };
    const scroll = () => {
      if (gap() <= FOLLOW_DISTANCE_PX) follows.current = true;
      else if (lastTop.current !== null && element.scrollTop < lastTop.current) {
        follows.current = false;
      }
      remember();
      setFollowing(follows.current);
      measure();
    };
    const layout = () => {
      // A scroll up whose event has not arrived yet, such as just before a reply, still stops
      // following once it is past the follow distance from where the log last sat at the bottom,
      // as its event would have. Content that shrinks lowers the position, but leaves it there.
      if (
        follows.current &&
        bottomTop.current !== null &&
        bottomTop.current - element.scrollTop > FOLLOW_DISTANCE_PX &&
        gap() > FOLLOW_DISTANCE_PX
      ) {
        follows.current = false;
        setFollowing(false);
      }
      if (follows.current) element.scrollTop = element.scrollHeight;
      remember();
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
