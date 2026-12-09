import { afterEach, expect, test, vi } from "vitest";
import { currentTheme, savedTheme, setTheme, subscribeTheme } from "./theme.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubPage() {
  const root = { dataset: {} as Record<string, string> };
  vi.stubGlobal("document", { documentElement: root });
  return root;
}

test("the device decides by default, and a fixed choice stays on this device", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  const root = stubPage();
  expect(savedTheme()).toBe("system");
  setTheme("dark");
  expect(savedTheme()).toBe("dark");
  expect(root.dataset.theme).toBe("dark");
  setTheme("system");
  expect(savedTheme()).toBe("system");
  expect(root.dataset.theme).toBeUndefined();
});

test("storage that throws lets the device decide and still changes the page", () => {
  const refuse = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  const root = stubPage();
  expect(savedTheme()).toBe("system");
  expect(() => setTheme("light")).not.toThrow();
  expect(root.dataset.theme).toBe("light");
});

test("a change tells every view that shows the theme", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  stubPage();
  const heard = vi.fn();
  const stop = subscribeTheme(heard);
  setTheme("light");
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
  setTheme("dark");
  expect(heard).toHaveBeenCalledTimes(1);
});

test("a full storage that refuses the write still shows the theme on the page", () => {
  stubPage();
  setTheme("light");
  expect(currentTheme()).toBe("light");
  vi.stubGlobal("localStorage", {
    getItem: () => "light",
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => undefined,
  });
  stubPage();
  setTheme("dark");
  expect(currentTheme()).toBe("dark");
});
