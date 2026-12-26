import { access, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { localStore, smallKey } from "./storage.ts";

test("a local delete also removes the bytes of puts that stopped before their rename", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dinghy-store-"));
  const store = localStore(directory);
  await store.put("w/kept", new Uint8Array([1]), "image/png");
  const left = ["w/left.tmp", `${smallKey("w/left")}.tmp`].map((name) => join(directory, name));
  for (const path of left) await writeFile(path, new Uint8Array([2]));
  await store.delete("w/left");
  for (const path of left) await expect(access(path)).rejects.toThrow();
  const kept = await store.get("w/kept");
  expect(kept).not.toBeNull();
  await kept?.cancel();
});
