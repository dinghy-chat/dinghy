import { createHash, randomBytes } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { Attributes, UserId, VisitorEmail, VisitorName } from "./inputs.ts";

const BROWSER_TOKEN_PREFIX = "dbt_";
// A token in a browser should be short-lived, and the widget can ask for a new one.
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;
const CLOCK_TOLERANCE_SECONDS = 60;

const hostTokenPayload = z.object({
  sub: UserId,
  exp: z.number(),
  iat: z.number(),
  // A bad email or name is dropped, not refused, because it must not decide whether a user can chat.
  email: VisitorEmail.optional().catch(undefined),
  name: VisitorName.optional().catch(undefined),
  attributes: Attributes.optional(),
});

export interface HostIdentity {
  userId: string;
  email: string | undefined;
  name: string | undefined;
  attributes: Record<string, unknown> | undefined;
  expiresAt: Date;
  issuedAt: number;
}

/** Returns the identity in a host token, or null for any token that is not valid. */
export async function verifyHostToken(
  token: string,
  signingSecret: string,
  audience: string,
  now: Date = new Date(),
): Promise<HostIdentity | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(signingSecret), {
      // Pinned, so a token cannot choose `none` or another algorithm.
      algorithms: ["HS256"],
      audience,
      requiredClaims: ["sub", "exp", "iat"],
      currentDate: now,
    });
    const parsed = hostTokenPayload.safeParse(payload);
    if (!parsed.success) return null;
    // Together these limit a token's remaining life to 24 hours, plus the clock tolerance.
    const { exp, iat } = parsed.data;
    if (exp - iat > MAX_TOKEN_LIFETIME_SECONDS) return null;
    if (iat > now.getTime() / 1000 + CLOCK_TOLERANCE_SECONDS) return null;
    return {
      userId: parsed.data.sub,
      email: parsed.data.email,
      name: parsed.data.name,
      attributes: parsed.data.attributes,
      expiresAt: new Date(exp * 1000),
      issuedAt: iat,
    };
  } catch (error) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}

/** Signs a host token as a customer's own server does, for an hour. */
export function signHostToken(
  userId: string,
  claims: { name?: string; email?: string; attributes?: Record<string, string | boolean> },
  signingSecret: string,
  audience: string,
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(audience)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(signingSecret));
}

export function newBrowserToken(): string {
  return `${BROWSER_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function isBrowserToken(token: string): boolean {
  return token.startsWith(BROWSER_TOKEN_PREFIX);
}

/** How tokens, emails and addresses are stored or keyed, so the raw value is never kept. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Starts the `token_hash` of a person who only wrote by email. No browser token hashes to it. */
export const EMAIL_IDENTITY = "email:";

/** The `token_hash` of the person who writes to a workspace from this address, and has no browser. */
export const emailIdentity = (workspaceId: string, address: string): string =>
  EMAIL_IDENTITY + sha256Hex(`${workspaceId}|${address.toLowerCase()}`);

/**
 * An operator's or an API key's ID as a visitor gets it: enough of a hash to tell a conversation's
 * authors apart. A key's ID must not reach a visitor, and the header's team faces use the same
 * value, so a face and a reply from one person match.
 */
export const visitorAuthorId = (authorId: string) => sha256Hex(authorId).slice(0, 16);

/**
 * An email address as a hash, the same however it is typed. The login limit, the audit lines and
 * the stop links use it, so all three agree about who someone is.
 */
export const emailAddressHash = (email: string) => sha256Hex(email.trim().toLowerCase());

/** Audit entries use only the first 16 characters of the account hash. */
export const auditAccount = (email: string) => emailAddressHash(email).slice(0, 16);

/** The verification row that holds an email's native sign-in code. */
export const nativeEmailCodeIdentifier = (email: string) =>
  `native-email-code:${emailAddressHash(email)}`;

/** Returns the exact origin of a URL, or null if it is not a plain http or https origin. */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Each origin in its exact form, without repeats, or the first value that is not one. */
export function normalizeOrigins(values: string[]): { origins: string[] } | { bad: string } {
  const origins = new Set<string>();
  for (const value of values) {
    const normalized = normalizeOrigin(value);
    if (normalized === null) return { bad: value };
    origins.add(normalized);
  }
  return { origins: [...origins] };
}
