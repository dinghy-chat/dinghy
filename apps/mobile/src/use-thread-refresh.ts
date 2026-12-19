import { useEffect, useRef } from "react";

const THREAD_REFRESH_MS = 15_000;

/**
 * Keeps an open conversation up to date while the app is online and in the foreground.
 * Opening a conversation starts its own load; returning to an already-open one after the app was
 * backgrounded or offline refreshes immediately instead of waiting for the next interval tick.
 */
export function useThreadRefresh(
  openedId: string | null,
  active: boolean,
  loadThread: (conversationId: string, showLoading: boolean) => Promise<void>,
) {
  const previous = useRef<{ openedId: string | null; active: boolean }>({ openedId, active });
  useEffect(() => {
    const returning = active && !previous.current.active && previous.current.openedId === openedId;
    previous.current = { openedId, active };
    if (!openedId || !active) return;
    if (returning) void loadThread(openedId, false);
    const timer = setInterval(() => void loadThread(openedId, false), THREAD_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, loadThread, openedId]);
}
