import { type Live, noLive } from "../src/live.ts";

export function captureWakes() {
  const wakes: string[] = [];
  const live: Live = {
    ...noLive,
    wake(_workspaceId, subscriber) {
      wakes.push(subscriber);
    },
  };
  return { live, wakes };
}
