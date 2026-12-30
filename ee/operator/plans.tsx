// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { type TextId, t } from "../../apps/operator/src/text.ts";
import { CLOUD_CONTACT, PLAN_IDS, PLANS, type Plan, TRIAL_DAYS } from "../plans.ts";
import { formatMoney } from "./money.ts";

export type { Plan } from "../plans.ts";

const NAMES: Record<Plan, TextId> = {
  cloud: "billingPlanName",
  plus: "billingPlus",
  business: "billingBusiness",
};

export const planName = (plan: Plan) => t(NAMES[plan]);

const monthlyPrice = (plan: Plan) =>
  formatMoney({ amount: PLANS[plan].monthlyUsd * 100, currency: "usd" });

export function teamUpgrade(used: number) {
  const next = PLAN_IDS.find((id) => PLANS[id].operators > used);
  if (!next) return { hint: t("teamAtCapacity"), contact: CLOUD_CONTACT };
  return {
    hint: t("upgradeTeam", { operators: PLANS[next].operators, price: monthlyPrice(next) }),
  };
}

function CloudContact() {
  const { operators, storageGB } = PLANS.business;
  return (
    <p className="hint">
      {t("beyondBusiness", { operators, storageGB })}{" "}
      <a href={`mailto:${CLOUD_CONTACT}`}>{t("contactUs")}</a>.
    </p>
  );
}

export function requestedPlan() {
  const requested = new URLSearchParams(location.search).get("plan");
  return PLAN_IDS.find((id) => id === requested);
}

function PlanSummary({ plan, current = false }: { plan: Plan; current?: boolean }) {
  const { operators, storageGB } = PLANS[plan];
  return (
    <>
      <span>
        <strong>{planName(plan)}</strong>
        {current && <small>{t("billingPlanLabel")}</small>}
        <small>{t("planCapacity", { operators, storageGB })}</small>
      </span>
      <b>{t("planPrice", { price: monthlyPrice(plan) })}</b>
    </>
  );
}

/** The day a trial that starts now ends. */
const trialEnd = () =>
  new Date(Date.now() + TRIAL_DAYS * 86_400_000).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
  });

/** What the plan costs now and after the trial. */
export function TrialCost({ plan }: { plan: Plan }) {
  return <p className="hint">{t("trialCost", { date: trialEnd(), price: monthlyPrice(plan) })}</p>;
}

/** What happens today, before the trial ends and on its last day. */
export function TrialSteps({ plan }: { plan: Plan }) {
  const date = trialEnd();
  return (
    <section className="trial-steps" aria-labelledby="trial-steps">
      <h2 id="trial-steps">{t("trialSteps")}</h2>
      <ol>
        <li>
          <strong>{t("trialToday")}</strong>
          <p>{t("trialTodayText")}</p>
        </li>
        <li>
          <strong>{t("trialBefore", { date })}</strong>
          <p>{t("trialBeforeText")}</p>
        </li>
        <li>
          <strong>{date}</strong>
          <p>{t("trialEndText", { price: monthlyPrice(plan) })}</p>
        </li>
      </ol>
    </section>
  );
}

export function PlanChoice({
  value,
  onChange,
  disabled,
  isTrial = false,
}: {
  value: Plan;
  onChange(plan: Plan): void;
  disabled: boolean;
  isTrial?: boolean;
}) {
  return (
    <fieldset className="cloud-choices" disabled={disabled}>
      <legend>{t(isTrial ? "choosePlanTrial" : "choosePlan")}</legend>
      {PLAN_IDS.map((plan) => (
        <label key={plan} className="cloud-choice">
          <input
            type="radio"
            name="plan"
            value={plan}
            checked={value === plan}
            onChange={() => onChange(plan)}
          />
          <PlanSummary plan={plan} />
        </label>
      ))}
      <CloudContact />
    </fieldset>
  );
}

export function ComparePlans({ current }: { current: Plan }) {
  return (
    <>
      <details className="cloud-choices" open={new URLSearchParams(location.search).has("compare")}>
        <summary>{t("comparePlans")}</summary>
        {PLAN_IDS.map((plan) => (
          <div key={plan} className="cloud-choice" aria-current={plan === current}>
            <PlanSummary plan={plan} current={plan === current} />
          </div>
        ))}
        <p className="hint">{t("planChangeHelp")}</p>
        {current !== "business" && <CloudContact />}
      </details>
      {current === "business" && <CloudContact />}
    </>
  );
}
