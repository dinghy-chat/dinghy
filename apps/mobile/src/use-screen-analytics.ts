import { fetch } from "expo/fetch";
import { useEffect, useEffectEvent, useRef } from "react";
import { Platform } from "react-native";
import { mobileAnalytics } from "../../../ee/operator/mobile-analytics.ts";
import type { TabPage } from "./common";

export function useScreenAnalytics(
  origin: string,
  operatorId: string | undefined,
  isForeground: boolean,
  isOffline: boolean,
  tabScreen: TabPage | "contact",
  threadKey: string | undefined,
) {
  const analytics = useRef<ReturnType<typeof mobileAnalytics> | null>(null);
  // Wait for the server to confirm the saved session before identifying the operator.
  useEffect(() => {
    if (__DEV__ || !operatorId) return;
    const tracker = mobileAnalytics(origin, operatorId, Platform.OS, fetch);
    analytics.current = tracker;
    return () => {
      tracker.stop();
      analytics.current = null;
    };
  }, [origin, operatorId]);
  // Check connectivity at the time of the view. A reconnect alone is not a new view.
  const capture = useEffectEvent((name: TabPage | "contact" | "conversation") => {
    if (!isOffline) void analytics.current?.screen(name);
  });
  // An alert can replace one chat with another. The route key stays on the phone.
  useEffect(() => {
    if (!operatorId || !isForeground) return;
    capture(threadKey ? "conversation" : tabScreen);
  }, [operatorId, isForeground, threadKey, tabScreen]);
}
