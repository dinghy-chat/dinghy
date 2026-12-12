import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { DinghyApi } from "./api";

const LIVE_COUNT_INTERVAL_MS = 30_000;

export function useLiveCount(api: DinghyApi, showLiveBadge: boolean) {
  const [liveCount, setLiveCount] = useState<number | null>(null);
  useEffect(() => {
    if (!showLiveBadge) return;
    let active = true;
    let pending = false;
    const read = async () => {
      if (AppState.currentState !== "active" || pending) return;
      pending = true;
      try {
        const { count } = await api.liveVisitorCount();
        if (active) setLiveCount(count);
      } catch {
        if (active) setLiveCount(null);
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = setInterval(read, LIVE_COUNT_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => {
      active = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [api, showLiveBadge]);
  return { liveCount, setLiveCount };
}
