import { useEffect } from "react";
import { setIconCount } from "./notifications";

/**
 * Keeps the app's icon at the count of conversations that wait. An alert sets the icon too, while
 * the app sleeps, so each fresh count is set again, also when it is the one the app had.
 */
export function useIconCount(hasInbox: boolean, waitingTotal: number, countsVersion: number) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is a fresh count.
  useEffect(() => {
    if (hasInbox) setIconCount(waitingTotal);
  }, [hasInbox, waitingTotal, countsVersion]);
}
