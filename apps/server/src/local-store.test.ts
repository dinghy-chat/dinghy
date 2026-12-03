import { access, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { localStore } from "./storage.ts";

test("a local delete also removes the bytes of a put that stopped before its rename", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dinghy-store-"));
  const store = localStore(directory);
  await store.put("w/kept", new Uint8Array([1]), "image/png");
  await writeFile(join(directory, "w/left.tmp"), new Uint8Array([2]));
  await store.delete("w/left");
  await expect(access(join(directory, "w/left.tmp"))).rejects.toThrow();
  const kept = await store.get("w/kept");
  expect(kept).not.toBeNull();
  await kept?.cancel();
});
