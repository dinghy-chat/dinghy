/** @jsxImportSource preact */
import type { ComponentChildren, RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

const ENTER_MS = 180;
const EXIT_MS = 130;
const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
const lessMotion = () => matchMedia("(prefers-reduced-motion: reduce)");

function stopMotion(animation: Animation, reduce: MediaQueryList) {
  const finish = () => {
    if (reduce.matches) animation.finish();
  };
  reduce.addEventListener("change", finish);
  return () => {
    animation.onfinish = null;
    animation.cancel();
    reduce.removeEventListener("change", finish);
  };
}

/** The API closes at once. Keep only the inert panel on screen until its exit finishes. */
export function usePanelMotion(
  panel: RefObject<HTMLElement | null>,
  shown: boolean,
  fullPage: boolean,
) {
  const [held, setHeld] = useState(false);
  useLayoutEffect(() => {
    const element = panel.current;
    const reduce = lessMotion();
    if (!element || fullPage || reduce.matches) {
      setHeld(false);
      return;
    }
    const rest = { opacity: 1, transform: "none" };
    const animation = shown
      ? element.animate(
          [{ opacity: 0, transform: "var(--enter-panel,translateY(10px) scale(.985))" }, rest],
          { duration: ENTER_MS, easing: EASE_OUT },
        )
      : element.animate([rest, { opacity: 0, transform: "translateY(8px)" }], {
          duration: EXIT_MS,
          easing: "ease-in",
          fill: "forwards",
        });
    if (shown) setHeld(true);
    else animation.onfinish = () => setHeld(false);
    return stopMotion(animation, reduce);
  }, [panel, shown, fullPage]);
  return held;
}

type EmailView = "ask" | "saved" | "compose" | "empty";

/** Measure the two real layouts so translated copy and validation errors fit during a change. */
export function EmailSlot({
  view,
  dock,
  children,
}: {
  view: EmailView;
  dock?: boolean;
  children: ComponentChildren;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const lastHeight = useRef(0);
  const lastView = useRef<EmailView | null>(null);
  useLayoutEffect(() => {
    const element = slot.current;
    if (!element) return;
    const old = lastView.current;
    lastView.current = view;
    const height = element.offsetHeight;
    const from = lastHeight.current;
    lastHeight.current = height;
    const reduce = lessMotion();
    if ((!old && view !== "ask") || view === "empty" || reduce.matches) return;
    const animation = element.animate(
      [
        { height: `${from}px`, opacity: 0.6, overflow: "clip" },
        { height: `${height}px`, opacity: 1, overflow: "clip" },
      ],
      { duration: ENTER_MS, easing: EASE_OUT },
    );
    return stopMotion(animation, reduce);
  }, [view]);
  // The form can grow on validation, and the composer grows as the visitor types.
  useLayoutEffect(() => {
    const element = slot.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      lastHeight.current = element.offsetHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={slot} class={dock ? "email-slot dock" : "email-slot"}>
      {children}
    </div>
  );
}
