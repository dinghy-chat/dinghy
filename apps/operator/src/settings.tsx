/** @jsxImportSource react */
import { useEffect } from "react";
import { BillingPage } from "../../../ee/operator/billing.tsx";
import { teamUpgrade } from "../../../ee/operator/plans.tsx";
import type { BillingState, Me, Member, Role, WorkspaceApi } from "./api.ts";
import { AppearancePage } from "./appearance.tsx";
import { ArticlesPage } from "./articles-page.tsx";
import { AutomationsPage } from "./automations-page.tsx";
import { BusinessHoursPage } from "./business-hours.tsx";
import { DevelopersPage } from "./developers.tsx";
import { HistoryPage } from "./history-page.tsx";
import { Icon } from "./icons.tsx";
import { ImportPage } from "./import-page.tsx";
import { InstallPage } from "./install.tsx";
import { LabelsPage } from "./labels-page.tsx";
import { useLoad } from "./load.ts";
import { NotificationsPage } from "./notifications.tsx";
import { ProfilePage } from "./profile.tsx";
import { SavedRepliesPage } from "./saved-replies.tsx";
import { TeamPage, useTeam } from "./team.tsx";
import { type TextId, t } from "./text.ts";
import { AppLink, Loading, Page } from "./ui.tsx";
import { PlanRow, WorkspacePage } from "./workspace.tsx";

const PAGES = [
  "profile",
  "notifications",
  "workspace",
  "billing",
  "team",
  "saved-replies",
  "labels",
  "automations",
  "import",
  "history",
  "appearance",
  "articles",
  "business-hours",
  "install",
  "developers",
] as const;
/** One page of Settings, each at its own address, such as /settings/team. */
export type SettingsPage = (typeof PAGES)[number];

/** The list on the left of Settings, in groups, in this order. */
const GROUPS: { label: TextId; pages: SettingsPage[] }[] = [
  { label: "settingsGroupYou", pages: ["profile", "notifications"] },
  {
    label: "settingsGroupWorkspace",
    pages: [
      "workspace",
      "billing",
      "team",
      "saved-replies",
      "labels",
      "automations",
      "import",
      "history",
    ],
  },
  { label: "settingsGroupWidget", pages: ["appearance", "articles", "business-hours", "install"] },
  { label: "settingsGroupDevelopers", pages: ["developers"] },
];

export const PAGE_TEXT: Record<SettingsPage, TextId> = {
  profile: "pageProfile",
  notifications: "pageNotifications",
  workspace: "pageWorkspace",
  billing: "pageBilling",
  team: "pageTeam",
  "saved-replies": "pageSavedReplies",
  labels: "pageLabels",
  automations: "pageAutomations",
  import: "pageImport",
  history: "pageHistory",
  appearance: "pageAppearance",
  articles: "pageArticles",
  "business-hours": "pageBusinessHours",
  install: "pageInstall",
  developers: "pageDevelopers",
};

/** The pages that read the workspace's settings: its usage, its delete's counts or its code. */
const SETTINGS_READERS: readonly SettingsPage[] = ["workspace", "billing", "team", "install"];

/** A member reads the team and the widget, changes their own settings, and the saved replies. */
const MEMBER_PAGES: readonly SettingsPage[] = [
  "profile",
  "notifications",
  "team",
  "saved-replies",
  "appearance",
];

const isSettingsPage = (value: string): value is SettingsPage =>
  PAGES.some((page) => page === value);

/**
 * The pages an operator can open. Only an owner reads the history, and only an owner pays, on a
 * server that takes payments.
 */
export const settingsPagesFor = (me: Me, role: Role): readonly SettingsPage[] =>
  role === "member"
    ? MEMBER_PAGES
    : PAGES.filter((page) => {
        if (page === "billing") return me.billing && role === "owner";
        return page !== "history" || role === "owner";
      });

/**
 * The address of a page, or of the list alone, which is what a phone shows first. It names the
 * workspace, so a copied link or a bookmark opens the same one.
 */
export const settingsAddress = (page: SettingsPage | null, workspaceId: string) =>
  `${page === null ? "/settings" : `/settings/${page}`}?workspace=${workspaceId}`;

/** The page in the address: undefined outside Settings, and null for the list or an unknown page. */
export function settingsInAddress(): SettingsPage | null | undefined {
  const [first, second, ...rest] = location.pathname.split("/").filter((part) => part !== "");
  if (first !== "settings") return undefined;
  return second !== undefined && rest.length === 0 && isSettingsPage(second) ? second : null;
}

/** The grouped list. Each page is a link, so it opens in a new tab too. */
function SettingsNav({
  pages,
  current,
  workspaceId,
  onPick,
}: {
  pages: readonly SettingsPage[];
  workspaceId: string;
  current: SettingsPage;
  onPick(page: SettingsPage): void;
}) {
  return (
    <nav className="settings-nav" aria-labelledby="settings-title">
      <h2 id="settings-title">{t("settings")}</h2>
      {GROUPS.map((group) => {
        const shown = group.pages.filter((page) => pages.includes(page));
        if (shown.length === 0) return null;
        return (
          <div key={group.label} className="settings-group">
            <h3 id={`settings-${group.label}`}>{t(group.label)}</h3>
            <ul aria-labelledby={`settings-${group.label}`}>
              {shown.map((page) => (
                <li key={page}>
                  <AppLink
                    className="settings-link"
                    href={settingsAddress(page, workspaceId)}
                    current={page === current}
                    onOpen={() => onPick(page)}
                  >
                    {t(PAGE_TEXT[page])}
                    <span className="settings-arrow">
                      <Icon name="chevronRight" size={14} />
                    </span>
                  </AppLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/**
 * Settings: the grouped list, and the open page beside it. A phone shows one at a time: the list
 * first, then the page with a way back to the list.
 */
export function Settings({
  api,
  me,
  role,
  members,
  onMembersChanged,
  workspaceId,
  workspaceName,
  logoUrl,
  billing,
  waiting,
  botsPaused,
  botsPausedBy,
  onBotsPaused,
  emailAvailable,
  page,
  onPage,
  onLeft,
  onWorkspaceDeleted,
  onProfileChanged,
  onAccountDeleted,
}: {
  api: WorkspaceApi;
  me: Me;
  role: Role;
  /** The team, which the inbox keeps too. */
  members: Member[];
  onMembersChanged(): void;
  workspaceId: string;
  workspaceName: string;
  logoUrl: string | null;
  /** The owner's billing state on the cloud plan, and null otherwise. */
  billing: BillingState | null;
  /** The workspace waits for the cloud to open, so its widget is off. */
  waiting: boolean;
  botsPaused: boolean;
  /** Who paused the bots, or null. */
  botsPausedBy: string | null;
  /** Pauses or resumes every bot. Null for a member. */
  onBotsPaused: ((paused: boolean) => void) | null;
  /** The server sends email, so invites and the account's delete go by email. */
  emailAvailable: boolean;
  /** The page in the address. Null shows the list on a phone, and the first page beside it. */
  page: SettingsPage | null;
  onPage(page: SettingsPage | null): void;
  onLeft(): void;
  onWorkspaceDeleted(name: string): void;
  /** The operator's name or picture changed. */
  onProfileChanged(): void;
  onAccountDeleted(): void;
}) {
  const team = useTeam(api, role, members, onMembersChanged);
  const pages = settingsPagesFor(me, role);
  const hasBilling = pages.includes("billing");
  const current = page !== null && pages.includes(page) ? page : null;
  const shown = current ?? "profile";
  // A member can change their availability between visits to Team.
  useEffect(() => {
    if (shown === "team") onMembersChanged();
  }, [shown, onMembersChanged]);
  // Owners and admins read them, and only on a page that shows them.
  const readsSettings = role !== "member" && SETTINGS_READERS.includes(shown);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a plan change refreshes the displayed price and limits.
  const settings = useLoad(
    () => (readsSettings ? api.settings() : null),
    [api, readsSettings, billing?.plan ?? "cloud"],
  );
  // Visitor replies use the notification service, which can be off even with sign-in mail.
  const showsAvailability = shown === "appearance" || shown === "business-hours";
  const alerts = useLoad(() => (showsAvailability ? api.alerts() : null), [api, showsAvailability]);
  const counted = settings.data?.usage ?? null;
  // The plan's limit counts pending invites as operators, so the bar and the line count them too.
  const usage =
    counted === null
      ? null
      : {
          ...counted,
          operators: { ...counted.operators, used: counted.operators.used + team.invites.length },
        };

  const pageView = () => {
    switch (shown) {
      case "profile":
        return (
          <ProfilePage me={me} onChanged={onProfileChanged} onAccountDeleted={onAccountDeleted} />
        );
      case "notifications":
        return <NotificationsPage api={api} canManageWorkspace={role !== "member"} />;
      case "workspace":
        return (
          <WorkspacePage
            api={api}
            isOwner={role === "owner"}
            name={workspaceName}
            logoUrl={logoUrl}
            endsSubscription={billing !== null && billing.state !== "free"}
            deletion={settings.data?.deletion ?? null}
            usage={hasBilling ? null : usage}
            team={team}
            onDeleted={() => onWorkspaceDeleted(workspaceName)}
          />
        );
      case "billing":
        return (
          <BillingPage
            api={api}
            workspaceId={workspaceId}
            inboxBilling={billing}
            usage={usage !== null && <PlanRow usage={usage} workspaceId={workspaceId} />}
          />
        );
      case "team":
        return (
          <TeamPage
            upgrade={
              billing?.state === "active" &&
              billing.plan &&
              usage &&
              usage.operators.used >= usage.operators.limit
                ? teamUpgrade(usage.operators.used)
                : null
            }
            api={api}
            me={me}
            role={role}
            team={team}
            usage={usage}
            emailAvailable={emailAvailable}
            workspaceName={workspaceName}
            onLeft={onLeft}
          />
        );
      case "saved-replies":
        return <SavedRepliesPage api={api} />;
      case "labels":
        return <LabelsPage api={api} />;
      case "automations":
        return <AutomationsPage api={api} />;
      case "history":
        return <HistoryPage api={api} />;
      case "articles":
        return <ArticlesPage api={api} />;
      case "import":
        return (
          <ImportPage api={api} role={role} members={members} emailAvailable={emailAvailable} />
        );
      case "appearance":
        return (
          <AppearancePage
            emailAvailable={alerts.data?.emailAvailable === true}
            emailReplies={
              alerts.data?.emailAvailable === true && alerts.data.replyEmailDelayMinutes !== 0
            }
            api={api}
            me={me}
            workspaceId={workspaceId}
            canEdit={role !== "member"}
            onOpenWorkspace={() => onPage("workspace")}
          />
        );
      case "business-hours":
        return (
          <BusinessHoursPage api={api} emailAvailable={alerts.data?.emailAvailable === true} />
        );
      case "install":
        return settings.data === null ? (
          <Page title={t("pageInstall")}>
            <Loading failure={settings.failure} />
          </Page>
        ) : (
          <InstallPage
            api={api}
            settings={settings.data}
            workspaceName={workspaceName}
            waiting={waiting}
            onSaved={settings.setData}
          />
        );
      case "developers":
        return (
          <DevelopersPage
            api={api}
            botsPaused={botsPaused}
            botsPausedBy={botsPausedBy}
            onBotsPaused={onBotsPaused}
          />
        );
    }
  };

  return (
    <div className={current === null ? "settings listing" : "settings"}>
      <SettingsNav pages={pages} current={shown} workspaceId={workspaceId} onPick={onPage} />
      <div className="settings-pane">
        <button type="button" className="text-button settings-back" onClick={() => onPage(null)}>
          <Icon name="back" size={14} />
          {t("back")}
        </button>
        {/* A new page starts at its top, and its dialogs and forms start fresh. */}
        <div className="settings-page" key={shown}>
          {pageView()}
        </div>
      </div>
    </div>
  );
}
