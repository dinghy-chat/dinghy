import { inflateRawSync } from "node:zlib";
import { SourceError } from "./source.ts";

const END_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_MIN_BYTES = 22;
const COMMENT_MAX_BYTES = 0xffff;
const ZIP64_MARK = 0xffffffff;
const STORED = 0;
const DEFLATED = 8;

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

const broken = () =>
  new SourceError("This ZIP file is damaged or uses a format Dinghy does not read.");
export const tooMuch = () =>
  new SourceError("These files hold more than Dinghy reads in one import. Send fewer.");

function inflate(packed: Uint8Array, maxBytes: number) {
  try {
    return new Uint8Array(inflateRawSync(packed, { maxOutputLength: Math.max(maxBytes, 1) }));
  } catch (error) {
    // Node throws ERR_BUFFER_TOO_LARGE past maxOutputLength.
    if ((error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE") throw tooMuch();
    throw broken();
  }
}

function endRecord(view: DataView) {
  const last = view.byteLength - END_MIN_BYTES;
  for (let at = last; at >= 0 && at >= last - COMMENT_MAX_BYTES; at -= 1) {
    if (view.getUint32(at, true) === END_SIGNATURE) {
      return {
        count: view.getUint16(at + 10, true),
        start: view.getUint32(at + 16, true),
      };
    }
  }
  throw broken();
}

/** Reads every file in a ZIP, inflating no more than `maxBytes` in all. No ZIP64 and no encryption. */
export function unzip(zip: Uint8Array, maxBytes: number): ZipEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries: ZipEntry[] = [];
  let budget = maxBytes;
  try {
    const end = endRecord(view);
    let at = end.start;
    for (let index = 0; index < end.count; index += 1) {
      if (view.getUint32(at, true) !== ENTRY_SIGNATURE) throw broken();
      const method = view.getUint16(at + 10, true);
      const packedSize = view.getUint32(at + 20, true);
      const nameLength = view.getUint16(at + 28, true);
      const skip = nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      const local = view.getUint32(at + 42, true);
      const name = Buffer.from(zip.subarray(at + 46, at + 46 + nameLength)).toString("utf8");
      at += 46 + skip;
      if (name.endsWith("/")) continue;
      if (packedSize === ZIP64_MARK || view.getUint32(local, true) !== LOCAL_SIGNATURE) {
        throw broken();
      }
      const dataStart =
        local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const packed = zip.subarray(dataStart, dataStart + packedSize);
      if (method !== STORED && method !== DEFLATED) throw broken();
      const bytes = method === STORED ? packed : inflate(packed, budget);
      if (bytes.byteLength > budget) throw tooMuch();
      budget -= bytes.byteLength;
      entries.push({ name, bytes });
    }
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw broken();
  }
  return entries;
}
