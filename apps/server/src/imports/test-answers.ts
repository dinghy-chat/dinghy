import { expect, vi } from "vitest";
import type { ToolAnswer } from "../../test/import-tool.ts";
import { RetryLater } from "./source.ts";

export const ok = (json: unknown): ToolAnswer => ({ json });

export async function expectRetryAfter(seconds: number, read: () => Promise<unknown>) {
  const now = Date.parse("2026-03-01T10:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(now);
    const waiting = read();
    await expect(waiting).rejects.toBeInstanceOf(RetryLater);
    await expect(waiting).rejects.toMatchObject({ at: new Date(now + seconds * 1000) });
  } finally {
    vi.useRealTimers();
  }
}
