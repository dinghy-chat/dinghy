/**
 * Keeps each key's answer for `ttlMs`, and callers at the same time share one load. A failed load
 * is not kept. Past `max` keys, the oldest goes first. `clear` drops every key, and a load running
 * meanwhile answers its own callers only.
 */
export function createCache<T>(ttlMs: number, max: number) {
  const entries = new Map<string, { value: Promise<T>; until: number }>();
  // A monotonic clock, so a clock set back never keeps an entry longer.
  const get = (key: string, load: () => Promise<T>, now = performance.now()): Promise<T> => {
    const found = entries.get(key);
    if (found !== undefined && found.until > now) return found.value;
    entries.delete(key);
    if (entries.size >= max) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    const value = load();
    const entry = { value, until: now + ttlMs };
    entries.set(key, entry);
    value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    return value;
  };
  return Object.assign(get, { clear: () => entries.clear() });
}
