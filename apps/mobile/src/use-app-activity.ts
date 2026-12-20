import { useEffect, useState } from "react";
import { AppState } from "react-native";

const RECONNECT_INTERVAL_MS = 5_000;

export function useForeground() {
  const [isForeground, setForeground] = useState(
    () => AppState.currentState === null || AppState.currentState === "active",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return isForeground;
}

export function useReconnect(active: boolean, checkConnection: () => Promise<void>) {
  useEffect(() => {
    if (!active) return;
    void checkConnection();
    const timer = setInterval(() => void checkConnection(), RECONNECT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, checkConnection]);
}
