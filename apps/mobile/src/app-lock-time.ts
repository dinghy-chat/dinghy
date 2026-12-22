/** A photo picker or a look at another app ends sooner, and does not lock. */
const LOCK_AFTER_MS = 60_000;

/** Whether the app locks after a time in the background. */
export const locksAfter = (awaySince: number | null, now: number) =>
  awaySince !== null && now - awaySince >= LOCK_AFTER_MS;
