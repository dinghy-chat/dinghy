import { useCallback, useEffect, useRef, useState } from "react";
import type { DinghyApi } from "./api";

/** The server forgets an operator 30 seconds after their last beat. */
const PRESENCE_EVERY_MS = 10_000;

type Viewers = Record<string, string[]>;

/** Whether the same operators have the same conversations open. The server's order says nothing. */
function isSame(a: Viewers, b: Viewers) {
  const marks = (viewers: Viewers) =>
    Object.entries(viewers)
      .flatMap(([conversationId, ids]) => ids.map((id) => `${conversationId} ${id}`))
      .sort()
      .join();
  return marks(a) === marks(b);
}

/**
 * Keeps the operator online for visitors while the app is open, as the web app does, and says who
 * else has a conversation open. Presence is best effort: the next beat, or the server's expiry,
 * puts a lost one right.
 */
export function usePresence(api: DinghyApi, openedId: string | null, isActive: boolean) {
  const [viewers, setViewers] = useState<Viewers>({});
  const last = useRef<{ api: DinghyApi; viewing: string | null }>({ api, viewing: null });
  const signedOut = useRef(false);

  useEffect(() => {
    if (!isActive) return;
    let stopped = false;
    // A conversation of another workspace means nothing here.
    const left = last.current.api === api ? last.current.viewing : null;
    last.current = { api, viewing: openedId };
    const beat = (previous: string | null) => {
      if (signedOut.current) return;
      api.beat(openedId, previous).then(
        (state) => {
          if (stopped) return;
          // Almost every beat answers the same, and the old value draws nothing again.
          setViewers((shown) => (isSame(shown, state.viewers) ? shown : state.viewers));
        },
        () => undefined,
      );
    };
    beat(left);
    const timer = setInterval(() => beat(null), PRESENCE_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, isActive, openedId]);

  // An app in the background has no conversation open. The online mark expires by itself, as the web
  // app may keep the operator online.
  useEffect(() => {
    if (!isActive) return;
    return () => {
      const { viewing } = last.current;
      last.current = { api, viewing: null };
      if (viewing !== null && !signedOut.current) {
        void api.leave(viewing, false).catch(() => undefined);
      }
    };
  }, [api, isActive]);

  /** Before a sign-out, while the session still works. */
  const leave = useCallback(async () => {
    signedOut.current = true;
    await api.leave(last.current.viewing, true).catch(() => undefined);
    return () => {
      signedOut.current = false;
    };
  }, [api]);

  return { viewers, leave };
}
