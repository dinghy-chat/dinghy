// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// A leaf module, so the server and the browser's types both read it.
import { z } from "@hono/zod-openapi";
import type { cloudDay } from "../../apps/server/src/db/schema.ts";
import { SOURCES } from "../discovery.ts";
import { PLAN_IDS } from "../plans.ts";
import type { BillingStateName } from "./billing-states.ts";

const timestamp = z.coerce.date().nullable();
export const CustomerRow = z.object({
  paidAt: timestamp,
  readOnlyAt: timestamp,
  paymentFailedAt: timestamp,
  currentPeriodEnd: timestamp,
  cancelAtPeriodEnd: z.boolean(),
  status: z.string().nullable(),
  name: z.string(),
  created: z.coerce.date(),
  active: z.boolean(),
  suspended: z.boolean(),
  plan: z.enum(PLAN_IDS).nullable(),
  stripe: z.string().nullable(),
  founder: z.string().nullable(),
  conversation: z.string().nullable(),
  hasSite: z.boolean(),
  installed: timestamp,
  lastLoad: timestamp,
  regular: z.boolean(),
  waiting: z.number(),
  oldest: timestamp,
  chats: z.number(),
  answered: z.number(),
  automated: z.number(),
  eligible: z.number(),
  fast: z.number(),
  weeks: z.number(),
  lastReply: timestamp,
  firstChat: timestamp,
  firstReply: timestamp,
  returned: z.boolean(),
  repeatVisitors: z.boolean(),
  members: z.number(),
  invites: z.number(),
  bytes: z.number(),
  campaigns: z.boolean(),
  articles: z.boolean(),
  saved: z.boolean(),
  hooks: z.boolean(),
  mobile: z.boolean(),
  signupSource: z.string().nullable(),
  reportedSource: z.enum(SOURCES).nullable(),
  sourceDetail: z.string().nullable(),
  feedback: z.string().nullable(),
  recovered: z.boolean(),
  upgraded: z.boolean(),
  source: z.string().nullable(),
  lastMail: z.string().nullable(),
  mailed: timestamp,
  installMail: timestamp,
  stopped: z.number(),
});

/** What can need attention at a customer. The server lists the most urgent first. */
export type Issue =
  "payment_failed" | "waiting" | "quiet" | "setup" | "suspended" | "ending" | "limit";

export interface Customer extends z.infer<typeof CustomerRow> {
  id: string;
  billing: { state: BillingStateName; date: string | null };
  paying: boolean;
  /** The widget is not on a site days after the first payment. */
  late: boolean;
  refused: boolean;
  /** The widget loaded on most days, then stopped. */
  silent: boolean;
  full: boolean;
  /** In GB. */
  storage: number;
  issues: Issue[];
  /** The plan's price a month in dollars, before discounts. Zero when not paying. */
  price: number;
}

export type Day = typeof cloudDay.$inferSelect;

export interface Alerts {
  oldest_due_seconds: number;
  retries_waiting: string;
  failures_5m: string;
  first_sent_p95_seconds: number | null;
}

/** What the app's Dinghy Cloud page shows. */
export interface CloudReport {
  at: Date;
  teams: Customer[];
  /** One sample a day, oldest first. */
  days: Day[];
  now: Day;
  worker: "ok" | "stale" | "none" | "unknown";
  alerts: Alerts | null;
}
