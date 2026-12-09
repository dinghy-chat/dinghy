// Light or dark, per device. "system" follows the device's setting, which app.css reads by itself,
// so only a fixed choice puts data-theme on the page.

import { useSyncExternalStore } from "react";
import { readStored, store } from "./stored.ts";

export type Theme = "system" | "light" | "dark";

const KEY = "dinghy:theme";

/** The order the user menu's theme row steps through with the keys. */
const THEMES: readonly Theme[] = ["system", "light", "dark"];

/** Settings and the user menu both show the theme, so a change in one redraws the other. */
const listeners = new Set<() => void>();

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
  for (const listener of listeners) listener();
}

/** The theme after `theme`, back to the first after the last. */
export function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? "system";
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The saved theme, which redraws the component when it changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, savedTheme);
}
