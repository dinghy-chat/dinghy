// Per-browser choices in localStorage. Storage throws in some private windows and with blocked site
// data. Then the choice lives in memory, so it lasts until the page reloads.

const memory = new Map<string, string | null>();

export function readStored(key: string): string | null {
  const override = memory.get(key);
  if (override !== undefined) return override;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves a value, or with null removes it. */
export function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
}
