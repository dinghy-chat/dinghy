import { afterEach, expect, test, vi } from "vitest";
import type { Line } from "./thread-lines.ts";
import { copy } from "./toast.tsx";

// The thread imports the inbox router, which reads the browser's position on load.
vi.stubGlobal("history", { state: null });
vi.stubGlobal("addEventListener", () => {});
const { keepResponse } = await import("./thread-lines.ts");
vi.unstubAllGlobals();

type Reply = Pick<Line, "id" | "body" | "editedAt" | "deleted"> & { seq: bigint };
const sent: Reply = { id: "reply", seq: 5n, body: "First", deleted: false, editedAt: null };
const edited: Reply = { ...sent, body: "Second", editedAt: "2026-12-01T10:00:00.001Z" };
const latest: Reply = { ...edited, body: "Third", editedAt: "2026-12-01T10:00:00.002Z" };

test("a late suggestion send or edit cannot undo a later change from the feed", () => {
  expect(keepResponse([latest], sent)).toEqual([latest]);
  expect(keepResponse([latest], edited)).toEqual([latest]);
  const deleted = { ...sent, body: "", deleted: true };
  expect(keepResponse([deleted], edited)).toEqual([deleted]);
});

test("a fresh reply and a newer edit still appear before the feed catches up", () => {
  expect(keepResponse([{ ...sent, id: "next", seq: 6n }], sent)[0]).toEqual(sent);
  expect(keepResponse([sent], edited)).toEqual([edited]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("copy handles both an unavailable clipboard and a denied write", async () => {
  vi.stubGlobal("navigator", {});
  expect(await copy("text")).toBe(false);
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(await copy("text")).toBe(false);
  expect(await copy("next")).toBe(true);
  expect(writeText).toHaveBeenLastCalledWith("next");
});
