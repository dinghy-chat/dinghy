/** @jsxImportSource react */
import { type ReactNode, useState } from "react";

import { type Me, type Role, setAway } from "./api.ts";
import { Icon, type IconName } from "./icons.tsx";
import { useBeat } from "./motion.ts";
import { ADD_WORKSPACE_ADDRESS, leave, navigate } from "./nav.ts";
import { leaveDevice } from "./notifications.tsx";
import { Menu, type MenuItem } from "./popup.tsx";
import { THEMES } from "./profile.tsx";
import { Logo } from "./scene.tsx";
import { signOut } from "./session.ts";
import { type SettingsPage, settingsPagesFor } from "./settings.tsx";
import { Keys, NAV } from "./shortcuts.tsx";
import { readStored, store } from "./stored.ts";
import { t } from "./text.ts";
import { setTheme, type Theme, useTheme } from "./theme.ts";
import { toast } from "./toast.tsx";
import { Avatar, DOCS_URL, initials, ROLE_TEXT, reasonText } from "./ui.tsx";
import { WhatsNew } from "./whats-new.tsx";

/** What the panel shows: the Inbox, or a page. */
export type View = "inbox" | "contacts" | "visitors" | "analytics" | "campaigns" | "settings";

/**
 * The workspace's logo, or two letters: "Acme" gives "AC", and "Harbor Labs" gives "HL". The name
 * sits beside it, so the logo needs no text of its own.
 */
export function WorkspaceTile({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  if (logoUrl !== null) return <img className="ws-tile" src={logoUrl} alt="" />;
  const letters = initials(name);
  return (
    <span className="ws-tile" aria-hidden="true">
      {letters.length > 1 ? letters : name.trim().slice(0, 2).toUpperCase()}
    </span>
  );
}

/**
 * The workspace's name at the top of the sidebar. With more than one workspace, or a way to make
 * one, it opens a menu to switch.
 */
function WorkspaceSwitcher({
  me,
  name,
  logoUrl,
  workspaceId,
  canCreate,
  waitingBy,
  botsPaused,
  onBotsPaused,
  onSwitch,
}: {
  me: Me;
  name: string;
  logoUrl: string | null;
  workspaceId: string;
  canCreate: boolean;
  waitingBy: Record<string, number>;
  botsPaused: boolean;
  /** Pauses or resumes every bot. Null for a member. */
  onBotsPaused: ((paused: boolean) => void) | null;
  onSwitch(id: string): void;
}) {
  // The menu switches workspaces, makes one, or pauses the bots.
  const switches = me.workspaces.length > 1 || canCreate;
  if (!switches && onBotsPaused === null) {
    return (
      <div className="workspace">
        <WorkspaceTile name={name} logoUrl={logoUrl} />
        <span className="ws-name" aria-hidden="true">
          {name}
        </span>
      </div>
    );
  }
  const waitingIn = (id: string) => waitingBy[id] ?? 0;
  // Another workspace's chats wait, so the closed button says so with a dot.
  const elsewhere = me.workspaces.some(
    (one) => one.workspaceId !== workspaceId && waitingIn(one.workspaceId) > 0,
  );
  const items: MenuItem[] = (switches ? me.workspaces : []).map((one) => ({
    label: one.name,
    lead: <WorkspaceTile name={one.name} logoUrl={one.logoUrl} />,
    trail: waitingIn(one.workspaceId) > 0 && (
      <span className="ws-waiting" title={t("waitingCount", { count: waitingIn(one.workspaceId) })}>
        {waitingIn(one.workspaceId)}
      </span>
    ),
    checked: one.workspaceId === workspaceId,
    onSelect: () => {
      if (one.workspaceId !== workspaceId) leave(() => onSwitch(one.workspaceId));
    },
  }));
  if (canCreate) {
    items.push({
      label: t("createWorkspace"),
      lead: <Icon name="plusCircle" size={18} />,
      divider: true,
      onSelect: () => navigate(ADD_WORKSPACE_ADDRESS),
    });
  }
  if (onBotsPaused !== null) {
    items.push({
      label: t("botsPauseMenu"),
      lead: <Icon name="prohibit" size={18} />,
      // The label stays, and the switch shows whether the bots are paused.
      switched: botsPaused,
      divider: items.length > 0,
      onSelect: () => onBotsPaused(!botsPaused),
    });
  }
  return (
    <Menu
      label={
        elsewhere
          ? `${t("workspaceMenu", { name })}, ${t("waitingElsewhere")}`
          : t("workspaceMenu", { name })
      }
      items={items}
      buttonClass="workspace"
      side="start"
      className="workspace-menu"
    >
      <WorkspaceTile name={name} logoUrl={logoUrl} />
      <span className="ws-name">{name}</span>
      {elsewhere && <i className="ws-dot" aria-hidden="true" />}
      <Icon name="chevron" size={12} />
    </Menu>
  );
}

/**
 * On Dinghy Cloud: opens the chat with Dinghy's founder. Until this operator clicks it once in this
 * browser, its icon pulses, so people find it.
 */
function ChatWithUs({
  operatorId,
  shown,
  onOpen,
}: {
  operatorId: string;
  /** That chat is on screen, so the button does not call for attention. */
  shown: boolean;
  onOpen(): void;
}) {
  const key = `dinghy.chat-with-us-used.${operatorId}`;
  const [isUsed, setUsed] = useState(() => readStored(key) !== null);
  return (
    <button
      type="button"
      className={isUsed || shown ? "help chat-with-us" : "help chat-with-us pulsing"}
      aria-label={t("chatWithUs")}
      onClick={() => {
        store(key, "1");
        setUsed(true);
        onOpen();
      }}
    >
      <span className="chat-with-us-icon">
        <Icon name="chat" size={20} />
      </span>
      <span className="help-text">{t("chatWithUs")}</span>
    </button>
  );
}

/** Above the operator: the docs, and the keyboard shortcuts. */
function HelpMenu({ onShortcuts }: { onShortcuts(): void }) {
  return (
    <Menu
      label={t("help")}
      buttonClass="help"
      side="start"
      placement="up"
      className="help-menu"
      items={[
        {
          label: t("helpDocs"),
          lead: <Icon name="book" size={18} />,
          trail: (
            <span className="item-external">
              <Icon name="arrowUpRight" size={14} />
            </span>
          ),
          onSelect: () => open(`${DOCS_URL}operator-guide`, "_blank", "noopener,noreferrer"),
        },
        {
          label: t("keysTitle"),
          lead: <Icon name="keyboard" size={18} />,
          shortcut: "?",
          onSelect: onShortcuts,
        },
      ]}
    >
      <Icon name="question" size={20} />
      <span className="help-text">{t("help")}</span>
    </Menu>
  );
}

/** The theme after `theme` in the Settings order, back to the first after the last. */
function nextTheme(theme: Theme): Theme {
  const at = THEMES.findIndex((option) => option.value === theme);
  return THEMES[(at + 1) % THEMES.length]?.value ?? "system";
}

const THEME_ICONS = Object.fromEntries(
  THEMES.map((option) => [option.value, option.icon]),
) as Record<Theme, IconName>;

/**
 * The user menu's theme row: the three choices as icons, the chosen one raised. A click on an icon
 * picks it; the keys choose the row, which steps to the next theme, and read the current one.
 */
function ThemeSwitch({ theme }: { theme: Theme }) {
  const current = THEMES.find((option) => option.value === theme);
  return (
    <span className="theme-switch">
      {current !== undefined && <span className="visually-hidden">{t(current.label)}</span>}
      {THEMES.map((option) => (
        <span
          key={option.value}
          aria-hidden="true"
          title={t(option.label)}
          className={option.value === theme ? "on" : undefined}
          onClick={(event) => {
            event.stopPropagation();
            setTheme(option.value);
          }}
        >
          <Icon name={option.icon} size={15} />
        </span>
      ))}
    </span>
  );
}

/** The operator at the foot of the sidebar, with their status, their profile and sign out. */
function UserMenu({
  me,
  role,
  current,
  onProfile,
  onStatusChanged,
  onGoAway,
  onLeavePresence,
  onSignedOut,
}: {
  me: Me;
  role: Role;
  /** True on the Profile page, which the menu opens, so the menu shows it as the current page. */
  current: boolean;
  onProfile(): void;
  /** The status is in `me`, which loads again. */
  onStatusChanged(): void;
  onGoAway: (() => void) | null;
  /** Stops presence and returns a way to resume it if sign-out fails. */
  onLeavePresence(): Promise<() => void>;
  onSignedOut(): void;
}) {
  const status = t(me.away ? "statusAway" : "statusAvailable");
  const switchStatus =
    !me.away && onGoAway
      ? onGoAway
      : () =>
          void setAway(!me.away).then(onStatusChanged, (error: unknown) =>
            toast(reasonText(error, "statusFailed"), false),
          );
  const endSession = async () => {
    const [resume] = await Promise.all([onLeavePresence(), leaveDevice()]);
    await signOut(onSignedOut, resume);
  };
  const theme = useTheme();
  return (
    <Menu
      label={`${t("userMenu")}, ${status}`}
      buttonClass={current ? "me current" : "me"}
      side="start"
      placement="up"
      className="me-menu"
      items={[
        {
          label: t(me.away ? "setAvailable" : "setAway"),
          lead: <i className={me.away ? "status-dot" : "status-dot away"} />,
          onSelect: switchStatus,
        },
        {
          divider: true,
          label: t("theme"),
          lead: <Icon name={THEME_ICONS[theme]} size={18} />,
          trail: <ThemeSwitch theme={theme} />,
          keepsOpen: true,
          onSelect: () => setTheme(nextTheme(theme)),
        },
        {
          divider: true,
          label: t("pageProfile"),
          lead: <Icon name="user" size={18} />,
          onSelect: onProfile,
        },
        {
          divider: true,
          label: t("signOut"),
          lead: <Icon name="exit" size={18} />,
          onSelect: () => leave(() => void endSession()),
        },
      ]}
    >
      <span className="avatar-wrap">
        <Avatar name={me.name} pictureUrl={me.pictureUrl} />
        <i className={me.away ? "status-dot away" : "status-dot"} title={status} />
      </span>
      <span className="me-text">
        <b>{me.name}</b>
        <small>{t(ROLE_TEXT[role])}</small>
      </span>
      <Icon name="chevron" size={12} />
    </Menu>
  );
}

export function Sidebar({
  me,
  role,
  name,
  logoUrl,
  workspaceId,
  canCreate,
  view,
  isProfile,
  waiting,
  waitingBy,
  liveCount,
  botsPaused,
  onBotsPaused,
  steps,
  welcomeShown,
  onChatWithUs,
  onWaiting,
  onToggleNav,
  onView,
  onShortcuts,
  onSettings,
  onSwitch,
  onStatusChanged,
  onGoAway,
  onLeavePresence,
  onSignedOut,
}: {
  me: Me;
  role: Role;
  name: string;
  logoUrl: string | null;
  workspaceId: string;
  canCreate: boolean;
  view: View;
  /** Settings shows the Profile page, which the user menu opens. */
  isProfile: boolean;
  /** Open conversations that wait for a reply from this operator or from anyone, as unassigned. */
  waiting: number;
  /** The same count in each of the operator's workspaces, by workspace ID. */
  waitingBy: Record<string, number>;
  /** Tabs of the site open now, or null when unknown. */
  liveCount: number | null;
  botsPaused: boolean;
  /** Pauses or resumes every bot. Null for a member. */
  onBotsPaused: ((paused: boolean) => void) | null;
  /** Above the user menu: the Get started steps, while they show. */
  steps: ReactNode;
  /** The chat with Dinghy's founder is on screen. */
  welcomeShown: boolean;
  /** Opens that chat. Null on a self-hosted server, which has none. */
  onChatWithUs: (() => void) | null;
  onWaiting(): void;
  onToggleNav(collapse: boolean): void;
  onView(view: View): void;
  /** Opens the sheet of keyboard shortcuts. */
  onShortcuts(): void;
  onSettings(page: SettingsPage): void;
  onSwitch(id: string): void;
  onStatusChanged(): void;
  onGoAway: (() => void) | null;
  onLeavePresence(): Promise<() => void>;
  onSignedOut(): void;
}) {
  const waitingText = t("waitingCount", { count: waiting });
  const count = useBeat<HTMLButtonElement>(waiting);
  return (
    <aside className="side">
      <div className="brand">
        <Logo />
        {([true, false] as const).map((collapse) => (
          <button
            type="button"
            key={String(collapse)}
            className={`icon-button nav-toggle ${collapse ? "collapse" : "expand"}`}
            aria-label={t(collapse ? "collapseNav" : "expandNav")}
            title={t(collapse ? "collapseNav" : "expandNav")}
            onClick={() => onToggleNav(collapse)}
          >
            <Icon name="sidebar" size={18} />
          </button>
        ))}
      </div>
      {/* The page's heading is the workspace, which the switcher shows. */}
      <h1 className="visually-hidden">{name}</h1>
      <WorkspaceSwitcher
        me={me}
        name={name}
        logoUrl={logoUrl}
        workspaceId={workspaceId}
        canCreate={canCreate}
        waitingBy={waitingBy}
        botsPaused={botsPaused}
        onBotsPaused={onBotsPaused}
        onSwitch={onSwitch}
      />
      <nav className="nav" aria-label={t("mainMenu")}>
        {NAV.map((item) => {
          const counted = item.view === "inbox" && waiting > 0;
          const live = item.view === "visitors" && liveCount !== null && liveCount > 0;
          return (
            <div className="nav-row" key={item.view}>
              <button
                type="button"
                aria-label={t(item.label)}
                aria-current={view === item.view ? "page" : undefined}
                // A description, so the button's name stays "Inbox" while the number changes.
                aria-describedby={counted ? "waiting-count" : live ? "visitor-count" : undefined}
                onClick={() => onView(item.view)}
              >
                <Icon name={item.icon} size={20} />
                <span className="nav-label">{t(item.label)}</span>

                {live && (
                  <span className="count live" title={t("liveCount", { count: liveCount })}>
                    {liveCount}
                  </span>
                )}
                <Keys keys={item.keys} />
              </button>
              {counted && (
                <button
                  ref={count}
                  type="button"
                  className="count"
                  title={waitingText}
                  aria-label={waitingText}
                  onClick={onWaiting}
                >
                  {waiting}
                </button>
              )}
            </div>
          );
        })}
      </nav>
      {liveCount !== null && liveCount > 0 && (
        <span id="visitor-count" className="visually-hidden">
          {t("liveCount", { count: liveCount })}
        </span>
      )}
      {waiting > 0 && (
        <span id="waiting-count" className="visually-hidden">
          {waitingText}
        </span>
      )}
      <WhatsNew
        operatorId={me.id}
        settingsPages={settingsPagesFor(me, role)}
        onOpen={(place) => ("settings" in place ? onSettings(place.settings) : onView(place.view))}
      />
      {onChatWithUs !== null && (
        <ChatWithUs operatorId={me.id} shown={welcomeShown} onOpen={onChatWithUs} />
      )}
      <HelpMenu onShortcuts={onShortcuts} />
      {steps}
      <UserMenu
        me={me}
        role={role}
        current={isProfile}
        onProfile={() => onSettings("profile")}
        onGoAway={onGoAway}
        onStatusChanged={onStatusChanged}
        onLeavePresence={onLeavePresence}
        onSignedOut={onSignedOut}
      />
    </aside>
  );
}
