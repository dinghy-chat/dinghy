import { createHash } from "node:crypto";

/**
 * A file's hash for its versioned URL. The widget's build names the chat with it in the loader,
 * and the server checks the same hash before it lets a browser keep the file.
 */
export const contentHash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("base64url").slice(0, 22);
