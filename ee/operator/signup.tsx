// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { type FormEvent, useEffect, useState } from "react";
import {
  createWorkspace,
  type Me,
  signUp,
  startCheckout,
  workspaceApi,
} from "../../apps/operator/src/api.ts";
import { CheckEmail } from "../../apps/operator/src/auth.tsx";
import { navigate } from "../../apps/operator/src/nav.ts";
import { Select } from "../../apps/operator/src/popup.tsx";
import { DeleteAccount } from "../../apps/operator/src/profile.tsx";
import { AuthPage } from "../../apps/operator/src/scene.tsx";
import { currentOperator, signOut } from "../../apps/operator/src/session.ts";
import { type TextId, t } from "../../apps/operator/src/text.ts";
import { ErrorNote, Field, failureText } from "../../apps/operator/src/ui.tsx";
import { DeleteWorkspaceDialog } from "../../apps/operator/src/workspace.tsx";
import { FOLLOW_UPS, NOTE_LIMIT, SOURCE_NAMES, SOURCES, type Source } from "../discovery.ts";
import { SIGNUP_SOURCES, TRIAL_DAYS } from "../plans.ts";
import { trackEvent } from "./analytics.ts";
import { CHECKOUT_FAILURES } from "./billing.tsx";
import { type Plan, PlanChoice, planName, requestedPlan, TrialCost, TrialSteps } from "./plans.tsx";

export type { Discovery } from "../discovery.ts";

function signupSource() {
  const from = new URLSearchParams(location.search).get("from");
  return SIGNUP_SOURCES.find((s) => s === from);
}
const POLL_MS = 2000;
const POLL_FOR_MS = 2 * 60_000;

/** Opens Stripe Checkout, or the payment screen if Checkout cannot start. */
async function openCheckout(workspaceId: string, plan: Plan): Promise<void> {
  const { url } = await startCheckout(workspaceId, plan);
  navigate(url);
}

/**
 * Cloud signup's first step: the email. A new email's link creates the account, and the onboarding
 * then names the operator and the workspace. An email with an account gets a sign-in link instead.
 */
export function Signup({ early }: { early: boolean }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const wanted = requestedPlan();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signUp(email.trim(), early ? undefined : wanted, signupSource());
      trackEvent("signup email sent");
      setSentTo(email.trim());
    } catch (failure) {
      setError(failureText(failure, { 429: "tooManyAttempts" }));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo !== null) return <CheckEmail text={t("checkEmail")} email={sentTo} />;
  return (
    <AuthPage time="morning" onSubmit={submit}>
      <h1>{t("signupTitle")}</h1>
      <p className="note">
        {early
          ? t("signupEarly")
          : wanted
            ? t("trialPlanHelp", { plan: planName(wanted), days: TRIAL_DAYS })
            : t("trialHelp", { days: TRIAL_DAYS })}
      </p>
      <Field
        label={t("email")}
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={setEmail}
      />
      <ErrorNote text={error} />
      <button type="submit" className="btn primary large" disabled={busy}>
        {t("signupSubmit")}
      </button>
      <button type="button" className="btn link" onClick={() => navigate("/")}>
        {t("haveAccount")}
      </button>
    </AuthPage>
  );
}

/**
 * Cloud signup's second step, for a signed-in operator: their name and a new workspace. With
 * `early`, the workspace opens at once. Otherwise it waits for payment, on Checkout next.
 */
export function Onboarding({
  largerPlans,
  early,
  me,
  onSignedOut,
  onAccountDeleted,
  deletedName = null,
}: {
  largerPlans: boolean;
  early: boolean;
  me: Me;
  onSignedOut(): void;
  onAccountDeleted(): void;
  /** The workspace the operator just deleted, when it was their last one. */
  deletedName?: string | null;
}) {
  const [name, setName] = useState(me.name);
  const [workspaceName, setWorkspaceName] = useState("");
  const [source, setSource] = useState<Source | "">("");
  const [detail, setDetail] = useState("");
  const choices = source && FOLLOW_UPS[source];
  const followUpLabel = t(
    source === "ai" ? "signupAi" : source === "reddit" ? "signupCommunity" : "signupAd",
  );
  const [error, setError] = useState<TextId | null>(null);
  const [plan, setPlan] = useState<Plan>(() =>
    largerPlans ? (requestedPlan() ?? "cloud") : "cloud",
  );
  const [busy, setBusy] = useState(false);
  const canTry = !early && me.canTry === true;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!me.hasCreatedWorkspace && !source) {
      setError("signupSourceRequired");
      event.currentTarget.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    let workspaceId: string;
    try {
      ({ workspaceId } = await createWorkspace(
        name.trim(),
        workspaceName.trim(),
        early ? undefined : plan,
        signupSource(),
        !me.hasCreatedWorkspace && source
          ? { source, ...(detail.trim() && { detail: detail.trim() }) }
          : undefined,
      ));
    } catch (failure) {
      setBusy(false);
      setError(failureText(failure, { 429: "tooManyRequests" }));
      return;
    }
    trackEvent("workspace created", { early, workspace_id: workspaceId });
    if (early) {
      navigate(`/?workspace=${workspaceId}`);
      return;
    }
    // The workspace exists now, so a failed Checkout falls back to the payment screen.
    await openCheckout(workspaceId, plan).catch(() =>
      navigate(`/?workspace=${workspaceId}&plan=${plan}`),
    );
  };

  return (
    <AuthPage time="afternoon">
      {/* Its own form, as the account's delete below has a dialog with a form of its own. */}
      <form className="card-form onboarding" onSubmit={submit}>
        {deletedName !== null && (
          <p className="note" role="status">
            {t("workspaceDeleted", { name: deletedName })}
          </p>
        )}
        <h1>{t("onboardingTitle")}</h1>
        {canTry ? (
          <p className="note">{t("trialHelp", { days: TRIAL_DAYS })}</p>
        ) : (
          !early && !largerPlans && <p className="note">{t("signupHelp")}</p>
        )}
        <div className="onboarding-body">
          <div className="onboarding-fields">
            <Field
              label={t("yourName")}
              autoComplete="name"
              required
              maxLength={100}
              pattern=".*\S.*"
              value={name}
              onChange={setName}
            />
            <Field
              label={t("signupWorkspace")}
              autoComplete="organization"
              required
              maxLength={100}
              pattern=".*\S.*"
              value={workspaceName}
              onChange={setWorkspaceName}
            />
            {!me.hasCreatedWorkspace && (
              <>
                <div>
                  <span className="field-label">{t("signupDiscovery")}</span>
                  <Select<Source | "">
                    className="wide"
                    label={t("signupDiscovery")}
                    placeholder={t("signupSelect")}
                    value={source}
                    choices={SOURCES.map((value) => ({ value, label: SOURCE_NAMES[value] }))}
                    onChange={(value) => {
                      setSource(value);
                      setDetail("");
                      setError(null);
                    }}
                  />
                  {error === "signupSourceRequired" && <ErrorNote text={error} />}
                </div>
                {choices && (
                  <div>
                    <span className="field-label">{followUpLabel}</span>
                    <Select
                      className="wide"
                      label={followUpLabel}
                      value={detail}
                      choices={[
                        { value: "", label: t("signupNoDetail") },
                        ...choices.map((value) => ({ value, label: value })),
                      ]}
                      onChange={setDetail}
                    />
                  </div>
                )}
                {source === "other" && (
                  <Field
                    label={t("signupOther")}
                    maxLength={NOTE_LIMIT}
                    value={detail}
                    onChange={setDetail}
                    autoComplete="off"
                  />
                )}
              </>
            )}
          </div>
          {largerPlans && (
            <PlanChoice value={plan} onChange={setPlan} disabled={busy} isTrial={canTry} />
          )}
        </div>
        {error !== "signupSourceRequired" && <ErrorNote text={error} />}
        <div className="onboarding-actions">
          <button type="submit" className="btn primary large" disabled={busy}>
            {t(early ? "onboardingCreate" : canTry ? "trialStart" : "onboardingPay")}
          </button>
          {/* An operator who already has a workspace came here from the workspace menu, and goes back
            to it. A new account has nowhere to go back to, so it can only sign out. */}
          {me.workspaces.length > 0 ? (
            <button type="button" className="btn link" onClick={() => navigate("/")}>
              {t("cancel")}
            </button>
          ) : (
            <button type="button" className="btn link" onClick={() => void signOut(onSignedOut)}>
              {t("signOut")}
            </button>
          )}
          {canTry && <TrialCost plan={plan} />}
        </div>
      </form>
      {/* An account that has been in a workspace has a name, and with no workspace it has no
          Profile page, so its delete is here. A new account, still without a name, sees none. */}
      {me.name !== "" && me.workspaces.length === 0 && (
        <DeleteAccount me={me} onDeleted={onAccountDeleted} />
      )}
    </AuthPage>
  );
}

/** A workspace that waits for payment. Only its owner can pay. */
export function FinishPayment({
  largerPlans,
  me,
  workspace,
  others,
  onSwitch,
  onSignedOut,
  onWorkspaceDeleted,
  onAccountDeleted,
}: {
  largerPlans: boolean;
  me: Me;
  workspace: Me["workspaces"][number];
  /** The operator's paid workspaces, so this screen is never a dead end. */
  others: Me["workspaces"];
  onSwitch(id: string): void;
  onSignedOut(): void;
  onWorkspaceDeleted(name: string): void;
  onAccountDeleted(): void;
}) {
  const [error, setError] = useState<TextId | null>(null);
  const [plan, setPlan] = useState<Plan>(() =>
    largerPlans ? (requestedPlan() ?? "cloud") : "cloud",
  );
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const isOwner = workspace.role === "owner";
  const canTry = isOwner && me.canTry === true;
  const pay = async () => {
    setError(null);
    setBusy(true);
    try {
      await openCheckout(workspace.workspaceId, plan);
    } catch (failure) {
      setBusy(false);
      setError(failureText(failure, CHECKOUT_FAILURES));
    }
  };
  return (
    <AuthPage time="afternoon">
      <h1>{t(canTry ? "trialTitle" : "payTitle")}</h1>
      <p className="note">
        {canTry ? t("trialReady", { name: workspace.name, days: TRIAL_DAYS }) : workspace.name}
      </p>
      {isOwner ? (
        <div className="finish-payment">
          <div>
            {largerPlans ? (
              <PlanChoice value={plan} onChange={setPlan} disabled={busy} isTrial={canTry} />
            ) : (
              !canTry && <p className="note">{t("payHelp")}</p>
            )}
            <ErrorNote text={error} />
            <button
              type="button"
              className="btn primary large"
              disabled={busy}
              onClick={() => void pay()}
            >
              {t(canTry ? "trialStart" : "payButton")}
            </button>
          </div>
          {canTry && <TrialSteps plan={plan} />}
        </div>
      ) : (
        <p className="note">{t("payNotOwner")}</p>
      )}
      {others.map((other) => (
        <button
          type="button"
          key={other.workspaceId}
          className="btn outline"
          onClick={() => onSwitch(other.workspaceId)}
        >
          {t("payOpenOther", { name: other.name })}
        </button>
      ))}
      <div className="card-foot">
        <span>{me.email}</span>
        <button type="button" className="text-button" onClick={() => void signOut(onSignedOut)}>
          {t("signOut")}
        </button>
        {isOwner && (
          <button type="button" className="text-button" onClick={() => setDeleting(true)}>
            {t("deleteWorkspaceOpen")}
          </button>
        )}
        <DeleteAccount me={me} onDeleted={onAccountDeleted} isQuiet />
      </div>
      {deleting && (
        // Nothing was paid, so no subscription ends, and the workspace shows no counts and has no
        // export until it is paid.
        <DeleteWorkspaceDialog
          api={workspaceApi(workspace.workspaceId)}
          name={workspace.name}
          endsSubscription={false}
          deletion={null}
          exportUrl={null}
          onDeleted={() => onWorkspaceDeleted(workspace.name)}
          onCancel={() => setDeleting(false)}
        />
      )}
    </AuthPage>
  );
}

/** Stripe sends the browser here. The webhook activates the workspace, usually within seconds. */
export function BillingReturn({
  workspaceId,
  isFirstPayment,
}: {
  workspaceId: string;
  /** The first payment after a trial, which the server counts. */
  isFirstPayment: boolean;
}) {
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const check = async () => {
      const me = await currentOperator();
      if (stopped) return;
      // Paying again for a read-only workspace also lands here.
      const ready = me?.workspaces.find(
        (one) => one.workspaceId === workspaceId && one.active && !one.readOnly,
      );
      if (ready) {
        if (!isFirstPayment) trackEvent(ready.trial ? "trial started" : "subscription paid");
        navigate(`/?workspace=${workspaceId}`);
        return;
      }
      if (Date.now() - started >= POLL_FOR_MS) setTimedOut(true);
      else timer = setTimeout(() => void check(), POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [workspaceId, isFirstPayment]);

  return (
    <AuthPage time="afternoon">
      <h1>{t("payReturnTitle")}</h1>
      {timedOut ? (
        <>
          <p className="note" role="status">
            {t("payStillProcessing")}
          </p>
          <button type="button" className="btn primary large" onClick={() => location.reload()}>
            {t("reload")}
          </button>
        </>
      ) : (
        <p className="note" role="status">
          {t("payPending")}
        </p>
      )}
    </AuthPage>
  );
}
