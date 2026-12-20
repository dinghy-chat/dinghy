import PostHog from "posthog-react-native";
import { useEffect, useEffectEvent, useRef } from "react";
import { Platform } from "react-native";
import { type MobileProject, mobileOptions } from "../../../ee/operator/mobile-analytics.ts";
import type { TabPage } from "./common";

// The native recorder is shared. Finish stopping the old recording before starting another.
let stopping = Promise.resolve();

export function useScreenAnalytics(
  project: MobileProject | null,
  isForeground: boolean,
  isOffline: boolean,
  tabScreen: TabPage | "contact",
  threadKey: string | undefined,
) {
  const recorder = useRef<Promise<PostHog | null> | null>(null);
  useEffect(() => {
    if (!project) return;
    let active = true;
    const client = stopping
      .then(() => (active ? new PostHog(project.key, mobileOptions(project, Platform.OS)) : null))
      .catch(() => null);
    recorder.current = client;
    return () => {
      active = false;
      recorder.current = null;
      stopping = client
        .then(async (sdk) => {
          if (!sdk) return;
          await Promise.allSettled([sdk.stopSessionRecording(), sdk.optOut()]);
          await sdk.shutdown();
        })
        .catch(() => undefined);
    };
  }, [project]);

  // A reconnect alone is not a new view. An alert replacing a chat is, but its key stays local.
  const capture = useEffectEvent((name: TabPage | "contact" | "conversation") => {
    if (isOffline) return;
    const client = recorder.current;
    void client
      ?.then((sdk) => {
        if (client === recorder.current) return sdk?.screen(name);
      })
      .catch(() => undefined);
  });
  useEffect(() => {
    if (!project || !isForeground) return;
    capture(threadKey ? "conversation" : tabScreen);
  }, [project, isForeground, threadKey, tabScreen]);
}
