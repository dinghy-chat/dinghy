import { fetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { type MobileProject, mobileProject } from "../../../ee/operator/mobile-analytics.ts";

const TIMEOUT_MS = 5_000;
const choiceKey = (id: string) => `dinghy.replay.v1.${id}`;

type Choice = "ask" | "allow" | "decline";
type Preference = { origin: string; project: MobileProject; choice: Choice };

/** Ask once per operator on this device. A missing setting or a failed read never opts anyone in. */
export function useReplayChoice(
  origin: string,
  operatorId: string | undefined,
  isForeground: boolean,
) {
  const [preference, setPreference] = useState<Preference | null>(null);
  const current = preference?.origin === origin && preference.project.operatorId === operatorId;
  useEffect(() => {
    if (current) return;
    setPreference(null);
    if (__DEV__ || !operatorId || !isForeground) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    async function load(id: string) {
      const project = await mobileProject(origin, id, fetch, controller.signal);
      if (!project || controller.signal.aborted) return;
      const saved = await SecureStore.getItemAsync(choiceKey(id));
      if (!controller.signal.aborted) {
        setPreference({
          origin,
          project,
          choice: saved === "allow" || saved === "decline" ? saved : "ask",
        });
      }
    }
    void load(operatorId)
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [operatorId, origin, isForeground, current]);

  if (!current) return null;
  const { project, choice } = preference;
  return {
    project: choice === "allow" ? project : null,
    choice,
    choose(next: Choice) {
      setPreference({ origin, project, choice: next });
      if (next === "ask") return;
      void SecureStore.setItemAsync(choiceKey(project.operatorId), next, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }).catch(() => {
        // If a write fails, remove any earlier grant so the next launch asks again.
        return SecureStore.deleteItemAsync(choiceKey(project.operatorId)).catch(() => undefined);
      });
    },
  };
}
