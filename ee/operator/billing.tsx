// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { type ReactNode, useEffect, useState } from "react";
import {
  type BillingDetails,
  type BillingState,
  startCheckout,
  type WorkspaceApi,
} from "../../apps/operator/src/api.ts";
import { Icon } from "../../apps/operator/src/icons.tsx";
import { useLoad } from "../../apps/operator/src/load.ts";
import { type TextId, t } from "../../apps/operator/src/text.ts";
import {
  DocLink,
  ErrorNote,
  FormDialog,
  failureText,
  Loading,
  Page,
  PageRow,
} from "../../apps/operator/src/ui.tsx";
import { TRIAL_DAYS, TRIAL_STORAGE_GB } from "../plans.ts";
import { formatMoney } from "./money.ts";
import { ComparePlans, type Plan, PlanChoice, planName } from "./plans.tsx";

// The states come from the server's leaf module, which has no Node code, so the app can name them.
export type { BillingStateName } from "../server/billing-states.ts";

const STATE_TEXT: Record<BillingState["state"], TextId> = {
  pending: "billingPending",
  free: "billingFree",
  trial: "billingTrial",
  active: "billingActive",
  ending: "billingEnding",
  payment_failed: "billingFailed",
  read_only: "billingReadOnly",
};

const withDate = (id: TextId, date: string | null) =>
  t(id, { date: date === null ? "" : new Date(date).toLocaleDateString() });

/**
 * The owner's billing state, on a server with billing on. Null until it loads, or for others. A
 * new `version` loads it again.
 */
export function useBilling(
  api: WorkspaceApi,
  enabled: boolean,
  version: number,
): BillingState | null {
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  return useLoad(() => (enabled ? api.billing() : null), [api, enabled, version]).data;
}

/** What a failed start of Checkout or the portal tells the owner, by status. */
export const CHECKOUT_FAILURES: Partial<Record<number, TextId>> = {
  429: "tooManyRequests",
  409: "payInProgress",
  503: "checkoutRetryLater",
};

/** Opens Checkout for a subscription that ended, or Stripe's portal for one that failed. */
function PayButton({
  api,
  workspaceId,
  billing,
  label,
  className,
  submitLabel = "payButton",
  changePlan = false,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  billing: BillingState;
  label: TextId;
  className: string;
  /** The button under the plans, before Checkout. */
  submitLabel?: TextId;
  changePlan?: boolean;
}) {
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [plan, setPlan] = useState<Plan>(billing.plan ?? "cloud");
  const pay = async () => {
    setError(null);
    setBusy(true);
    try {
      const { url } =
        billing.payWith === "checkout"
          ? await startCheckout(workspaceId, choosing ? plan : undefined)
          : await api.billingPortal(changePlan);
      location.assign(url);
    } catch (failure) {
      setBusy(false);
      setError(failureText(failure, CHECKOUT_FAILURES));
    }
  };
  const open = () => {
    if (billing.payWith === "checkout" && billing.plan) {
      setError(null);
      setPlan(billing.plan);
      setChoosing(true);
    } else void pay();
  };
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={open}>
        {t(label)}
      </button>
      {choosing ? (
        <FormDialog
          title={t(label)}
          failure={error}
          submitLabel={t(submitLabel)}
          submitDisabled={busy}
          onSubmit={() => void pay()}
          onClose={() => {
            setChoosing(false);
            setError(null);
          }}
        >
          <PlanChoice value={plan} onChange={setPlan} disabled={busy} />
        </FormDialog>
      ) : (
        <ErrorNote text={error} />
      )}
    </>
  );
}

/**
 * Above every page of a workspace that waits for the cloud. Once the server takes payments, the
 * owner turns it on through Checkout.
 */
export function WaitingBanner({
  api,
  workspaceId,
  email,
  owner,
  billing,
  canTry,
  state,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  email: string;
  owner: boolean;
  /** True when this server takes payments. */
  billing: boolean;
  /** The owner can start a free trial. */
  canTry: boolean;
  state: BillingState | null;
}) {
  if (!billing) {
    return (
      <div className="banner billing-banner waiting-banner" role="status">
        {/* A phone shows the short line, so the banner stays one line tall. */}
        <span className="long-text">{t("waitingBanner", { email })}</span>
        <span className="short-text">{t("waitingBannerShort")}</span>
      </div>
    );
  }
  if (!owner) {
    return (
      <div className="banner billing-banner waiting-banner" role="status">
        {t("turnOnMember")}
      </div>
    );
  }
  return (
    <div className="banner billing-banner waiting-banner" role="status">
      <span>{canTry ? t("turnOnTrial", { days: TRIAL_DAYS }) : t("turnOnBanner")}</span>
      <PayButton
        api={api}
        workspaceId={workspaceId}
        billing={state ?? { state: "pending", date: null, payWith: "checkout" }}
        label={canTry ? "trialStart" : "turnOnButton"}
        submitLabel={canTry ? "trialStart" : "payButton"}
        className="btn light small"
      />
    </div>
  );
}

const hasEnded = (billing: BillingState) =>
  billing.state === "ending" && billing.payWith === "checkout";

/** Above the inbox for a read-only workspace or an owner who needs to pay. */
export function BillingBanner({
  api,
  workspaceId,
  readOnly,
  billing,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  readOnly: boolean;
  billing: BillingState | null;
}) {
  if (
    billing &&
    (billing.state === "read_only" || billing.state === "payment_failed" || hasEnded(billing))
  ) {
    const message = hasEnded(billing)
      ? "billingEnded"
      : billing.state === "read_only"
        ? "readOnlyBanner"
        : "paymentFailedBanner";
    return (
      <div className="banner billing-banner" role="status">
        <span>{withDate(message, billing.date)}</span>
        <PayButton
          api={api}
          workspaceId={workspaceId}
          billing={billing}
          label={billing.payWith === "checkout" ? "payAgain" : "updateCard"}
          className="btn light small"
        />
      </div>
    );
  }
  if (!readOnly) return null;
  return (
    <div className="banner billing-banner" role="status">
      {t("readOnlyMember")}
    </div>
  );
}

/** The words on the plan's status chip, and its color. */
const STATE_CHIP: Record<BillingState["state"], { text: TextId; tone: string }> = {
  pending: { text: "billingChipPending", tone: "warn" },
  free: { text: "billingChipFree", tone: "open" },
  trial: { text: "billingChipTrial", tone: "open" },
  active: { text: "billingChipActive", tone: "open" },
  ending: { text: "billingChipEnding", tone: "warn" },
  payment_failed: { text: "billingChipFailed", tone: "bad" },
  read_only: { text: "billingChipReadOnly", tone: "bad" },
};

const INVOICE_TEXT: Record<BillingDetails["invoices"][number]["status"], TextId> = {
  paid: "invoicePaid",
  open: "invoiceOpen",
  void: "invoiceVoid",
  uncollectible: "invoiceUnpaid",
};

/** How often the price is charged, by Stripe's interval: once each, or every so many. */
const PERIOD_TEXT: Partial<Record<string, { one: TextId; many: TextId }>> = {
  day: { one: "billingPerDay", many: "billingEveryDays" },
  week: { one: "billingPerWeek", many: "billingEveryWeeks" },
  month: { one: "billingPerMonth", many: "billingEveryMonths" },
  year: { one: "billingPerYear", many: "billingEveryYears" },
};

/** "per month", or "every 3 months" for a longer period. */
function perPeriod({ interval, intervalCount }: NonNullable<BillingDetails["price"]>): string {
  const text = PERIOD_TEXT[interval] ?? PERIOD_TEXT.month;
  if (text === undefined) return "";
  return intervalCount === 1 ? t(text.one) : t(text.many, { count: String(intervalCount) });
}

const day = (date: string) =>
  new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** What the owner can do about the plan now: manage it, fix the card or pay again. */
function planAction(billing: BillingState, hasPaymentMethod: boolean | null): TextId | null {
  if (billing.state === "pending" || billing.state === "free") return null;
  if (billing.payWith === "checkout") return "payAgain";
  if (billing.state === "trial") {
    return hasPaymentMethod === false ? "billingAddMethod" : "billingManage";
  }
  return billing.state === "active" || billing.state === "ending" ? "billingManage" : "updateCard";
}

/** The plan at the top of the page: its price, its state and what to do about it. */
function PlanCard({
  api,
  workspaceId,
  billing,
  price,
  hasPaymentMethod,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  billing: BillingState;
  price: BillingDetails["price"];
  /** Null until Stripe answers. */
  hasPaymentMethod: boolean | null;
}) {
  const chip = STATE_CHIP[billing.state];
  const action = planAction(billing, hasPaymentMethod);
  const isTrial = billing.state === "trial";
  // The main button is then the one that keeps the chat on after the trial.
  const needsMethod = action === "billingAddMethod";
  const changeablePlan = billing.state === "active" || isTrial ? billing.plan : null;
  return (
    <section className="plan-card" aria-labelledby="plan-name">
      <div className="plan-top">
        <div>
          <p className="plan-eyebrow">{t("billingPlanLabel")}</p>
          <h3 id="plan-name">{planName(billing.plan ?? "cloud")}</h3>
        </div>
        <span className={`chip ${chip.tone}`}>{t(chip.text)}</span>
      </div>
      {billing.state !== "free" && price !== null && (
        <p className="plan-price">
          <strong className="plan-amount">{formatMoney(price)}</strong>
          <span>{perPeriod(price)}</span>
        </p>
      )}
      {changeablePlan && <ComparePlans current={changeablePlan} />}
      <div className="plan-event">
        <p className="plan-state">
          {withDate(hasEnded(billing) ? "billingEnded" : STATE_TEXT[billing.state], billing.date)}
          {isTrial &&
            hasPaymentMethod !== null &&
            ` ${t(hasPaymentMethod ? "billingTrialPays" : "billingTrialAddMethod")}`}
        </p>
        {isTrial && (
          <p className="hint">{t("billingTrialLimits", { storageGB: TRIAL_STORAGE_GB })}</p>
        )}
        {action !== null && (
          <div className="actions">
            {changeablePlan && (
              <PayButton
                api={api}
                workspaceId={workspaceId}
                billing={billing}
                changePlan
                label="changePlan"
                className={needsMethod ? "pill" : "pill dark"}
              />
            )}
            <PayButton
              api={api}
              workspaceId={workspaceId}
              billing={billing}
              label={action}
              className={changeablePlan && !needsMethod ? "pill" : "pill dark"}
            />
          </div>
        )}
      </div>
    </section>
  );
}

/** The card on file, with a way to change it on Stripe. */
function CardRow({
  api,
  workspaceId,
  billing,
  card,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  billing: BillingState;
  card: NonNullable<BillingDetails["card"]>;
}) {
  const brand = card.brand.charAt(0).toUpperCase() + card.brand.slice(1);
  const expires = `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}`;
  return (
    <PageRow title={t("billingCardTitle")} help={t("billingCardHelp")}>
      <div>
        <p className="card-number">{t("billingCardEnding", { brand, last4: card.last4 })}</p>
        <p className="hint">{t("billingCardExpires", { date: expires })}</p>
      </div>
      <div className="actions">
        <PayButton
          api={api}
          workspaceId={workspaceId}
          billing={{ ...billing, payWith: "portal" }}
          label="billingCardChange"
          className="pill"
        />
      </div>
    </PageRow>
  );
}

/** The newest invoices, each with a link to Stripe's hosted invoice. */
function InvoicesRow({ invoices }: { invoices: BillingDetails["invoices"] }) {
  return (
    <PageRow title={t("billingInvoicesTitle")} help={t("billingInvoicesHelp")}>
      {invoices.length === 0 ? (
        <p className="hint">{t("billingNoInvoices")}</p>
      ) : (
        <table className="invoices">
          <thead>
            <tr>
              <th scope="col">{t("invoiceDate")}</th>
              <th scope="col">{t("invoiceAmount")}</th>
              <th scope="col">{t("invoiceStatus")}</th>
              <th scope="col" className="end-cell">
                <span className="visually-hidden">{t("invoiceOpenLink")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>{day(invoice.date)}</td>
                <td className="invoice-amount">{formatMoney(invoice)}</td>
                <td>
                  <span className={invoice.status === "paid" ? "chip open" : "chip warn"}>
                    {t(INVOICE_TEXT[invoice.status])}
                  </span>
                </td>
                <td className="end-cell">
                  {invoice.url !== null && (
                    <a
                      className="text-button"
                      href={invoice.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t("invoiceOpenNamed", { date: day(invoice.date) })}
                    >
                      {t("invoiceOpenLink")}
                      <Icon name="arrowUpRight" size={14} />
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </PageRow>
  );
}

/**
 * Settings > Billing, for an owner on Dinghy Cloud: the plan and its state, the usage, the card
 * and the invoices. Stripe's portal changes the card or cancels.
 */
export function BillingPage({
  api,
  workspaceId,
  inboxBilling,
  isTrial,
  usage,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  /** The inbox's copy of the billing state, which its live events load again. Null until it loads. */
  inboxBilling: BillingState | null;
  /** In a free trial that has not been paid yet. */
  isTrial: boolean;
  usage: ReactNode;
}) {
  // The page reads the state when it opens, and the inbox's live events bring each change after.
  // Whichever came last shows, so neither an old inbox answer nor an old read wins. A failed read
  // shows only when nothing else has come.
  const loaded = useLoad(() => api.billing(), [api]);
  const [latest, setLatest] = useState(inboxBilling);
  useEffect(() => {
    if (inboxBilling !== null) setLatest(inboxBilling);
  }, [inboxBilling]);
  useEffect(() => {
    if (loaded.data !== null) setLatest(loaded.data);
  }, [loaded.data]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a plan change or a first payment refreshes the displayed price and invoices.
  const details = useLoad(() => api.billingDetails(), [api, latest?.plan ?? "cloud", isTrial]);
  return (
    <Page
      title={t("pageBilling")}
      context={
        <>
          {t("billingContext")} <DocLink path="operator-guide#billing" text="billingDocsLink" />
        </>
      }
    >
      {latest === null ? (
        <Loading failure={loaded.failure} />
      ) : (
        <PlanCard
          api={api}
          workspaceId={workspaceId}
          billing={latest}
          price={details.data?.price ?? null}
          hasPaymentMethod={details.data?.hasPaymentMethod ?? null}
        />
      )}
      {usage}
      {details.data === null ? (
        <ErrorNote text={details.failure} />
      ) : (
        <>
          {latest !== null && details.data.card !== null && (
            <CardRow
              api={api}
              workspaceId={workspaceId}
              billing={latest}
              card={details.data.card}
            />
          )}
          <InvoicesRow invoices={details.data.invoices} />
        </>
      )}
    </Page>
  );
}
