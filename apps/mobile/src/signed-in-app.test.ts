import { afterEach, expect, test, vi } from "vitest";
import { SignedInApp } from "./signed-in-app";
import { render, resetHooks } from "./test-hooks";
import { day, night } from "./theme";

const opened = vi.hoisted(() => ({
  key: "thread-1",
  conversationId: "conversation-1",
  conversation: { visitor: { id: "visitor-1" } },
}));

vi.mock("react", async () => ({
  ...(await import("./test-hooks")).hooks,
  createContext: () => ({ Provider: "Provider" }),
}));
vi.mock("react-native", () => ({
  Alert: {},
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Linking: {},
  Platform: { OS: "ios" },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFill: {} },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 402, height: 874 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 62, bottom: 34 }),
}));
vi.mock("react-native-screens", () => ({
  ScreenStack: "ScreenStack",
  ScreenStackItem: "ScreenStackItem",
}));
vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../outbox", () => ({ createCache: () => ({}) }));
vi.mock("./analytics-screen", () => ({ AnalyticsScreen: "AnalyticsScreen" }));
vi.mock("./api", () => ({
  DinghyApi: class {
    members = async () => ({ members: [] });
  },
}));
vi.mock("./auth", () => ({}));
vi.mock("./common", () => ({ BottomNav: "BottomNav" }));
vi.mock("./contacts-screen", () => ({ ContactsScreen: "ContactsScreen" }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./inbox-screen", () => ({ InboxScreen: "InboxScreen" }));
vi.mock("./keyboard-motion", () => ({ useKeyboardVisible: () => false }));
vi.mock("./labels", () => ({ useLabels: () => [] }));
vi.mock("./notifications", () => ({ setShownConversation: vi.fn() }));
vi.mock("./settings-screen", () => ({ SettingsScreen: "SettingsScreen" }));
vi.mock("./tab-pane", () => ({ TabPane: "TabPane" }));
vi.mock("./thread-route", () => ({ conversationBackEdge: 24 }));
vi.mock("./thread-screen", () => ({ ThreadScreen: "ThreadScreen" }));
vi.mock("./use-app-activity", () => ({ useForeground: () => true, useReconnect: vi.fn() }));
vi.mock("./use-changes", () => ({ useChanges: () => null }));
vi.mock("./use-conversation", () => ({
  useConversation: () => ({ opened, pendingReplies: [], draft: { current: null } }),
}));
vi.mock("./use-failure", () => ({ useFailure: () => ({}) }));
vi.mock("./use-icon-count", () => ({ useIconCount: vi.fn() }));
vi.mock("./use-inbox", () => ({
  useInbox: () => ({ conversations: [] }),
  useInboxRefresh: vi.fn(),
  waitingInAll: () => ({ total: 0, elsewhere: null }),
}));
vi.mock("./use-live-count", () => ({ useLiveCount: () => ({ liveCount: null }) }));
vi.mock("./use-notification-routes", () => ({ useNotificationRoutes: () => vi.fn() }));
vi.mock("./use-other-outboxes", () => ({ useOtherOutboxes: vi.fn() }));
vi.mock("./use-presence", () => ({ usePresence: () => ({ viewers: {} }) }));
vi.mock("./use-push", () => ({ usePush: () => ({}) }));
vi.mock("./use-reduce-motion", () => ({ useReduceMotion: () => false }));
vi.mock("./use-scope", () => ({ useScope: () => ({ scopeRef: { current: "" } }) }));
vi.mock("./visitors-screen", () => ({ VisitorsScreen: "VisitorsScreen" }));

afterEach(resetHooks);

type Stack = { props: { children: { props: { screenId: string; statusBarStyle?: string } }[] } };

const session = { origin: "", operator: { id: "operator-1" }, workspace: { id: "workspace-1" } };

test.each([
  { style: "dark", palette: day, isRevealed: true, when: "in the light theme" },
  { style: "light", palette: night, isRevealed: true, when: "in the dark theme" },
  { style: undefined, palette: day, isRevealed: false, when: "under the launch scene" },
])("the clock and battery are $style on the inbox and on a conversation $when", (shown) => {
  const { style, palette, isRevealed } = shown;
  const props = { session, palette, isRevealed };
  const stack = render(() => SignedInApp(props as never)) as unknown as Stack;
  expect(stack.props.children.map(({ props }) => [props.screenId, props.statusBarStyle])).toEqual([
    ["tabs", style],
    ["thread-1", style],
  ]);
});
