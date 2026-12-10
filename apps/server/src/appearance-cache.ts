import { createCache } from "./cache.ts";
import type { PublicAppearance } from "./widget-settings.ts";

/**
 * How long a process keeps a workspace's public appearance. Each page view of a new visitor asks
 * for it, and browsers keep it for the rest of 5 minutes anyway. A save of the settings, the logo or the hours
 * forgets it at once in the process that saved. A change of the team, such as a new picture or a
 * new latest replier, reaches it within this time.
 */
const APPEARANCE_CACHE_MS = 60_000;
/** Workspaces whose appearance a process keeps at once. */
const APPEARANCE_CACHE_MAX = 10_000;
/** Each answer with when it was read, so the browser's copy counts the time spent here. */
export const appearances = createCache<{ shown: PublicAppearance; readAt: number }>(
  APPEARANCE_CACHE_MS,
  APPEARANCE_CACHE_MAX,
);

/** Forgets every workspace's public appearance. Each save of what it shows calls it after its commit. */
export const forgetAppearances = () => appearances.clear();
