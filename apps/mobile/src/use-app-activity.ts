import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

const RECONNECT_INTERVAL_MS = 5_000;

/** Whether the app lock covers the app. */
export const AppLockedContext = createContext(false);

/** Whether the operator can see the app. Under the lock they cannot, as in the background. */
export function useForeground() {
  const isLocked = useContext(AppLockedContext);
  const [isForeground, setForeground] = useState(
    () => AppState.currentState === null || AppState.currentState === "active",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return isForeground && !isLocked;
}

/**
 * Checks the connection while the app is offline. The interval also holds between two times
 * offline, so a send that always fails on a connection that works does not repeat without a pause.
 */
export function useReconnect(active: boolean, checkConnection: () => Promise<void>) {
  const nextCheckAt = useRef(0);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      nextCheckAt.current = Date.now() + RECONNECT_INTERVAL_MS;
      timer = setTimeout(check, RECONNECT_INTERVAL_MS);
      void checkConnection();
    };
    timer = setTimeout(check, Math.max(0, nextCheckAt.current - Date.now()));
    return () => clearTimeout(timer);
  }, [active, checkConnection]);
}
