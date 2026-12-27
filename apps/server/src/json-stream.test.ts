import { describe, expect, test } from "vitest";
import { BadJsonError, readJsonObject } from "./json-stream.ts";

const ARRAYS = new Set(["rows", "more", "empty"]);
const LIMIT = 1000;

async function* cut(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let start = 0; start < bytes.length; start += size)
    yield bytes.subarray(start, start + size);
}

/** The object put together again from its parts, with the stream cut every `size` bytes. */
async function read(
  text: string,
  size = Buffer.byteLength(text),
): Promise<Record<string, unknown>> {
  const object: Record<string, unknown> = {};
  for await (const part of readJsonObject(cut(Buffer.from(text), size), ARRAYS, LIMIT)) {
    if ("value" in part) object[part.key] = part.value;
    else object[part.key] = [...((object[part.key] as unknown[]) ?? []), ...part.items];
  }
  return object;
}

const WHOLE = {
  version: 1,
  'a "quoted" \\ key': null,
  rows: [
    { id: 1, body: 'He said "}],[{" and left \\', deep: [[{ a: [] }], {}] },
    "text",
    -1.5e3,
    true,
    null,
    [],
  ],
  empty: [],
  settings: { rows: [1, 2], text: "é, 日本, 👋, \u2028" },
  more: [{ emoji: "👋" }],
  last: "end",
};

describe("one JSON object read in pieces", () => {
  test("gives what JSON.parse gives, wherever the pieces are cut", async () => {
    const texts = [JSON.stringify(WHOLE), JSON.stringify(WHOLE, null, 2)];
    for (const text of texts) {
      for (let size = 1; size <= 40; size++) expect(await read(text, size)).toEqual(WHOLE);
      expect(await read(text)).toEqual(WHOLE);
    }
    expect(await read(" {} \n")).toEqual({});
  });

  test("gives a complete row before reading the rest of the array", async () => {
    let readRest = false;
    async function* chunks() {
      yield Buffer.from('{"rows":[1,');
      readRest = true;
      yield Buffer.from("2]}");
    }
    const parts = readJsonObject(chunks(), ARRAYS, LIMIT);
    expect((await parts.next()).value).toEqual({ key: "rows", items: [1] });
    expect(readRest).toBe(false);
    expect((await parts.next()).value).toEqual({ key: "rows", items: [2] });
    expect((await parts.next()).done).toBe(true);
  });

  test("refuses malformed UTF-8 inside a string", async () => {
    const bytes = Buffer.from('{"rows":["é"]}', "latin1");
    await expect(readJsonObject(cut(bytes, 1), ARRAYS, LIMIT).next()).rejects.toBeInstanceOf(
      BadJsonError,
    );
  });

  test("counts retained keys towards the byte limit", async () => {
    const key = "x".repeat(LIMIT / 2);
    await expect(read(JSON.stringify({ [key]: 1, [`${key}y`]: 2 }), 64)).rejects.toThrow(
      "too large",
    );
  });

  test("holds one row at a time, not the array", async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({ index }));
    expect(await read(JSON.stringify({ rows }), 64)).toEqual({ rows });
    await expect(read(JSON.stringify({ settings: rows }), 64)).rejects.toThrow("too large");
    await expect(read(JSON.stringify({ rows: ["x".repeat(LIMIT)] }), 64)).rejects.toThrow(
      "too large",
    );
    // The values it gives whole count together.
    const half = "x".repeat(LIMIT / 2);
    await expect(read(JSON.stringify({ a: half, b: half }), 64)).rejects.toThrow("too large");
  });

  test("gives a value in place of an expected array as it is, for the schema to refuse", async () => {
    expect(await read('{"rows":null,"more":{"a":1}}')).toEqual({ rows: null, more: { a: 1 } });
  });

  test("refuses the same key twice", async () => {
    await expect(read('{"rows":[1],"rows":[2]}')).rejects.toThrow("twice");
  });

  test("refuses what JSON.parse refuses", async () => {
    const bad = [
      "",
      "{nope",
      "{",
      '{"a"',
      '{"a":',
      '{"a":1',
      '{"a":1,}',
      '{"a" 1}',
      '{"a":1 "b":2}',
      "{1:2}",
      '{"a":1}}',
      '{"a":1}x',
      '{"a":[1}',
      '{"a":{]}',
      '{"a":tru}',
      '{"rows":[1',
      '{"rows":[1,]}',
      '{"rows":[,1]}',
      '{"rows":[1 2]}',
      '{"rows":[1}',
      '{"rows":["a]}',
      '{"rows":[{"a":1]]}',
      '{"rows":[1],}',
    ];
    // Valid JSON, but no object.
    for (const text of ["[]", "1"]) await expect(read(text)).rejects.toThrow("valid JSON");
    for (const text of bad) {
      expect(() => JSON.parse(text)).toThrow();
      for (const size of [1, 3, 100]) {
        await expect(read(text, size), `${text} in ${size}`).rejects.toBeInstanceOf(BadJsonError);
      }
    }
  });
});
