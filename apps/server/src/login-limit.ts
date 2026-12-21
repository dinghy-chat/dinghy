import type { Context } from "hono";
import type { Redis } from "iovalkey";
import type { Logger } from "pino";
import { failure } from "./errors.ts";
import { emailAddressHash, sha256Hex } from "./identity.ts";

interface AccountLimit {
  /** How long a count lasts, and so the longest wait after the last attempt. */
  windowSeconds: number;
  /** Counts an attempt and returns false if this account and address have used up their attempts. */
  attempt(email: string, ip: string): Promise<boolean>;
}

/**
 * Limits attempts across instances. The count is per account and address, so someone else's address
 * cannot use up an operator's own. A second count per address stops one machine from trying many
 * accounts. A third count per account, high and short, slows guesses from many addresses. It
 * counts before the attempt, so parallel requests cannot pass the limit. During a Valkey outage it
 * allows everything, because locking every operator out is worse.
 */
function createAccountLimit(
  valkey: Redis | null,
  logger: Logger,
  {
    prefix,
    maxPerAccountAddress,
    maxPerAddress,
    maxPerAccount,
    windowSeconds,
  }: {
    prefix: string;
    maxPerAccountAddress: number;
    maxPerAddress: number;
    maxPerAccount: number;
    windowSeconds: number;
  },
): AccountLimit {
  const keyFor = (email: string) => `dinghy:${prefix}:${emailAddressHash(email)}`;
  const addressKeyFor = (ip: string) => `dinghy:${prefix}-address:${sha256Hex(ip)}`;
  return {
    windowSeconds,
    async attempt(email, ip) {
      if (valkey === null) return true;
      try {
        const key = keyFor(email);
        const totalKey = `${key}:total`;
        const addressKey = addressKeyFor(ip);
        // One transaction, because a counter with no expiry would lock the account forever.
        const results = await valkey
          .multi()
          .hincrby(key, ip, 1)
          .expire(key, windowSeconds, "NX")
          .incr(addressKey)
          .expire(addressKey, windowSeconds, "NX")
          .exec();
        const count = results?.[0]?.[1];
        const fromAddress = results?.[2]?.[1];
        if (typeof count === "number" && count > maxPerAccountAddress) return false;
        // With no known address, everyone would share one count, so this check does not apply.
        if (ip !== "unknown" && typeof fromAddress === "number" && fromAddress > maxPerAddress) {
          return false;
        }
        // Only attempts that passed the checks above count here, so one address that keeps trying
        // cannot use up the account's total and lock its owner out.
        const totals = await valkey
          .multi()
          .incr(totalKey)
          .expire(totalKey, windowSeconds, "NX")
          .exec();
        const total = totals?.[0]?.[1];
        return !(typeof total === "number" && total > maxPerAccount);
      } catch (err) {
        logger.warn({ err }, "account limit unavailable");
        return true;
      }
    },
  };
}

// Each link request sends one email through the owner's mail server, so an account also has a
// total. An operator past it can still get a link from the server's admin, with chat sign-in-link.
export const createLinkLimit = (valkey: Redis | null, logger: Logger) =>
  createAccountLimit(valkey, logger, {
    prefix: "sign-in-link",
    maxPerAccountAddress: 5,
    maxPerAddress: 30,
    maxPerAccount: 20,
    windowSeconds: 60 * 60,
  });

/** Wrong second-step codes an account may send in the window. The last one ends its session. */
export const TWO_FACTOR_MAX_FAILURES = 5;
export const TWO_FACTOR_WINDOW_SECONDS = 15 * 60;

/** Wrong native email codes an address may send, even after asking for a new code. */
export const NATIVE_EMAIL_CODE_MAX_FAILURES = 5;
const NATIVE_EMAIL_CODE_WINDOW_SECONDS = 15 * 60;
/** Each lock within a day lasts twice as long as the one before it, up to this. */
const NATIVE_EMAIL_CODE_LOCK_MAX_SECONDS = 4 * 60 * 60;
const NATIVE_EMAIL_CODE_LOCKS_KEPT_SECONDS = 24 * 60 * 60;

export interface NativeEmailCodeLimit {
  /**
   * Counts a check before it runs, with the seconds until the count starts again. Null when the
   * counter cannot be enforced.
   */
  attempt(email: string): Promise<{ count: number; windowSeconds: number } | null>;
  /** A correct code clears earlier failures. */
  clear(email: string): Promise<void>;
}

/**
 * Counts native email-code checks by normalized email across instances and replacement codes.
 * This fails closed because the email code is the whole first factor for accounts without TOTP.
 * Tests and API-document builds have no Valkey and therefore count nothing.
 */
export function createNativeEmailCodeLimit(
  valkey: Redis | null,
  logger: Logger,
): NativeEmailCodeLimit {
  const keyFor = (email: string) => `dinghy:native-email-code:${emailAddressHash(email)}`;
  const locksKeyFor = (email: string) => `${keyFor(email)}:locks`;

  /** Starts the lock of the last allowed check, and returns how long it lasts. */
  async function lock(redis: Redis, email: string): Promise<number> {
    const results = await redis
      .multi()
      .incr(locksKeyFor(email))
      .expire(locksKeyFor(email), NATIVE_EMAIL_CODE_LOCKS_KEPT_SECONDS)
      .exec();
    const locks = Number(results?.[0]?.[1] ?? 1);
    const seconds = Math.min(
      NATIVE_EMAIL_CODE_WINDOW_SECONDS * 2 ** (locks - 1),
      NATIVE_EMAIL_CODE_LOCK_MAX_SECONDS,
    );
    await redis.expire(keyFor(email), seconds);
    return seconds;
  }

  return {
    async attempt(email) {
      if (valkey === null) return { count: 0, windowSeconds: NATIVE_EMAIL_CODE_WINDOW_SECONDS };
      const key = keyFor(email);
      try {
        const results = await valkey
          .multi()
          .incr(key)
          .expire(key, NATIVE_EMAIL_CODE_WINDOW_SECONDS, "NX")
          .ttl(key)
          .exec();
        const count = results?.[0]?.[1];
        if (typeof count === "number") {
          const windowSeconds =
            count === NATIVE_EMAIL_CODE_MAX_FAILURES
              ? await lock(valkey, email)
              : Number(results?.[2]?.[1]);
          return { count, windowSeconds };
        }
      } catch (err) {
        logger.warn({ err }, "native email-code limit unavailable");
      }
      return null;
    },
    async clear(email) {
      await valkey?.del(keyFor(email), locksKeyFor(email)).catch((err: unknown) => {
        logger.warn({ err }, "native email-code limit unavailable");
      });
    },
  };
}

/**
 * Counts second-step checks per account, across instances. Each check counts before it runs, so
 * parallel guesses cannot pass the limit, and one that passes clears the count, so only failures
 * stay. The count outlives the session it ends, so a new sign-in link brings no new guesses.
 * Unlike the link limit, it fails closed: during a Valkey outage `attempt` returns null, because a
 * check without the limit would allow unlimited guesses at a 6-digit code. Only tests and the build
 * of the API document run without Valkey, and then it counts nothing.
 */
export function createTwoFactorLimit(valkey: Redis | null, logger: Logger) {
  const keyFor = (operatorId: string) => `dinghy:two-factor:${operatorId}`;
  return {
    windowSeconds: TWO_FACTOR_WINDOW_SECONDS,
    /** Counts one check, and returns how many this account made in the window, or null. */
    async attempt(operatorId: string): Promise<number | null> {
      if (valkey === null) return 0;
      const key = keyFor(operatorId);
      try {
        const results = await valkey
          .multi()
          .incr(key)
          .expire(key, TWO_FACTOR_WINDOW_SECONDS, "NX")
          .exec();
        const count = results?.[0]?.[1];
        if (typeof count === "number") return count;
      } catch (err) {
        logger.warn({ err }, "two-step sign-in limit unavailable");
      }
      return null;
    },
    async clear(operatorId: string): Promise<void> {
      await valkey?.del(keyFor(operatorId)).catch((err: unknown) => {
        logger.warn({ err }, "two-step sign-in limit unavailable");
      });
    },
  };
}

/** The answer once attempts are used up. Retry-After is the whole window, the longest wait. */
export const tooManyAttempts = (c: Context, limit: { windowSeconds: number }) => {
  c.header("retry-after", String(limit.windowSeconds));
  return c.json(failure("too_many_attempts", "Too many attempts. Try again later."), 429);
};
