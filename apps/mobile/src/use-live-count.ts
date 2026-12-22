import { useEffect, useState } from "react";
import type { DinghyApi } from "./api";
import { useForeground } from "./use-app-activity";

const LIVE_COUNT_INTERVAL_MS = 30_000;

export function useLiveCount(api: DinghyApi, showLiveBadge: boolean) {
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const isActive = useForeground() && showLiveBadge;
  useEffect(() => {
    if (!isActive) return;
    let active = true;
    let pending = false;
    const read = async () => {
      if (pending) return;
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
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, isActive]);
  return { liveCount, setLiveCount };
}
