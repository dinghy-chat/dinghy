import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { t } from "../../operator/src/text.ts";
import type { DinghyApi } from "./api";
import type { NotificationRoute, PushProvider } from "./types";

/** The category of a conversation's alert, which the server names in each one it sends. */
const CONVERSATION_CATEGORY = "conversation";
const REPLY_ACTION = "reply";

// The conversation on the screen, whose messages the operator already sees arrive.
let shownConversation: string | null = null;

export function setShownConversation(conversationId: string | null) {
  shownConversation = conversationId;
}

Notifications.setNotificationHandler({
  async handleNotification(notification) {
    const { conversationId } = routeFromNotification(notification);
    const isNew = conversationId !== shownConversation;
    return {
      shouldPlaySound: isNew,
      // While the app is open the inbox owns the count. A delayed push can predate a reply.
      shouldSetBadge: false,
      shouldShowBanner: isNew,
      shouldShowList: isNew,
    };
  },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function safeId(value: unknown): string | undefined {
  return typeof value === "string" && UUID.test(value) ? value : undefined;
}

function routeFromNotification(notification: Notifications.Notification): NotificationRoute {
  const data = notification.request.content.data ?? {};
  const route: NotificationRoute = {};
  const workspaceId = safeId(data.workspaceId);
  const conversationId = safeId(data.conversationId);
  if (workspaceId) route.workspaceId = workspaceId;
  if (conversationId) route.conversationId = conversationId;
  if (typeof data.url === "string" && data.url.startsWith("/?")) route.url = data.url;
  return route;
}

function routeFromUrl(url?: string): NotificationRoute {
  if (!url) return {};
  try {
    const parsed = new URL(url, "https://dinghy.invalid");
    if (parsed.origin !== "https://dinghy.invalid" || parsed.pathname !== "/") return {};
    const route: NotificationRoute = {};
    const workspaceId = safeId(parsed.searchParams.get("workspace"));
    const conversationId = safeId(parsed.searchParams.get("conversation"));
    if (workspaceId) route.workspaceId = workspaceId;
    if (conversationId) route.conversationId = conversationId;
    return route;
  } catch {
    return {};
  }
}

/** The page in a link that the app claims, such as a Telegram alert's button. See app.config.js. */
export function routeFromLink(link: string, origin: string): NotificationRoute {
  try {
    const parsed = new URL(link);
    if (parsed.origin !== origin || parsed.pathname !== "/open") return {};
    return routeFromUrl(`/${parsed.search}`);
  } catch {
    return {};
  }
}

export function conversationFromRoute(
  route: NotificationRoute,
  workspaceId: string,
): string | null {
  const normalized = route.conversationId ? route : routeFromUrl(route.url);
  if (!safeId(workspaceId) || !normalized.workspaceId || normalized.workspaceId !== workspaceId)
    return null;
  return normalized.conversationId ?? null;
}

/** Removes the alerts of a conversation that the operator just read. */
export async function dismissAlerts(conversationId: string): Promise<void> {
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      presented
        .filter((alert) => routeFromNotification(alert).conversationId === conversationId)
        .map((alert) => Notifications.dismissNotificationAsync(alert.request.identifier)),
    );
  } catch {
    // An alert that stays only takes a swipe.
  }
}

/** The count on the app's icon. Without the permission for it, the phone shows none. */
export function setIconCount(count: number) {
  void Notifications.setBadgeCountAsync(count).catch(() => undefined);
}

/**
 * Removes every alert and the icon's count, which belong to the account that was signed in. The
 * next person to sign in on this phone may be someone else.
 */
export function clearAlerts() {
  setIconCount(0);
  void Notifications.dismissAllNotificationsAsync().catch(() => undefined);
}

/** What the operator typed in an alert's Reply field. */
export type AlertReply = {
  /** Whom the alert was for. */
  operatorId: string;
  workspaceId: string;
  conversationId: string;
  body: string;
};

/** A reply typed in the alert, `"empty"` when it has no words, or null when the alert was opened. */
function replyFromResponse(
  response: Notifications.NotificationResponse,
): AlertReply | "empty" | null {
  if (response.actionIdentifier !== REPLY_ACTION) return null;
  const { workspaceId, conversationId } = routeFromNotification(response.notification);
  const operatorId = safeId(response.notification.request.content.data?.operatorId);
  const body = response.userText?.trim();
  if (!operatorId || !workspaceId || !conversationId || !body) return "empty";
  return { operatorId, workspaceId, conversationId, body };
}

export type PushRegistration = {
  refresh(requestPermission?: boolean): Promise<PushStatus>;
  unregister(): Promise<void>;
  dispose(): void;
};

export type PushStatus = "checking" | "enabled" | "denied" | "unavailable" | "error";

export type PushSetup = {
  status: Exclude<PushStatus, "checking">;
  registration: PushRegistration | null;
};

export async function registerForPush(
  api: DinghyApi,
  requestPermission = true,
): Promise<PushSetup> {
  const provider: PushProvider | null =
    Platform.OS === "ios" ? "apns" : Platform.OS === "android" ? "fcm" : null;
  if (provider === null) return { status: "unavailable", registration: null };
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("conversations", {
      name: t("resultConversations"),
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 180, 100, 180],
    });
  }
  await Notifications.setNotificationCategoryAsync(CONVERSATION_CATEGORY, [
    {
      identifier: REPLY_ACTION,
      buttonTitle: t("messageReply"),
      textInput: {
        submitButtonTitle: t("draftSend"),
        placeholder: t("mobileAlertReplyPlaceholder"),
      },
      // In the background, iOS drops the reply when the app is not running. iOS needs this said.
      options: { opensAppToForeground: true },
    },
  ]);
  const tokens = new Set<string>();
  const register = async (token: Notifications.DevicePushToken): Promise<boolean> => {
    if (typeof token.data !== "string" || token.data.length === 0 || token.data.length > 4096)
      return false;
    await api.registerPush(provider, token.data);
    const old = [...tokens].filter((saved) => saved !== token.data);
    tokens.add(token.data);
    await Promise.allSettled(old.map((saved) => api.unregisterPush(provider, saved)));
    for (const saved of old) tokens.delete(saved);
    return true;
  };
  const refresh = async (ask = false): Promise<Exclude<PushStatus, "checking">> => {
    const settings = await api.alerts();
    if (!settings.nativePushProviders?.includes(provider)) return "unavailable";
    const current = await Notifications.getPermissionsAsync();
    const permission =
      current.status === "granted"
        ? current
        : ask
          ? await Notifications.requestPermissionsAsync()
          : current;
    if (permission.status !== "granted") return "denied";
    return (await register(await Notifications.getDevicePushTokenAsync())) ? "enabled" : "error";
  };
  const status = await refresh(requestPermission);
  if (status !== "enabled") return { status, registration: null };
  const listener = Notifications.addPushTokenListener(
    (token) => void register(token).catch(() => undefined),
  );
  const registration: PushRegistration = {
    dispose: () => listener.remove(),
    refresh,
    unregister: async () => {
      listener.remove();
      await Promise.allSettled([...tokens].map((token) => api.unregisterPush(provider, token)));
      tokens.clear();
    },
  };
  return { status: "enabled", registration };
}

/** What the operator did with an alert: opened it, or answered in it. */
type AlertHandlers = {
  onRoute(route: NotificationRoute): void;
  onReply(reply: AlertReply): void;
};

// A cold start gives the same response to the listener and as the last one.
const handledAlerts = new Set<string>();

function handleResponse(
  response: Notifications.NotificationResponse,
  { onRoute, onReply }: AlertHandlers,
) {
  const { identifier } = response.notification.request;
  if (handledAlerts.has(identifier)) return;
  handledAlerts.add(identifier);
  const reply = replyFromResponse(response);
  if (reply === null) return onRoute(routeFromNotification(response.notification));
  // Android keeps an answered alert, with a spinner in its Reply field, until the app removes it.
  void Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
  if (reply !== "empty") onReply(reply);
}

/** The alert that started the app, if one did. */
export async function openColdStartAlert(handlers: AlertHandlers): Promise<void> {
  const response = await Notifications.getLastNotificationResponseAsync();
  if (response === null) return;
  await Notifications.clearLastNotificationResponseAsync();
  handleResponse(response, handlers);
}

export function listenForAlerts(handlers: AlertHandlers): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener((response) =>
    handleResponse(response, handlers),
  );
  return () => subscription.remove();
}

export function listenForReceivedNotifications(
  onRoute: (route: NotificationRoute) => void,
): () => void {
  const subscription = Notifications.addNotificationReceivedListener((notification) => {
    onRoute(routeFromNotification(notification));
  });
  return () => subscription.remove();
}
