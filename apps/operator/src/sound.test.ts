import { afterEach, expect, test, vi } from "vitest";
import { setSoundOn, soundOn } from "./sound.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the sound is on by default, and the choice stays on this device", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  expect(soundOn()).toBe(true);
  setSoundOn(false);
  expect(soundOn()).toBe(false);
  setSoundOn(true);
  expect(soundOn()).toBe(true);
});

test("blocked storage keeps the sound choice in this tab", () => {
  const refuse = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  expect(soundOn()).toBe(true);
  expect(() => setSoundOn(false)).not.toThrow();
  expect(soundOn()).toBe(false);
  setSoundOn(true);
  expect(soundOn()).toBe(true);
});

test("failed writes and removals override readable storage until the next successful write", () => {
  let saved: string | null = null;
  const refuse = () => {
    throw new Error("quota");
  };
  const storage = { getItem: () => saved, setItem: refuse, removeItem: refuse };
  vi.stubGlobal("localStorage", storage);
  setSoundOn(false);
  expect(soundOn()).toBe(false);
  saved = "off";
  setSoundOn(true);
  expect(soundOn()).toBe(true);
  vi.stubGlobal("localStorage", {
    ...storage,
    removeItem: () => {
      saved = null;
    },
  });
  setSoundOn(true);
  expect(saved).toBeNull();
  saved = "off";
  expect(soundOn()).toBe(false);
});
