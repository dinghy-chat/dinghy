// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// A link tells us which page sent someone. Only the owner can tell us where they heard about us.
export const SOURCES = [
  "search",
  "ai",
  "x",
  "reddit",
  "telegram",
  "friend",
  "blog",
  "ad",
  "other",
] as const;
export type Source = (typeof SOURCES)[number];
export type Discovery = { source: Source; detail?: string | undefined };

export const SOURCE_NAMES: Record<Source, string> = {
  search: "Search",
  ai: "AI assistant",
  x: "X / Twitter",
  reddit: "Reddit",
  telegram: "Telegram",
  friend: "Friend or colleague",
  blog: "Blog or podcast",
  ad: "Ad",
  other: "Other",
};

export const FOLLOW_UPS: Partial<Record<Source, readonly string[]>> = {
  ai: ["ChatGPT", "Claude", "Perplexity", "Gemini", "Copilot", "Grok", "Elsewhere"],
  reddit: ["r/SaaS", "r/startups", "r/Entrepreneur", "r/SideProject", "r/selfhosted", "Elsewhere"],
  ad: ["Instagram", "Facebook", "ChatGPT", "Elsewhere"],
};
export const NOTE_LIMIT = 200;
