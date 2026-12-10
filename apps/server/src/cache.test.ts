import { describe, expect, test } from "vitest";
import { createCache } from "./cache.ts";

describe("createCache", () => {
  const MINUTE = 60_000;

  test("callers at the same time share one load, and the answer lasts its time", async () => {
    const cached = createCache<number>(MINUTE, 10);
    let loads = 0;
    const load = async () => ++loads;
    const answers = await Promise.all([cached("a", load, 0), cached("a", load, 0)]);
    expect(answers).toEqual([1, 1]);
    expect(await cached("a", load, MINUTE - 1)).toBe(1);
    expect(await cached("a", load, MINUTE)).toBe(2);
    expect(loads).toBe(2);
  });

  test("a failed load is not kept", async () => {
    const cached = createCache<number>(MINUTE, 10);
    await expect(cached("a", () => Promise.reject(new Error("down")), 0)).rejects.toThrow("down");
    expect(await cached("a", async () => 7, 1)).toBe(7);
  });

  test("past its size, the oldest key goes first", async () => {
    const cached = createCache<string>(MINUTE, 2);
    for (const key of ["a", "b", "c"]) await cached(key, async () => `${key}1`, 0);
    expect(await cached("b", async () => "b2", 1)).toBe("b1");
    expect(await cached("a", async () => "a2", 1)).toBe("a2");
  });

  test("clear drops every key, and a load running meanwhile answers its own callers only", async () => {
    const cached = createCache<string>(MINUTE, 10);
    await cached("a", async () => "a1", 0);
    let finish = (_value: string) => {};
    const running = cached("b", () => new Promise<string>((resolve) => (finish = resolve)), 0);
    cached.clear();
    finish("b1");
    expect(await running).toBe("b1");
    expect(await cached("a", async () => "a2", 1)).toBe("a2");
    expect(await cached("b", async () => "b2", 1)).toBe("b2");
  });
});
