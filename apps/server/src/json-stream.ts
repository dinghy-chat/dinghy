// Reads one large JSON object piece by piece, because an export can be larger than the memory and
// longer than the longest text Node can hold.

/** Its message goes after the file's name. */
export class BadJsonError extends Error {}

const NOT_JSON = "is not valid JSON.";

/** One key's whole value, or, for a key read as an array, its next items. */
export type JsonPart = { key: string; value: unknown } | { key: string; items: unknown[] };

const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_ARRAY = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

const isSpace = (byte: number) => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

/** What may come next, outside a value. */
type Next =
  | "object"
  | "first key"
  | "key"
  | "colon"
  | "value"
  | "comma or end"
  | "first item"
  | "item"
  | "item comma or end"
  | "nothing";

/**
 * The object's keys in order. For a key in `arrays` it gives the items as they arrive, at least
 * once. The keys, non-streamed values and one item together must fit in `maxHeldBytes`.
 */
export async function* readJsonObject(
  chunks: AsyncIterable<Uint8Array>,
  arrays: ReadonlySet<string>,
  maxHeldBytes: number,
): AsyncGenerator<JsonPart> {
  const keys = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let next: Next = "object";
  let key = "";
  let heldBytes = 0;
  // The value being read: its earlier pieces, and where the reader is inside it.
  let pieces: Uint8Array[] = [];
  let pieceBytes = 0;
  let isInValue = false;
  let isScalar = false;
  let isInText = false;
  let isEscaped = false;
  let depth = 0;

  const hold = (piece: Uint8Array) => {
    pieces.push(piece);
    pieceBytes += piece.length;
    if (heldBytes + pieceBytes > maxHeldBytes)
      throw new BadJsonError("holds a value that is too large.");
  };
  /** Where the value ends in the chunk, or -1 when it goes on in the next one. */
  const valueEnd = (chunk: Uint8Array, from: number): number => {
    for (let index = from; index < chunk.length; index++) {
      const byte = chunk[index] as number;
      if (isScalar) {
        if (byte === COMMA || byte === CLOSE_ARRAY || byte === CLOSE_OBJECT || isSpace(byte)) {
          return index;
        }
      } else if (isInText) {
        if (isEscaped) isEscaped = false;
        else if (byte === BACKSLASH) isEscaped = true;
        else if (byte === QUOTE) {
          isInText = false;
          if (depth === 0) return index + 1;
        }
      } else if (byte === QUOTE) isInText = true;
      else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) depth += 1;
      else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
        depth -= 1;
        if (depth === 0) return index + 1;
      }
    }
    return -1;
  };
  const parsed = (): unknown => {
    const bytes = Buffer.concat(pieces, pieceBytes);
    pieces = [];
    pieceBytes = 0;
    try {
      return JSON.parse(decoder.decode(bytes));
    } catch {
      throw new BadJsonError(NOT_JSON);
    }
  };

  for await (const chunk of chunks) {
    let items: unknown[] = [];
    let index = 0;
    while (index < chunk.length) {
      if (isInValue) {
        const end = valueEnd(chunk, index);
        hold(chunk.subarray(index, end === -1 ? chunk.length : end));
        if (end === -1) break;
        index = end;
        isInValue = false;
        if (next === "item") {
          items.push(parsed());
          next = "item comma or end";
        } else if (next === "key") {
          heldBytes += pieceBytes;
          const name = parsed();
          if (typeof name !== "string") throw new BadJsonError(NOT_JSON);
          if (keys.has(name)) throw new BadJsonError(`has the key ${name.slice(0, 100)} twice.`);
          keys.add(name);
          key = name;
          next = "colon";
        } else {
          heldBytes += pieceBytes;
          yield { key, value: parsed() };
          next = "comma or end";
        }
        continue;
      }
      const byte = chunk[index] as number;
      if (isSpace(byte)) {
        index += 1;
        continue;
      }
      if (next === "first key" && byte === CLOSE_OBJECT) next = "nothing";
      else if (next === "comma or end" && byte === CLOSE_OBJECT) next = "nothing";
      else if (next === "comma or end" && byte === COMMA) next = "key";
      else if (next === "object" && byte === OPEN_OBJECT) next = "first key";
      else if (next === "colon" && byte === COLON) next = "value";
      else if (next === "value" && arrays.has(key) && byte === OPEN_ARRAY) next = "first item";
      else if (next === "item comma or end" && byte === COMMA) next = "item";
      else if ((next === "item comma or end" || next === "first item") && byte === CLOSE_ARRAY) {
        yield { key, items };
        items = [];
        next = "comma or end";
      } else if (next === "first key" || next === "key" || next === "first item") {
        next = next === "first item" ? "item" : "key";
        isInValue = true;
      } else if (next === "item" || next === "value") isInValue = true;
      else throw new BadJsonError(NOT_JSON);
      if (isInValue) {
        isInText = false;
        isEscaped = false;
        depth = 0;
        isScalar = byte !== QUOTE && byte !== OPEN_OBJECT && byte !== OPEN_ARRAY;
      } else index += 1;
    }
    if (items.length > 0) yield { key, items };
  }
  if (next !== "nothing") throw new BadJsonError(NOT_JSON);
}
