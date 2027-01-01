/** @jsxImportSource react */
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { syncAnalytics } from "../../../ee/operator/analytics.ts";
import { BillingReturn, FinishPayment, Onboarding, Signup } from "../../../ee/operator/signup.tsx";
import { endSupportChat } from "../../../ee/operator/support-chat.ts";
import { getMeta, loadInboxEarly, type Me, type Meta } from "./api.ts";
import { AccountDeleted, LinkPage, SignIn } from "./auth.tsx";
import { ConsentPage, requestingApp } from "./consent.tsx";
import { Inbox } from "./inbox.tsx";
import { InvitePage } from "./invite.tsx";
import { NAVIGATE_EVENT, navigate, pushAddress, replaceAddress } from "./nav.ts";
import { followNotificationClicks } from "./notifications.tsx";
import { DeleteAccount } from "./profile.tsx";
import { clearSavedSends } from "./saved-sends.ts";
import { AuthPage, Scene, SceneLoading, ShellLoading, setLogoLinksHome } from "./scene.tsx";
import { accountReads, signOut } from "./session.ts";
import { readStored, store } from "./stored.ts";
import { t } from "./text.ts";
import { applyTheme, savedTheme } from "./theme.ts";
import { Toaster } from "./toast.tsx";
import { Tooltips } from "./tooltip.tsx";
import { TwoFactorAgain, TwoFactorCheck } from "./two-factor.tsx";

applyTheme(savedTheme());
followNotificationClicks();

const WORKSPACE_KEY = "dinghy.workspace";

const rememberedWorkspace = () => readStored(WORKSPACE_KEY);
const rememberWorkspace = (id: string) => store(WORKSPACE_KEY, id);

// The address with no choice in it opens the remembered workspace's inbox with no filter. A reload
// with a conversation open, and a notification's link, name the workspace and the conversation, and
// their list has no filter either.
const asked = new URLSearchParams(location.search);
const opening = asked.get("workspace") ?? rememberedWorkspace();
const hasFilter = [...asked.keys()].some((name) => name !== "workspace" && name !== "conversation");
if (opening !== null && location.pathname === "/" && !hasFilter) loadInboxEarly(opening);

/** The pages with a card over the sky and the sea, which never show the app's frame. */
const ACCOUNT_PATHS = new Set(["/invite", "/oauth/authorize", "/billing/return", "/signup"]);
const here = () => `${location.pathname}${location.search}`;

/** Leaves a page that does not apply to this operator for the app, in its place in the history. */
function OpenApp() {
  useEffect(() => {
    replaceAddress("/");
    dispatchEvent(new Event(NAVIGATE_EVENT));
  }, []);
  return <ShellLoading />;
}

function App() {
  const [me, setMe] = useState<Me | null | "loading">("loading");
  // The address this render shows. It changes with the account, in one render, so a screen never
  // shows for a moment with the account from before the move.
  const [at, setAt] = useState(here);
  const [accountDeleted, setAccountDeleted] = useState(false);
  const [{ load, move, cancel }] = useState(() =>
    accountReads((account, next) => {
      setMe(account);
      if (next === null) return;
      // The screen still on show may have written its own address meanwhile.
      if (here() !== next) replaceAddress(next);
      setAccountDeleted(false);
      setAt(next);
    }),
  );
  useEffect(() => {
    load();
    const moved = () => move(here());
    addEventListener(NAVIGATE_EVENT, moved);
    return () => {
      cancel();
      removeEventListener(NAVIGATE_EVENT, moved);
    };
  }, [load, move, cancel]);
  const signedOut = useCallback(() => {
    cancel();
    setMe(null);
  }, [cancel]);
  // The workspace this operator just deleted, for a note in the next one.
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const accountGone = useCallback(() => {
    cancel();
    void clearSavedSends();
    setAccountDeleted(true);
  }, [cancel]);
  const workspaceDeleted = useCallback((name: string) => {
    setDeletedName(name);
    navigate("/");
  }, []);
  // Signup is open only on the cloud plan. A self-hosted server shows none.
  const [meta, setMeta] = useState<Meta | "loading">("loading");
  useEffect(() => {
    getMeta()
      .then((loaded) => {
        setLogoLinksHome(loaded.signup !== null);
        setMeta(loaded);
      })
      .catch(() =>
        setMeta({ version: "", billing: false, signup: null, analytics: null, email: true }),
      );
  }, []);
  const address = new URL(at, location.origin);
  const path = address.pathname;
  // A sign-in link can change the account. Wait for the account at its destination.
  useLayoutEffect(() => {
    if (meta !== "loading" && me !== "loading" && path !== "/link") {
      syncAnalytics(meta.analytics, me);
    }
  }, [meta, me, path]);
  const operatorId = me === "loading" ? undefined : (me?.id ?? null);
  useEffect(() => (operatorId == null ? undefined : endSupportChat), [operatorId]);

  const query = address.searchParams;
  if (path === "/link") {
    return <LinkPage purpose={query.get("for") ?? ""} token={query.get("token") ?? ""} />;
  }
  if (accountDeleted) return <AccountDeleted />;
  if (me === "loading" || meta === "loading") {
    // An operator who used the app on this device most likely has it open again. The account
    // pages show the sky and the sea instead, as their card will.
    return rememberedWorkspace() === null || ACCOUNT_PATHS.has(path) ? (
      <SceneLoading />
    ) : (
      <ShellLoading />
    );
  }
  // Before every page, the consent page too: the server refuses all else until the check passes.
  if (me?.twoFactor === "required") {
    return <TwoFactorCheck me={me} onChanged={load} onSignedOut={signedOut} />;
  }
  if (me?.asksTwoFactorAgain === true) return <TwoFactorAgain me={me} onDone={load} />;
  const inviteToken = query.get("token");
  if (path === "/invite" && inviteToken !== null) {
    return <InvitePage token={inviteToken} me={me} />;
  }
  if (path === "/oauth/authorize") {
    if (me !== null) return <ConsentPage request={address.search} me={me} />;
    // After the emailed link, sign-in comes back here with the same request.
    return (
      <SignIn
        emailAvailable={meta.email}
        signup={meta.signup !== null}
        returnTo={`${path}${address.search}`}
        reason={t("consentSignIn", { app: requestingApp(query) })}
      />
    );
  }
  const returnWorkspace = query.get("workspace");
  if (path === "/billing/return" && me !== null && returnWorkspace !== null) {
    return <BillingReturn workspaceId={returnWorkspace} isFirstPayment={query.has("first")} />;
  }
  if (path === "/signup" && meta.signup !== null) {
    if (me === null) return <Signup early={meta.signup === "early"} />;
    // The site's signup buttons lead here, and an operator with a workspace has signed up already.
    // The workspace menu adds another one.
    if (me.workspaces.length > 0 && !query.has("add")) return <OpenApp />;
    return (
      <Onboarding
        largerPlans={meta.largerPlans === true}
        early={meta.signup === "early"}
        me={me}
        onSignedOut={() => navigate("/")}
        onAccountDeleted={accountGone}
      />
    );
  }
  if (me === null) {
    // A link to a page or a conversation, such as Settings > Billing in an email or a Telegram
    // alert's button, opens it after sign-in.
    const returnTo = `${path}${address.search}`;
    return (
      <SignIn
        emailAvailable={meta.email}
        signup={meta.signup !== null}
        {...(returnTo !== "/" && { returnTo })}
      />
    );
  }
  // A notification's link names its workspace, and otherwise the last one in use opens.
  const wanted = query.get("workspace") ?? rememberedWorkspace();
  // With no choice, a workspace that opens before one that waits for payment.
  const opens = (one: Me["workspaces"][number]) => one.active || one.waiting;
  const first =
    me.workspaces.find((one) => one.workspaceId === wanted) ??
    me.workspaces.find(opens) ??
    me.workspaces[0];
  const switchTo = (id: string) => {
    setDeletedName(null);
    // Back returns to the previous workspace, including its conversation and filters.
    const inbox = `/?workspace=${id}`;
    pushAddress(inbox);
    setAt(inbox);
  };
  // On the cloud, an account with no workspace finishes its signup, even after closing the tab.
  if (first === undefined && meta.signup !== null) {
    return (
      <Onboarding
        largerPlans={meta.largerPlans === true}
        early={meta.signup === "early"}
        me={me}
        onSignedOut={signedOut}
        onAccountDeleted={accountGone}
        deletedName={deletedName}
      />
    );
  }
  if (first === undefined) {
    return (
      <AuthPage>
        <p className="note">{t("noWorkspace")}</p>
        <button type="button" className="btn outline" onClick={() => void signOut(signedOut)}>
          {t("signOut")}
        </button>
        {/* With no workspace there is no Profile page, so the account's delete is here. */}
        <DeleteAccount me={me} onDeleted={accountGone} />
      </AuthPage>
    );
  }
  // Resolve a missing or stale workspace once. A later account refresh must not pick up
  // another tab's choice or a Back that is still waiting for the operator to discard edits.
  if (query.get("workspace") !== first.workspaceId) {
    query.set("workspace", first.workspaceId);
    query.delete("conversation");
    setAt(`${path}${address.search}`);
  }
  // The workspace on screen is the one to come back to, also when a link opened it, so that
  // leaving the workspace setup with Cancel returns here. It writes only on a change.
  if (rememberedWorkspace() !== first.workspaceId) rememberWorkspace(first.workspaceId);
  // A workspace that waits for the cloud keeps its dashboard, with a banner.
  if (!opens(first)) {
    return (
      <FinishPayment
        largerPlans={meta.largerPlans === true}
        key={first.workspaceId}
        me={me}
        workspace={first}
        others={me.workspaces.filter(opens)}
        onSwitch={switchTo}
        onSignedOut={signedOut}
        onWorkspaceDeleted={workspaceDeleted}
        onAccountDeleted={accountGone}
      />
    );
  }
  return (
    <Inbox
      // The operator too, so a sign-in as someone else in another tab cannot carry the drafts over.
      key={`${me.id}:${first.workspaceId}`}
      me={me}
      workspaceId={first.workspaceId}
      canCreate={meta.signup !== null}
      emailAvailable={meta.email}
      onSignedOut={load}
      onSwitch={switchTo}
      onAccountChanged={load}
      deletedName={deletedName}
      onWorkspaceDeleted={workspaceDeleted}
      onCloseDeleted={() => setDeletedName(null)}
      onAccountDeleted={accountGone}
    />
  );
}

/**
 * What the operator sees when a screen fails to draw, in place of a blank page. It happens most
 * after a release, when a tab still runs the old app against the new server, so a reload fixes it.
 */
class Crashed extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <AuthPage>
        <h1>{t("crashedTitle")}</h1>
        <p>{t("crashedText")}</p>
        <button type="button" className="btn primary large" onClick={() => location.reload()}>
          {t("reload")}
        </button>
      </AuthPage>
    );
  }
}

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <Scene>
      <Crashed>
        <App />
      </Crashed>
      <Toaster />
      <Tooltips />
    </Scene>,
  );
}
