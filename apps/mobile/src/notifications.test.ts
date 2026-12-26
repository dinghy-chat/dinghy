import * as Notifications from "expo-notifications";
import { beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import {
  dismissAlerts,
  listenForAlerts,
  registerForPush,
  setShownConversation,
} from "./notifications";

const phone = vi.hoisted(() => ({
  handler: undefined as
    | { handleNotification(alert: unknown): Promise<Record<string, boolean>> }
    | undefined,
  respond: undefined as ((response: unknown) => void) | undefined,
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: (handler: typeof phone.handler) => {
    phone.handler = handler;
  },
  addNotificationResponseReceivedListener: (respond: typeof phone.respond) => {
    phone.respond = respond;
    return { remove: () => undefined };
  },
  getPresentedNotificationsAsync: vi.fn(),
  dismissNotificationAsync: vi.fn(async () => undefined),
  setNotificationCategoryAsync: vi.fn(async () => undefined),
}));

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OPEN = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const OPERATOR = "44444444-4444-4444-8444-444444444444";

const alertOf = (conversationId: string, identifier = conversationId) => ({
  request: {
    identifier,
    content: { data: { workspaceId: WORKSPACE, conversationId, operatorId: OPERATOR } },
  },
});

beforeEach(() => setShownConversation(null));

test("a message in the conversation on screen shows no alert, and any other one does", async () => {
  setShownConversation(OPEN);
  const shown = await phone.handler?.handleNotification(alertOf(OPEN));
  expect(shown).toMatchObject({ shouldPlaySound: false, shouldShowBanner: false });
  const other = await phone.handler?.handleNotification(alertOf(OTHER));
  expect(other).toMatchObject({ shouldPlaySound: true, shouldShowBanner: true });
});

test("a late alert cannot put an old count back on the icon while the app is open", async () => {
  setShownConversation(OPEN);
  for (const id of [OPEN, OTHER]) {
    const alert = alertOf(id);
    const behavior = await phone.handler?.handleNotification({
      request: { ...alert.request, content: { ...alert.request.content, badge: 1 } },
    });
    expect(behavior?.shouldSetBadge).toBe(false);
  }
});

test("reading a conversation takes its alerts away and leaves the others", async () => {
  vi.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValue([
    alertOf(OPEN, "first"),
    alertOf(OTHER, "second"),
    alertOf(OPEN, "third"),
  ] as unknown as Notifications.Notification[]);
  await dismissAlerts(OPEN);
  expect(vi.mocked(Notifications.dismissNotificationAsync).mock.calls).toEqual([
    ["first"],
    ["third"],
  ]);
});

test("a reply typed in an alert opens the app, which sends it", async () => {
  await registerForPush({ alerts: async () => ({}) } as DinghyApi, false);
  const [category, actions] =
    vi.mocked(Notifications.setNotificationCategoryAsync).mock.calls[0] ?? [];
  expect(category).toBe("conversation");
  // Without a word about it, iOS keeps the app in the background.
  expect(actions).toMatchObject([{ options: { opensAppToForeground: true } }]);
});

test("a reply typed in an alert is sent once, and a tap opens the conversation once", () => {
  const onReply = vi.fn();
  const onRoute = vi.fn();
  listenForAlerts({ onReply, onRoute });
  const reply = {
    actionIdentifier: "reply",
    notification: alertOf(OPEN, "answered"),
    userText: " On it ",
  };
  phone.respond?.(reply);
  phone.respond?.(reply);
  expect(onReply).toHaveBeenCalledExactlyOnceWith({
    operatorId: OPERATOR,
    workspaceId: WORKSPACE,
    conversationId: OPEN,
    body: "On it",
  });
  expect(onRoute).not.toHaveBeenCalled();

  const tap = { actionIdentifier: "default", notification: alertOf(OTHER) };
  phone.respond?.(tap);
  phone.respond?.(tap);
  expect(onRoute).toHaveBeenCalledExactlyOnceWith({
    workspaceId: WORKSPACE,
    conversationId: OTHER,
  });
});
