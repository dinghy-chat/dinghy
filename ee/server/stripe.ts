// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "@hono/zod-openapi";

/** How old a signed webhook may be, so a captured one cannot be replayed later. */
const TOLERANCE_SECONDS = 5 * 60;
const STRIPE_TIMEOUT_MS = 10_000;

export const STRIPE_ID = /^[A-Za-z0-9_]{1,255}$/;

export const webhookEvent = z.object({
  id: z.string().regex(STRIPE_ID),
  type: z.string(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export const checkoutObject = z.object({
  client_reference_id: z.uuid(),
  subscription: z.string().regex(STRIPE_ID),
});
export const subscriptionObject = z.object({
  id: z.string().regex(STRIPE_ID),
  metadata: z.object({ workspace_id: z.uuid() }),
});
// Set while the Dashboard or another tool stopped collecting. Stripe still calls such a subscription
// active, though nobody pays for it, so here it counts as unpaid.
const pause = z.object({ behavior: z.string() }).nullish();
const PAUSABLE = new Set(["active", "trialing"]);
const collected = <S extends string | undefined>(
  status: S,
  paused: z.infer<typeof pause>,
): S | "unpaid" =>
  paused != null && status !== undefined && PAUSABLE.has(status) ? "unpaid" : status;

export const stripeList = z.object({
  data: z.array(
    z
      .object({
        id: z.string(),
        status: z.string().optional(),
        pause_collection: pause,
        trial_end: z.number().nullish(),
        url: z.string().nullish(),
        metadata: z.record(z.string(), z.string()).nullish(),
      })
      .transform((one) => ({ ...one, status: collected(one.status, one.pause_collection) })),
  ),
});

export const stripeSubscription = z
  .object({
    id: z.string(),
    customer: z.string(),
    status: z.string(),
    ended_at: z.number().nullish(),
    pause_collection: pause,
    schedule: z.string().nullish(),
    // An unfamiliar survey answer must never prevent billing reconciliation.
    cancellation_details: z
      .object({
        feedback: z
          .enum([
            "customer_service",
            "low_quality",
            "missing_features",
            "other",
            "switched_service",
            "too_complex",
            "too_expensive",
            "unused",
          ])
          .nullable(),
      })
      .nullish()
      .catch(null),
    // Newer API versions keep the period on each item.
    current_period_end: z.number().optional(),
    cancel_at_period_end: z.boolean().optional(),
    // With flexible billing, which Managed Payments uses, the portal cancels by setting this date.
    cancel_at: z.number().nullish(),
    // Stays set after the trial.
    trial_end: z.number().nullish(),
    items: z
      .object({
        data: z.array(
          z.object({
            current_period_end: z.number().optional(),
            price: z.object({ id: z.string() }),
          }),
        ),
      })
      .optional(),
    metadata: z.record(z.string(), z.string()).optional(),
  })
  .transform((one) => ({ ...one, status: collected(one.status, one.pause_collection) }));
export type StripeSubscription = z.infer<typeof stripeSubscription>;

export const stripePrice = z.object({
  unit_amount: z.number().int().nullable(),
  currency: z.string(),
  recurring: z.object({ interval: z.string(), interval_count: z.number().int() }).nullable(),
});
type StripePrice = z.infer<typeof stripePrice>;

const stripeCard = z.object({
  card: z
    .object({
      brand: z.string(),
      last4: z.string(),
      exp_month: z.number().int(),
      exp_year: z.number().int(),
    })
    .nullish(),
});

/**
 * A subscription with its price and the cards that may pay it. Stripe charges the subscription's
 * own payment method first, then the customer's default for invoices.
 */
export const stripeSubscriptionDetails = z.object({
  items: z.object({ data: z.array(z.object({ price: stripePrice })) }),
  default_payment_method: stripeCard.nullish(),
  customer: z.object({
    invoice_settings: z.object({ default_payment_method: stripeCard.nullish() }).nullish(),
  }),
});

export const stripeInvoices = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      created: z.number(),
      total: z.number().int(),
      currency: z.string(),
      status: z.string().nullish(),
      hosted_invoice_url: z.string().nullish(),
    }),
  ),
});

/** A recurring price with one amount, or null for a metered or tiered one. */
export function flatPrice({ unit_amount: amount, currency, recurring }: StripePrice) {
  if (amount === null || recurring === null) return null;
  return {
    amount,
    currency,
    interval: recurring.interval,
    intervalCount: recurring.interval_count,
  };
}

/** Checks Stripe's signature over the exact bytes it sent. */
export function verifyStripeSignature(
  payload: string,
  header: string | undefined,
  secret: string,
): boolean {
  if (header === undefined) return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const parts = header.split(",").map((part) => part.split("="));
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest();
  return parts
    .filter(([key, value]) => key === "v1" && value !== undefined && /^[0-9a-f]{64}$/.test(value))
    .some(([, value]) => timingSafeEqual(Buffer.from(value ?? "", "hex"), expected));
}

/** Stripe answered with an error status. A timeout or a lost connection is a plain Error. */
export class StripeError extends Error {
  readonly status: number;
  readonly keyConflict: boolean;
  constructor(status: number, method: string, path: string, keyConflict: boolean) {
    super(`Stripe answered ${status} to ${method} ${path.split("?")[0]}`);
    this.status = status;
    this.keyConflict = keyConflict;
  }
}

/** Stripe's API, through fetch and form encoding. Errors name the status, never the key. */
export function stripeApi({ secretKey, apiBase }: { secretKey: string; apiBase: string }) {
  return async (
    method: "GET" | "POST" | "DELETE",
    path: string,
    params?: Record<string, string>,
    idempotencyKey?: string,
  ): Promise<unknown> => {
    const response = await fetch(new URL(path, apiBase), {
      method,
      signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${secretKey}`,
        ...(params === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
        ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
      },
      ...(params === undefined ? {} : { body: new URLSearchParams(params).toString() }),
    });
    if (!response.ok) {
      const keyConflict =
        response.status === 400 &&
        z
          .object({
            error: z.object({ type: z.literal("idempotency_error") }),
          })
          .safeParse(await response.json().catch(() => null)).success;
      throw new StripeError(response.status, method, path, keyConflict);
    }
    return response.json();
  };
}
