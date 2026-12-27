import { Readable } from "node:stream";
import { expect, test } from "vitest";
import { tarEntries, tarHeader } from "./archive.ts";

const EIGHT_GIB = 8 * 1024 ** 3;

test("the largest USTAR size round-trips with its terminator", async () => {
  const size = EIGHT_GIB - 1;
  const header = tarHeader("dump", size);
  expect(header[135]).toBe(0);
  const entries = tarEntries(Readable.from([header]));
  try {
    expect((await entries.next()).value).toMatchObject({ name: "dump", size });
  } finally {
    await entries.return(undefined);
  }
});

test.each([EIGHT_GIB, 64 * 1024 ** 3, -1, 0.5, Number.NaN])(
  "rejects %s bytes before streaming the file",
  (size) => {
    expect(() => tarHeader("dump", size)).toThrow(/size/);
  },
);
