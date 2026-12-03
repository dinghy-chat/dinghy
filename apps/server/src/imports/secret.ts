import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const keyOf = (authSecret: string) =>
  Buffer.from(hkdfSync("sha256", authSecret, "", "dinghy import credential", 32));

/**
 * AES-256-GCM, as two-step sign-in seals its secret, with the job's ID as associated data, so a
 * credential copied into another job does not open.
 */
export function sealCredential(authSecret: string, jobId: string, credential: unknown): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyOf(authSecret), nonce).setAAD(Buffer.from(jobId));
  const plain = Buffer.from(JSON.stringify(credential));
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** The credential, or null when it does not open: AUTH_SECRET changed since it was sealed. */
export function openCredential(authSecret: string, jobId: string, sealed: Uint8Array): unknown {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    keyOf(authSecret),
    sealed.subarray(0, NONCE_BYTES),
  )
    .setAAD(Buffer.from(jobId))
    .setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    const plain = Buffer.concat([
      decipher.update(sealed.subarray(NONCE_BYTES, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8")) as unknown;
  } catch {
    return null;
  }
}
