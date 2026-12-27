import { setTimeout as delay } from "node:timers/promises";

const DELIVERY_TIMEOUT_MS = 8000;
const POLL_INTERVAL_MS = 15;

export async function until(check: () => boolean | Promise<boolean>, what: string) {
  const deadline = Date.now() + DELIVERY_TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(POLL_INTERVAL_MS);
  }
}
