/** @jsxImportSource react */
import { type FormEvent, useState } from "react";
import {
  askSignInLink,
  cancelRemovalByLink,
  confirmAccountDelete,
  redeemJoinLink,
  redeemSignInLink,
} from "./api.ts";
import { navigate } from "./nav.ts";
import { AuthPage } from "./scene.tsx";
import { currentOperator } from "./session.ts";
import { readStored, store } from "./stored.ts";
import { type TextId, t } from "./text.ts";
import { AppLink, DocLink, ErrorNote, Field, failureText } from "./ui.tsx";

const RETURN_KEY = "dinghy.return";
/** A sign-in link lasts this long, and so does the page to return to after it. */
const LINK_LIFETIME_MS = 15 * 60_000;

/** Keeps a page of this app, such as the consent page, to open after the emailed link signs in. */
function rememberReturn(path: string) {
  store(RETURN_KEY, JSON.stringify({ path, until: Date.now() + LINK_LIFETIME_MS }));
}

/** The page to open after sign-in, once. Only a path on this origin, never another site. */
function takeReturn(): string | null {
  const saved = readStored(RETURN_KEY);
  store(RETURN_KEY, null);
  if (saved === null) return null;
  try {
    const { path, until } = JSON.parse(saved) as { path?: unknown; until?: unknown };
    if (typeof path !== "string" || typeof until !== "number" || until < Date.now()) return null;
    const url = new URL(path, location.origin);
    if (!path.startsWith("/") || url.origin !== location.origin) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

export function SignIn({
  emailAvailable,
  signup,
  returnTo,
  reason,
}: {
  emailAvailable: boolean;
  signup: boolean;
  /** A path of this app to open after the emailed link signs in. */
  returnTo?: string;
  /** Why the person must sign in here, such as an app that asks to connect. */
  reason?: string;
}) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // The recipient can open the link before the request completes in this tab.
      if (returnTo !== undefined) rememberReturn(returnTo);
      await askSignInLink(email.trim());
      setSentTo(email.trim());
    } catch (failure) {
      setError(failureText(failure, { 429: "tooManyAttempts" }));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo !== null) {
    return (
      <CheckEmail
        // On the cloud, an email with no account gets the signup link, so a link always goes out.
        text={t(signup ? "checkEmail" : "checkEmailSignIn")}
        email={sentTo}
        onBack={() => setSentTo(null)}
      />
    );
  }
  if (!emailAvailable) {
    return (
      <AuthPage time="morning">
        <h1>{t("signInTitle")}</h1>
        {reason !== undefined && <p className="note">{reason}</p>}
        <p className="note">{t("signInNoMail")}</p>
        <DocLink path="operator-guide#if-no-sign-in-link-arrives" text="signInDocsLink" />
      </AuthPage>
    );
  }
  return (
    <AuthPage time="morning" onSubmit={submit}>
      <h1>{t("signInTitle")}</h1>
      {reason !== undefined && <p className="note">{reason}</p>}
      <p className="note">{t("signInHelp")}</p>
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
        {t("signInSend")}
      </button>
      {signup && (
        <AppLink className="btn link" href="/signup">
          {t("createAccount")}
        </AppLink>
      )}
    </AuthPage>
  );
}

/** After a link went out, for a sign-in, a signup or an invite. */
export function CheckEmail({
  text,
  email,
  onBack,
}: {
  /** A sentence with `{email}` in it, where the address shows in bold to check for a typo. */
  text: string;
  email: string;
  onBack?(): void;
}) {
  const [before, after] = text.split("{email}");
  return (
    <AuthPage time="forenoon">
      <h1>{t("checkEmailTitle")}</h1>
      <p className="note" role="status">
        {before}
        <strong>{email}</strong>
        {after}
      </p>
      {onBack !== undefined && (
        <button type="button" className="btn link" onClick={onBack}>
          {t("useAnotherEmail")}
        </button>
      )}
    </AuthPage>
  );
}

/**
 * What an emailed link is for, as the server names it: the card's heading, the button's words and
 * where to ask for a new link.
 */
const PURPOSES = {
  "sign-in": { title: "linkWelcomeBack", button: "linkSignIn", help: "linkHelp", again: "/" },
  signup: { title: "linkWelcome", button: "linkSignup", help: "linkHelp", again: "/signup" },
  // Only the invite makes a new join link, and the sign-in page cannot: the account may not exist.
  join: { title: "linkJoinTitle", button: "linkJoin", help: "linkHelp", again: null },
  // Only the account's Profile page makes a new delete link.
  "delete-account": {
    title: "linkDeleteAccountTitle",
    button: "deleteAccountButton",
    help: "linkDeleteAccountHelp",
    again: null,
  },
  // A removal request's emails carry it. It works only while the request waits.
  "cancel-removal": {
    title: "linkCancelRemovalTitle",
    button: "removalCancel",
    help: "linkCancelRemovalHelp",
    again: null,
  },
} satisfies Record<string, { title: TextId; button: TextId; help: TextId; again: string | null }>;
type Purpose = keyof typeof PURPOSES;
/** The answers that use up a join link, unlike a lost connection, which leaves it to try again. */
const SPENT = new Set<TextId>(["inviteInvalid", "operatorLimit"]);
const isPurpose = (value: string): value is Purpose => Object.hasOwn(PURPOSES, value);
/** What a used or expired link says, for the kinds that no page can make again. */
const SPENT_LINK: Partial<Record<Purpose, TextId>> = {
  "delete-account": "deleteLinkInvalid",
  "cancel-removal": "linkCancelRemovalInvalid",
};

/**
 * Every emailed link opens this page. Only its button uses the link, so a mail scanner that opens
 * links cannot use one up before its owner does.
 */
export function LinkPage({ purpose, token }: { purpose: string; token: string }) {
  const kind = isPurpose(purpose) ? purpose : "sign-in";
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<"deleted" | "cancelled" | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (kind === "delete-account") {
        await confirmAccountDelete(token);
        // The emailed link can belong to someone else. Clear sends only if this session ended.
        void currentOperator();
        setFinished("deleted");
        return;
      }
      if (kind === "cancel-removal") {
        await cancelRemovalByLink(token);
        setFinished("cancelled");
        return;
      }
      if (kind === "join") {
        const { workspaceId } = await redeemJoinLink(token);
        // The code screen comes before the invite's page, which then joins.
        const invite = new URLSearchParams(location.search).get("invite") ?? "";
        navigate(
          workspaceId === null
            ? `/invite?token=${encodeURIComponent(invite)}`
            : `/?workspace=${workspaceId}`,
        );
        return;
      }
      await redeemSignInLink(token);
      // Read in every case, since reading also clears it. A new account sets up its workspace
      // first, even when it asked for the link from a page that would return elsewhere.
      const back = takeReturn();
      const query = new URLSearchParams(location.search);
      const destination = new URL("/", location.origin);
      for (const field of ["plan", "from"]) {
        const value = query.get(field);
        if (value) destination.searchParams.set(field, value);
      }
      const setup = destination.pathname + destination.search;
      navigate(kind === "signup" ? setup : (back ?? "/"));
    } catch (failure) {
      setBusy(false);
      setError(failureText(failure, { 400: "linkInvalid", 404: "inviteInvalid" }));
    }
  };

  if (finished === "deleted") return <AccountDeleted />;
  if (finished === "cancelled") return <RemovalCancelled />;
  const { again } = PURPOSES[kind];
  // Only the invite, the Profile page or a new removal request makes a new link of these kinds.
  const spent = SPENT_LINK[kind] ?? "joinLinkInvalid";
  // A refused join link is used up too, so its button would only say the link expired.
  if (error === "linkInvalid" || (again === null && error !== null && SPENT.has(error))) {
    return (
      <AuthPage time="noon">
        <ErrorNote text={again === null && error === "linkInvalid" ? spent : error} />
        {again !== null && (
          <AppLink className="btn primary large" href={again}>
            {t("linkAskAgain")}
          </AppLink>
        )}
      </AuthPage>
    );
  }
  return (
    <AuthPage time="noon" onSubmit={submit}>
      <h1>{t(PURPOSES[kind].title)}</h1>
      <p className="note">{t(PURPOSES[kind].help)}</p>
      <ErrorNote text={error} />
      <button type="submit" className="btn primary large" disabled={busy}>
        {t(PURPOSES[kind].button)}
      </button>
    </AuthPage>
  );
}

/** After a removal request's cancel link: what the cancel means, and the way to sign in. */
function RemovalCancelled() {
  return (
    <AuthPage time="noon">
      <h1>{t("removalCancelledTitle")}</h1>
      <p className="note" role="status">
        {t("removalCancelledHelp")}
      </p>
      <AppLink className="btn primary large" href="/">
        {t("linkSignIn")}
      </AppLink>
    </AuthPage>
  );
}

/** After the account's delete, by its link or in the app. Its sessions ended with it. */
export function AccountDeleted() {
  return (
    <AuthPage time="noon">
      <h1>{t("accountDeleted")}</h1>
      <AppLink className="btn primary large" href="/">
        {t("linkSignIn")}
      </AppLink>
    </AuthPage>
  );
}
