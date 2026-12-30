// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
export const CLOUD_CONTACT = "hello@dinghy.chat";
export const SIGNUP_SOURCES = [
  "home",
  "pricing",
  "docs",
  "blog",
  "demo",
  "comparison",
  "site",
  "github",
  "search",
  "external",
] as const;
export const PLAN_IDS = ["cloud", "plus", "business"] as const;
export type Plan = (typeof PLAN_IDS)[number];

/** Cloud's free trial, on every plan and without a card. */
export const TRIAL_DAYS = 14;
/** The storage of a trial on any plan, until the first payment. */
export const TRIAL_STORAGE_GB = 1;

export const PLANS = {
  cloud: { monthlyUsd: 9, operators: 5, storageGB: 5 },
  plus: { monthlyUsd: 19, operators: 15, storageGB: 25 },
  business: { monthlyUsd: 39, operators: 50, storageGB: 100 },
} as const;
