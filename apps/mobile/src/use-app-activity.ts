import { createContext, useContext, useEffect, useState } from "react";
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

export function useReconnect(active: boolean, checkConnection: () => Promise<void>) {
  useEffect(() => {
    if (!active) return;
    void checkConnection();
    const timer = setInterval(() => void checkConnection(), RECONNECT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, checkConnection]);
}
