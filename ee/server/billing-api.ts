// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

import { createRoute, z } from "@hono/zod-openapi";
import { errorAnswer } from "../../apps/server/src/errors.ts";
import {
  OPEN_WHILE_CLOSED,
  OPEN_WHILE_UNPAID,
  workspaceParams,
} from "../../apps/server/src/member.ts";
import { PLAN_IDS } from "../plans.ts";
import { BILLING_STATES } from "./billing-states.ts";

export const checkoutRoute = createRoute({
  method: "post",
  ...OPEN_WHILE_UNPAID,
  path: "/v1/operator/workspaces/{workspaceId}/checkout",
  summary: "Start Stripe Checkout for a workspace that waits for payment",
  request: { params: workspaceParams, query: z.object({ plan: z.enum(PLAN_IDS).optional() }) },
  responses: {
    200: {
      description: "The Checkout page",
      content: { "application/json": { schema: z.object({ url: z.string() }) } },
    },
    400: errorAnswer("Unknown or unavailable plan"),
    403: errorAnswer("Not the owner"),
    409: errorAnswer("Already paid for, or a payment is in progress"),
    410: errorAnswer("The workspace was deleted"),
    429: errorAnswer("Too many attempts"),
    503: errorAnswer("Stripe failed a moment ago. Try again later."),
  },
});

export const portalRoute = createRoute({
  method: "post",
  ...OPEN_WHILE_CLOSED,
  path: "/v1/operator/workspaces/{workspaceId}/billing-portal",
  summary: "Open Stripe's billing portal for a workspace",
  request: { params: workspaceParams, query: z.object({ change: z.literal("plan").optional() }) },
  responses: {
    200: {
      description: "The portal page",
      content: { "application/json": { schema: z.object({ url: z.string() }) } },
    },
    403: errorAnswer("Not the owner"),
    409: errorAnswer("The workspace has no billing account yet"),
    429: errorAnswer("Too many attempts"),
  },
});

export const billingStateRoute = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/billing",
  summary: "Get a workspace's billing state",
  request: { params: workspaceParams },
  responses: {
    200: {
      description: "The state, and the date that goes with it",
      content: {
        "application/json": {
          schema: z
            .object({
              state: z.enum(BILLING_STATES),
              plan: z.enum(PLAN_IDS).optional(),
              // Renews, ends, becomes read-only or is deleted on this date, by state.
              date: z.string().nullable(),
              // How the owner pays again: a new Checkout, or Stripe's portal for a live subscription.
              payWith: z.enum(["checkout", "portal"]),
            })
            .openapi("BillingState"),
        },
      },
    },
    403: errorAnswer("Not the owner"),
  },
});

const money = z.object({ amount: z.number().int(), currency: z.string() });

const billingDetails = z
  .object({
    // What the subscription costs, or the plan's price before one, in the currency's smallest
    // unit, per `intervalCount` intervals. Null if Stripe gives no flat amount.
    price: money.extend({ interval: z.string(), intervalCount: z.number().int() }).nullable(),
    // Whether Stripe has anything to charge: a card, or a method that shows none, such as Link.
    hasPaymentMethod: z.boolean(),
    // The card that pays the subscription, or null before the first payment or without a card.
    card: z
      .object({
        brand: z.string(),
        last4: z.string(),
        expMonth: z.number().int(),
        expYear: z.number().int(),
      })
      .nullable(),
    invoices: z.array(
      money.extend({
        id: z.string(),
        date: z.string(),
        status: z.enum(["open", "paid", "void", "uncollectible"]),
        url: z.string().nullable(),
      }),
    ),
  })
  .openapi("BillingDetails");

export const billingDetailsRoute = createRoute({
  method: "get",
  path: "/v1/operator/workspaces/{workspaceId}/billing/details",
  summary: "Get a workspace's price, card and invoices from Stripe",
  request: { params: workspaceParams },
  responses: {
    200: {
      description: "The price, the card and the newest invoices",
      content: { "application/json": { schema: billingDetails } },
    },
    403: errorAnswer("Not the owner"),
    429: errorAnswer("Too many attempts"),
  },
});

export const SHOWN_INVOICE = billingDetails.shape.invoices.element.shape.status;
