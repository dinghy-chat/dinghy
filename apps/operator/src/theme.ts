// Light or dark, per device. "system" follows the device's setting, which app.css reads by itself,
// so only a fixed choice puts data-theme on the page.

import { useSyncExternalStore } from "react";
import { readStored, store } from "./stored.ts";

export type Theme = "system" | "light" | "dark";

const KEY = "dinghy:theme";

/** Settings and the user menu both show the theme, so a change in one redraws the other. */
const listeners = new Set<() => void>();
/** The choice applied on this page, which a full storage that refuses the write cannot undo. */
let current: Theme | undefined;

/** Without a saved choice, or without storage, the device decides. */
export function savedTheme(): Theme {
  const saved = readStored(KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

export function applyTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme): void {
  applyTheme(theme);
  store(KEY, theme === "system" ? null : theme);
  current = theme;
  for (const listener of listeners) listener();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The theme on the page: the last choice, or the saved one. */
export function currentTheme(): Theme {
  current ??= savedTheme();
  return current;
}

/** The theme on the page, which redraws the component when it changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, currentTheme);
}
