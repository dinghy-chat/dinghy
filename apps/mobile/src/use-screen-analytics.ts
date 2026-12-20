import { fetch } from "expo/fetch";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { mobileAnalytics } from "../../../ee/operator/mobile-analytics.ts";
import type { TabPage } from "./common";

export function useScreenAnalytics(
  origin: string,
  operatorId: string | undefined,
  active: boolean,
  tabScreen: TabPage | "contact",
  threadKey: string | undefined,
) {
  const analytics = useRef<ReturnType<typeof mobileAnalytics> | null>(null);
  // Wait for the server to confirm the saved session before identifying the operator.
  useEffect(() => {
    if (!operatorId) return;
    const tracker = mobileAnalytics(origin, operatorId, Platform.OS, fetch);
    analytics.current = tracker;
    return () => {
      tracker.stop();
      analytics.current = null;
    };
  }, [origin, operatorId]);
  // An alert can replace one chat with another. The route key stays on the phone.
  useEffect(() => {
    if (!operatorId || !active) return;
    void analytics.current?.screen(threadKey ? "conversation" : tabScreen);
  }, [operatorId, active, threadKey, tabScreen]);
}
