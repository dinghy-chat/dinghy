/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import {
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
import { useLoad } from "./load.ts";
import { navigate } from "./nav.ts";
import { setSoundOn, soundOn } from "./sound.ts";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, failureText, Loading, Page, PageRow } from "./ui.tsx";

const TELEGRAM_POLL_MS = 2000;

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window;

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

// The server deletes a subscription that its push service dropped, and a browser can replace one.
export function useDeviceSync() {
  useEffect(() => {
    void currentDevice()
      .then((device) => (device === null ? undefined : saveDevice(device.toJSON())))
      .catch(() => {});
  }, []);
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const binary = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Browser notifications on this device, for every workspace: turn them on, test them, or off. */
function PushRow({ pushKey }: { pushKey: string | null }) {
  const device = useLoad(() => currentDevice(), []);
  const [note, setNote] = useState<TextId | null>(null);

  const sendTest = async () => {
    setNote(null);
    const result = await testPush().catch(() => null);
    if (result !== null && result.sent > 0) toast("pushTestSent");
    else setNote("pushTestFailed");
  };

  const turnOn = async (key: string) => {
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
        applicationServerKey: decodeKey(key),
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

  return (
    <PageRow
      title={t("pushThisDevice")}
      help={`${t("pushHelp")} ${t("pushNote")}`}
      docs={[{ path: "troubleshooting#alerts", text: "pushDocsLink" }]}
    >
      {pushKey === null ? (
        <p className="note">{t("pushNoKeys")}</p>
      ) : !pushSupported() ? (
        <p className="note">{t("pushUnsupported")}</p>
      ) : device.data === null ? (
        // A browser that cannot tell shows the button to turn alerts on.
        <button type="button" className="pill dark" onClick={() => void turnOn(pushKey)}>
          {t("pushOn")}
        </button>
      ) : (
        <div className="actions">
          <button type="button" className="pill dark" onClick={() => void sendTest()}>
            {t("pushTest")}
          </button>
          <button type="button" className="pill" onClick={() => void turnOff()}>
            {t("pushOff")}
          </button>
        </div>
      )}
      <ErrorNote text={note} />
    </PageRow>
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
function TelegramRow() {
  const status = useLoad(() => getTelegram(), []);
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
      const result = await testTelegram().catch(() => null);
      if (result !== null && result.sent > 0) {
        toast("telegramTestSent");
        return;
      }
      setNote("telegramTestFailed");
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
      } catch {
        setNote("actionFailed");
      }
    });

  const chat = status.data?.chat ?? null;
  return (
    <PageRow title={t("telegramTitle")} help={t("telegramHelp")}>
      {status.data === null ? null : chat !== null ? (
        <>
          <p className="note">{t("telegramConnected", { name: chat.name })}</p>
          <div className="actions">
            <button
              type="button"
              className="pill dark"
              disabled={isBusy}
              onClick={() => void sendTest()}
            >
              {t("pushTest")}
            </button>
            <button
              type="button"
              className="pill"
              disabled={isBusy}
              onClick={() => void disconnect()}
            >
              {t("telegramDisconnect")}
            </button>
          </div>
        </>
      ) : pairing !== null ? (
        <>
          <p className="note" role="status">
            {t("telegramWaiting")}
          </p>
          <p className="hint">{t("telegramWaitingHint")}</p>
          <div className="actions">
            <a className="pill dark" href={pairing.url} target="_blank" rel="noopener noreferrer">
              {t("telegramOpen")}
            </a>
            <button type="button" className="pill" disabled={isBusy} onClick={() => void cancel()}>
              {t("cancel")}
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="pill dark"
          disabled={isBusy}
          onClick={() => void connect()}
        >
          {t("telegramConnect")}
        </button>
      )}
      <ErrorNote text={note ?? status.failure} />
    </PageRow>
  );
}

/** Notifications: browser notifications for every workspace, email for this one, and sound. */
export function NotificationsPage({ api }: { api: WorkspaceApi }) {
  const alerts = useLoad(() => api.alerts(), [api]);
  const [failure, setFailure] = useState<TextId | null>(null);
  const [sound, setSound] = useState(soundOn);

  const setEmail = async (email: boolean) => {
    setFailure(null);
    try {
      alerts.setData(await api.setAlerts({ email }));
    } catch (error) {
      setFailure(failureText(error, {}, "actionFailed"));
    }
  };

  const settings = alerts.data;
  return (
    <Page title={t("pageNotifications")} context={t("notificationsContext")}>
      {settings === null ? (
        <Loading failure={alerts.failure} />
      ) : (
        <>
          <PushRow pushKey={settings.pushKey} />
          {settings.telegramAvailable && <TelegramRow />}
          <PageRow
            title={t("email")}
            help={t(settings.emailAvailable ? "emailAlertsHelp" : "emailUnavailable")}
            docs={
              settings.emailAvailable
                ? []
                : [{ path: "self-hosting#settings", text: "emailDocsLink" }]
            }
          >
            {settings.emailAvailable && (
              <label className="check">
                {t("emailAlerts")}
                <input
                  type="checkbox"
                  checked={settings.email}
                  onChange={(event) => void setEmail(event.target.checked)}
                />
              </label>
            )}
            <ErrorNote text={failure} />
          </PageRow>
          <PageRow
            title={t("soundTitle")}
            help={t("soundHelp")}
            docs={[{ path: "operator-guide#get-alerts", text: "notificationsDocsLink" }]}
          >
            <label className="check">
              {t("soundToggle")}
              <input
                type="checkbox"
                checked={sound}
                onChange={(event) => {
                  setSoundOn(event.target.checked);
                  setSound(event.target.checked);
                }}
              />
            </label>
            <p className="hint">{t("soundNote")}</p>
          </PageRow>
        </>
      )}
    </Page>
  );
}
