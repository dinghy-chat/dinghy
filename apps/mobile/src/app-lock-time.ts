/** A photo picker or a look at another app ends sooner, and does not lock. */
const LOCK_AFTER_MS = 60_000;

export const locksAfter = (awaySince: number | null, now: number) =>
  awaySince !== null && now - awaySince >= LOCK_AFTER_MS;
