/** @jsxImportSource react */
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { REPLY_EMAIL_DELAYS_MINUTES } from "../../../packages/widget/src/shared.ts";
import {
  type AlertChange,
  type AlertScope,
  cancelTelegramPairing,
  connectTelegram,
  deleteDevice,
  disconnectTelegram,
  getTelegram,
  saveDevice,
  type TelegramPairing,
  type TelegramStatus,
  testPush,
  testTelegram,
  type WorkspaceApi,
} from "./api.ts";
import { Icon } from "./icons.tsx";
import { type Loaded, useLoad } from "./load.ts";
import { navigate } from "./nav.ts";
import { Select } from "./popup.tsx";
import { previewSound, setSoundOn, soundOn } from "./sound.ts";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { DocLink, ErrorNote, failureText, Loading, Modal, Page, reasonText } from "./ui.tsx";

const TELEGRAM_POLL_MS = 2000;

const CHANNELS = {
  sound: { title: "soundTitle", scope: "scopeBrowser", help: "soundHelp" },
  browser: {
    title: "pushThisDevice",
    scope: "scopeBrowser",
    help: "pushHelp",
    action: "pushOn",
    missing: "pushMissing",
    setup: "pushSetup",
    guide: "self-hosting#install-it-by-hand",
  },
  telegram: {
    title: "telegramTitle",
    scope: "scopeAll",
    help: "telegramHelp",
    action: "telegramConnect",
    missing: "telegramMissing",
    setup: "telegramSetup",
    guide: "self-hosting#telegram-alerts",
  },
  tips: { title: "extraTips", scope: "scopeWorkspace", help: "extraTipsHelp" },
  scope: { title: "alertScope", scope: "scopeWorkspace", help: "alertScopeHelp" },
  away: { title: "alertPauseAway", scope: "scopeWorkspace", help: "alertPauseAwayHelp" },
  visitor: {
    title: "visitorEmails",
    scope: "visitorEmailScope",
    help: "visitorEmailHelp",
  },
  email: {
    title: "email",
    scope: "scopeWorkspace",
    help: "emailAlertsHelp",
    action: "emailEnable",
    missing: "emailMissing",
    setup: "emailSetup",
    guide: "self-hosting#settings",
  },
} as const satisfies Record<
  string,
  {
    title: TextId;
    scope: TextId;
    help: TextId;
    action?: TextId;
    missing?: TextId;
    setup?: TextId;
    guide?: string;
  }
>;

type Channel = keyof typeof CHANNELS;

const SCOPE_CHOICES: { value: AlertScope; label: string }[] = [
  { value: "all", label: t("alertScopeAll") },
  { value: "mine", label: t("alertScopeMine") },
  { value: "mentions", label: t("alertScopeMentions") },
];

/** The channels that show one of the app's icons. The others have a drawing of their own. */
const CHANNEL_ICONS: Partial<Record<Channel, Parameters<typeof Icon>[0]["name"]>> = {
  browser: "monitor",
  email: "envelope",
  tips: "envelope",
  visitor: "envelope",
  scope: "inbox",
  away: "moon",
};

function ChannelIcon({ channel }: { channel: Channel }) {
  const icon = CHANNEL_ICONS[channel];
  return (
    <span className={`notification-icon ${channel}`}>
      {icon !== undefined ? (
        <Icon name={icon} size={23} />
      ) : (
        <svg
          width="23"
          height="23"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {channel === "sound" ? (
            <path d="M3 9h4l5-4v14l-5-4H3z M16 9a4.5 4.5 0 0 1 0 6 M19 6a8.6 8.6 0 0 1 0 12" />
          ) : (
            <path d="m2 11 19-8-4 18-7-6 6-7-9 5z M10 15l-1 4 3.5-2" />
          )}
        </svg>
      )}
    </span>
  );
}

function ChannelRow({
  channel,
  children,
  failure,
  description,
}: {
  channel: Channel;
  children?: ReactNode;
  failure?: TextId | null;
  description?: ReactNode;
}) {
  const { title, scope, help } = CHANNELS[channel];
  return (
    <section className="notification-row" aria-label={t(title)}>
      <ChannelIcon channel={channel} />
      <div className="notification-info">
        <h3 className="notification-title">
          {t(title)} <span className="notification-scope">{t(scope)}</span>
        </h3>
        <p>{description ?? t(help)}</p>
      </div>
      {children && <div className="notification-actions">{children}</div>}
      <ErrorNote text={failure ?? null} />
    </section>
  );
}

function SetupRow({
  channel,
  browserIssue,
}: {
  channel: "browser" | "telegram" | "email";
  browserIssue?: "pushDenied" | "pushUnsupported";
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const statusId = useId();
  const { title, scope, action, missing, setup, guide } = CHANNELS[channel];
  const status =
    browserIssue === "pushDenied" ? "pushBlocked" : browserIssue ? "pushUnavailable" : missing;
  return (
    <>
      <button
        type="button"
        className="notification-row notification-trigger"
        aria-haspopup="dialog"
        aria-label={t(action)}
        aria-describedby={statusId}
        onClick={() => setOpen(true)}
      >
        <ChannelIcon channel={channel} />
        <span className="notification-info">
          <span className="notification-title">
            <span>{t(title)}</span> <span className="notification-scope">{t(scope)}</span>
          </span>
          <span className="notification-reason" id={statusId}>
            {t(status)}
          </span>
        </span>
        <span className="pill small">
          {t(action)} <Icon name="chevronRight" size={15} />
        </span>
      </button>
      {open && (
        <Modal labelledBy={titleId} onClose={() => setOpen(false)}>
          {(close) => (
            <div className="dialog-body notification-setup">
              <div className="notification-setup-title">
                <ChannelIcon channel={channel} />
                <h2 id={titleId}>{t(title)}</h2>
              </div>
              <p>{t(browserIssue ?? setup)}</p>
              <div className="dialog-actions">
                <DocLink
                  path={browserIssue ? "troubleshooting#alerts" : guide}
                  text={browserIssue ? "pushDocsLink" : "notificationsGuide"}
                />
                <button type="button" className="pill dark" data-autofocus onClick={close}>
                  {t("close")}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

function SoundRow({ sound, onChange }: { sound: boolean; onChange: (value: boolean) => void }) {
  const [failure, setFailure] = useState<TextId | null>(null);
  const { isBusy, run } = useOneAtATime();
  const preview = async () => {
    setFailure(null);
    try {
      await previewSound();
      const chimeDurationMs = 650;
      await new Promise((resolve) => setTimeout(resolve, chimeDurationMs));
    } catch {
      setFailure("soundPreviewFailed");
    }
  };
  return (
    <ChannelRow channel="sound" failure={failure}>
      <button
        type="button"
        className="pill small"
        disabled={isBusy}
        onClick={() => void run(preview)}
      >
        <Icon name="play" size={16} />
        {t("soundPreview")}
      </button>
      <label className="check">
        <input
          aria-label={t("soundToggle")}
          type="checkbox"
          checked={sound}
          onChange={(event) => {
            setSoundOn(event.target.checked);
            onChange(event.target.checked);
          }}
        />
      </label>
    </ChannelRow>
  );
}

const pushSupported = () =>
  "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;

async function currentDevice(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * Opens the conversation of a clicked notification, which the service worker sends to the open
 * app. A window that the click started asks for it too: on an iPhone it can start on its home page.
 */
export function followNotificationClicks() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
    const url: unknown = event.data?.type === "dinghy:open" ? event.data.url : null;
    // A window that the click started on the right address is already there.
    if (typeof url !== "string" || (event.data.started === true && url === location.href)) return;
    if (new URL(url, location.origin).origin === location.origin) navigate(url);
  });
  void navigator.serviceWorker.ready.then((registration) =>
    registration.active?.postMessage({ type: "dinghy:ready" }),
  );
}

/** Stops this browser's alerts before sign-out, because the next person here may be someone else. */
export async function leaveDevice(): Promise<void> {
  const device = await currentDevice().catch(() => null);
  if (device === null) return;
  await deleteDevice(device.endpoint).catch(() => {});
  await device.unsubscribe().catch(() => {});
}

// Only show a local subscription as active once the server accepts it. The push service can
// drop a device and the browser can replace it between visits.
export async function syncDevice() {
  const device = await currentDevice();
  if (device !== null) await saveDevice(device.toJSON());
  return device;
}

export function useDeviceSync() {
  useEffect(() => {
    void syncDevice().catch(() => {});
  }, []);
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const binary = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Chromium can report denied on Notification even when its permissions service grants access. */
function usePushPermission() {
  const [permission, setPermission] = useState<PermissionState | null>(null);
  useEffect(() => {
    if (!pushSupported() || !navigator.permissions?.query) return;
    const controller = new AbortController();
    void navigator.permissions
      .query({ name: "notifications" })
      .then((status) => {
        if (controller.signal.aborted) return;
        const sync = () => setPermission(status.state);
        sync();
        status.addEventListener("change", sync, { signal: controller.signal });
      })
      .catch(() => {
        /* Some browsers support push but not this permission query. */
      });
    return () => controller.abort();
  }, []);
  return permission ?? (pushSupported() ? Notification.permission : "denied");
}

/** Browser notifications on this device, for every workspace: turn them on, test them, or off. */
function PushRow({
  pushKey,
  device,
  permission,
}: {
  pushKey: string;
  permission: PermissionState | "default";
  device: Loaded<PushSubscription | null>;
}) {
  const [note, setNote] = useState<TextId | null>(null);

  const { isBusy, run } = useOneAtATime();
  const sendTest = async () => {
    setNote(null);
    const result = await testPush().catch(() => null);
    if (result !== null && result.sent > 0) toast("pushTestSent");
    else setNote("pushTestFailed");
  };

  const turnOn = async () => {
    setNote(null);
    try {
      if ((await Notification.requestPermission()) !== "granted") {
        setNote("pushDenied");
        return;
      }
      await navigator.serviceWorker.register("/sw.js");
      const registration = await navigator.serviceWorker.ready;
      const created = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeKey(pushKey),
      });
      await saveDevice(created.toJSON());
      device.setData(created);
      await sendTest();
    } catch {
      setNote("pushFailed");
    }
  };

  const turnOff = async () => {
    setNote(null);
    await leaveDevice();
    device.setData(null);
  };

  if (!pushSupported()) return <SetupRow channel="browser" browserIssue="pushUnsupported" />;
  if (permission === "denied") return <SetupRow channel="browser" browserIssue="pushDenied" />;
  return (
    <ChannelRow
      channel="browser"
      failure={note ?? (device.failure && !device.data ? "pushFailed" : null)}
    >
      {device.data === null ? (
        <button
          type="button"
          className="pill dark small"
          disabled={isBusy}
          onClick={() => void run(turnOn)}
        >
          {t("pushOn")}
        </button>
      ) : (
        <>
          <button
            type="button"
            className="pill small"
            disabled={isBusy}
            onClick={() => void run(sendTest)}
          >
            {t("pushTest")}
          </button>
          <button
            type="button"
            className="pill small"
            disabled={isBusy}
            onClick={() => void run(turnOff)}
          >
            {t("pushOff")}
          </button>
        </>
      )}
    </ChannelRow>
  );
}

/** Runs one action at a time, so no answer can overtake another. */
function useOneAtATime() {
  const [isBusy, setBusy] = useState(false);
  const busy = useRef(false);
  const run = useCallback(async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      busy.current = false;
      setBusy(false);
    }
  }, []);
  return { isBusy, run };
}

/** Asks the server until the chat shows up or the link expires. `pairing` null stops asking. */
function useChatWait(
  pairing: TelegramPairing | null,
  onConnected: (status: TelegramStatus) => void,
  onExpired: () => void,
) {
  useEffect(() => {
    if (pairing === null) return;
    let isWaiting = true;
    const check = async () => {
      if (Date.now() >= Date.parse(pairing.expiresAt)) {
        onExpired();
        return;
      }
      const next = await getTelegram().catch(() => null);
      if (isWaiting && next !== null && next.chat !== null) onConnected(next);
    };
    const timer = setInterval(() => void check(), TELEGRAM_POLL_MS);
    return () => {
      isWaiting = false;
      clearInterval(timer);
    };
  }, [pairing, onConnected, onExpired]);
}

/** Alerts in the operator's own Telegram chat, for every workspace: connect it, test it, or not. */
function TelegramRow({ status }: { status: Loaded<TelegramStatus> }) {
  const [pairing, setPairing] = useState<TelegramPairing | null>(null);
  const [note, setNote] = useState<TextId | null>(null);
  const { setData } = status;
  const { isBusy, run } = useOneAtATime();
  const act = (action: () => Promise<void>) =>
    run(async () => {
      setNote(null);
      await action();
    });
  const reloadStatus = async () => {
    const next = await getTelegram().catch(() => null);
    if (next !== null) setData(next);
  };
  const onConnected = useCallback(
    (next: TelegramStatus) => {
      setData(next);
      setPairing(null);
    },
    [setData],
  );
  const onExpired = useCallback(() => {
    setPairing(null);
    setNote("telegramExpired");
  }, []);
  useChatWait(isBusy ? null : pairing, onConnected, onExpired);

  // A browser opens a tab only during the click, so the tab opens now and gets its link later.
  // If the browser blocks it, the Open Telegram button still opens the link.
  const connect = () => {
    const tab = window.open("", "_blank");
    return act(async () => {
      try {
        const next = await connectTelegram();
        setPairing(next);
        if (tab !== null) {
          tab.opener = null;
          tab.location.href = next.url;
        }
      } catch {
        tab?.close();
        setNote("telegramFailed");
      }
    });
  };

  const sendTest = () =>
    act(async () => {
      try {
        if ((await testTelegram()).sent > 0) {
          toast("telegramTestSent");
          return;
        }
        setNote("telegramTestFailed");
      } catch (error) {
        setNote(reasonText(error, "telegramTestFailed"));
      }
      await reloadStatus();
    });

  const cancel = () =>
    act(async () => {
      try {
        await cancelTelegramPairing();
      } catch {
        setNote("actionFailed");
        return;
      }
      setPairing(null);
      await reloadStatus();
    });

  const disconnect = () =>
    act(async () => {
      try {
        await disconnectTelegram();
        setData({ chat: null });
      } catch (error) {
        setNote(reasonText(error, "actionFailed"));
      }
    });

  const chat = status.data?.chat ?? null;
  const description = chat ? (
    t("telegramConnected", { name: chat.name })
  ) : pairing ? (
    <>
      <strong role="status">{t("telegramWaiting")}</strong> {t("telegramWaitingHint")}
    </>
  ) : null;
  return (
    <ChannelRow channel="telegram" description={description} failure={note ?? status.failure}>
      {status.data === null ? null : chat !== null ? (
        <>
          <button
            type="button"
            className="pill small"
            disabled={isBusy}
            onClick={() => void sendTest()}
          >
            {t("pushTest")}
          </button>
          <button
            type="button"
            className="pill small"
            disabled={isBusy}
            onClick={() => void disconnect()}
          >
            {t("telegramDisconnect")}
          </button>
        </>
      ) : pairing !== null ? (
        <>
          <a
            className="pill dark small"
            href={pairing.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("telegramOpen")}
          </a>
          <button
            type="button"
            className="pill small"
            disabled={isBusy}
            onClick={() => void cancel()}
          >
            {t("cancel")}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="pill dark small"
          disabled={isBusy}
          onClick={() => void connect()}
        >
          {t("telegramConnect")}
        </button>
      )}
    </ChannelRow>
  );
}

type SavedChannel = "tips" | "email" | "scope" | "away" | "visitor";

function channelOf(change: AlertChange): SavedChannel {
  if ("productUpdates" in change) return "tips";
  if ("email" in change) return "email";
  if ("scope" in change) return "scope";
  return "pauseAway" in change ? "away" : "visitor";
}

export function NotificationsPage({
  api,
  canManageWorkspace,
}: {
  api: WorkspaceApi;
  canManageWorkspace: boolean;
}) {
  const alerts = useLoad(() => api.alerts(), [api]);
  const [failure, setFailure] = useState<{ channel: SavedChannel; text: TextId } | null>(null);
  const [sound, setSound] = useState(soundOn);
  const { isBusy, run } = useOneAtATime();

  const save = (change: AlertChange) =>
    run(async () => {
      setFailure(null);
      try {
        alerts.setData(await api.setAlerts(change));
      } catch (error) {
        setFailure({
          channel: channelOf(change),
          text: failureText(error, {}, "actionFailed"),
        });
      }
    });

  const settings = alerts.data;
  const device = useLoad(syncDevice, []);
  const telegram = useLoad(
    () => (settings?.telegramAvailable ? getTelegram() : null),
    [settings?.telegramAvailable],
  );
  const permission = usePushPermission();
  const channels = [];
  if (sound) channels.push(t("soundTitle"));
  if (settings?.pushKey && device.data && permission === "granted")
    channels.push(t("pushThisDevice"));
  if (settings?.telegramAvailable && telegram.data?.chat) channels.push(t("telegramTitle"));
  if (settings?.emailAvailable && settings.email) channels.push(t("email"));
  return (
    <Page
      title={t("pageNotifications")}
      context={t("notificationsContext")}
      actions={
        settings && (
          <span
            aria-live="polite"
            className="notification-summary"
            data-active={channels.length > 0}
          >
            {channels.length ? (
              <>
                <span className="notification-summary-full">
                  {t("alertSummary", { channels: channels.join(", ") })}
                </span>
                <span className="notification-summary-short">
                  {t("alertsCount", { count: channels.length })}
                </span>
              </>
            ) : (
              t("alertNone")
            )}
          </span>
        )
      }
    >
      {settings === null ? (
        <Loading failure={alerts.failure} />
      ) : (
        <div className="notification-settings">
          <div className="notification-channels">
            <SoundRow sound={sound} onChange={setSound} />
            {settings.pushKey === null ? (
              <SetupRow channel="browser" />
            ) : (
              <PushRow pushKey={settings.pushKey} device={device} permission={permission} />
            )}
            {settings.telegramAvailable ? (
              <TelegramRow status={telegram} />
            ) : (
              <SetupRow channel="telegram" />
            )}
            {settings.emailAvailable ? (
              <ChannelRow
                channel="email"
                failure={failure?.channel === "email" ? failure.text : null}
              >
                <label className="check">
                  <input
                    aria-label={t("emailAlerts")}
                    type="checkbox"
                    disabled={isBusy}
                    checked={settings.email}
                    onChange={(event) => void save({ email: event.target.checked })}
                  />
                </label>
              </ChannelRow>
            ) : (
              <SetupRow channel="email" />
            )}
          </div>
          <div className="notification-channels">
            <ChannelRow
              channel="scope"
              failure={failure?.channel === "scope" ? failure.text : null}
            >
              <Select
                label={t("alertScope")}
                side="end"
                disabled={isBusy}
                value={settings.scope}
                choices={SCOPE_CHOICES}
                onChange={(scope) => void save({ scope })}
              />
            </ChannelRow>
            <ChannelRow channel="away" failure={failure?.channel === "away" ? failure.text : null}>
              <label className="check">
                <input
                  aria-label={t("alertPauseAway")}
                  type="checkbox"
                  disabled={isBusy}
                  checked={settings.pauseAway}
                  onChange={(event) => void save({ pauseAway: event.target.checked })}
                />
              </label>
            </ChannelRow>
          </div>
          {settings.productUpdates !== undefined && (
            <div className="notification-channels">
              <ChannelRow
                channel="tips"
                failure={failure?.channel === "tips" ? failure.text : null}
              >
                <label className="check">
                  <input
                    aria-label={t("extraTips")}
                    type="checkbox"
                    checked={settings.productUpdates}
                    disabled={isBusy}
                    onChange={(event) => void save({ productUpdates: event.target.checked })}
                  />
                </label>
              </ChannelRow>
            </div>
          )}
          {canManageWorkspace && settings.emailAvailable && (
            <div className="notification-channels">
              <ChannelRow
                channel="visitor"
                failure={failure?.channel === "visitor" ? failure.text : null}
              >
                <Select
                  label={t("visitorEmailDelay")}
                  side="end"
                  disabled={isBusy}
                  value={String(settings.replyEmailDelayMinutes)}
                  choices={REPLY_EMAIL_DELAYS_MINUTES.map((minutes) => ({
                    value: String(minutes),
                    label:
                      minutes === 0
                        ? t("visitorEmailNever")
                        : minutes === 1
                          ? t("visitorEmailMinute")
                          : t("visitorEmailMinutes", { minutes }),
                  }))}
                  onChange={(value) => {
                    const minutes = REPLY_EMAIL_DELAYS_MINUTES.find(
                      (delay) => String(delay) === value,
                    );
                    if (minutes !== undefined) void save({ replyEmailDelayMinutes: minutes });
                  }}
                />
              </ChannelRow>
            </div>
          )}
          <DocLink path="operator-guide#get-alerts" text="notificationsDocsLink" />
        </div>
      )}
    </Page>
  );
}
