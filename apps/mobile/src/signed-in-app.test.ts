import { afterEach, expect, test, vi } from "vitest";
import { SignedInApp } from "./signed-in-app";
import { render, resetHooks } from "./test-hooks";
import { day, night } from "./theme";

const opened = vi.hoisted(() => ({
  key: "thread-1",
  conversationId: "conversation-1",
  conversation: { visitor: { id: "visitor-1" } },
}));
const saveSession = vi.hoisted(() => vi.fn());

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
vi.mock("./auth", () => ({ saveSession }));
vi.mock("./common", () => ({
  BottomNav: "BottomNav",
  ErrorBanner: "ErrorBanner",
  readableError: (failure: Error) => failure.message,
}));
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
  useConversation: () => ({
    opened,
    pendingReplies: [],
    draft: { current: null },
    resetConversation: vi.fn(),
  }),
}));
vi.mock("./use-failure", () => ({ useFailure: () => ({}) }));
vi.mock("./use-icon-count", () => ({ useIconCount: vi.fn() }));
vi.mock("./use-inbox", () => ({
  useInbox: (...args: unknown[]) => {
    const setMe = args[4] as (me: unknown) => void;
    setMe({ workspaces: [{ workspaceId: "workspace-1" }, { workspaceId: "workspace-2" }] });
    return { conversations: [], resetInbox: vi.fn() };
  },
  useInboxRefresh: vi.fn(),
  waitingInAll: () => ({ total: 0, elsewhere: null }),
}));
vi.mock("./use-live-count", () => ({
  useLiveCount: () => ({ liveCount: null, setLiveCount: vi.fn() }),
}));
vi.mock("./use-notification-routes", () => ({ useNotificationRoutes: () => vi.fn() }));
vi.mock("./use-other-outboxes", () => ({ useOtherOutboxes: vi.fn() }));
vi.mock("./use-presence", () => ({ usePresence: () => ({ viewers: {} }) }));
vi.mock("./use-push", () => ({ usePush: () => ({}) }));
vi.mock("./use-reduce-motion", () => ({ useReduceMotion: () => false }));
vi.mock("./use-scope", () => ({
  scopeOf: () => "",
  useScope: () => ({ scopeRef: { current: "" } }),
}));
vi.mock("./visitors-screen", () => ({ VisitorsScreen: "VisitorsScreen" }));
vi.mock("./workspace-wave", () => ({ WorkspaceWave: "WorkspaceWave" }));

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

type Element = { type: unknown; props: Record<string, unknown> };

/** The first element of a type in what the app draws. */
function find(node: unknown, type: string): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type);
      if (found) return found;
    }
    return;
  }
  if (typeof node !== "object" || node === null || !("props" in node)) return;
  const element = node as Element;
  return element.type === type ? element : find(element.props.children, type);
}

/** Calls what an element of the app does on an event. */
const call = (app: unknown, type: string, name: string, ...args: unknown[]) => {
  const element = find(app, type);
  if (!element) throw new Error(`The app draws no ${type}`);
  (element.props[name] as (...args: unknown[]) => void)(...args);
};
const draw = () =>
  render(() => SignedInApp({ session, palette: day, isRevealed: true } as never)) as unknown;
const shownWorkspace = (app: unknown) =>
  (find(app, "InboxScreen")?.props.session as typeof session | undefined)?.workspace.id;
const pick = (workspaceId: string) => {
  draw();
  call(draw(), "InboxScreen", "onWorkspace", workspaceId);
  return draw();
};

test("a picked workspace opens once the wave covers the old one", async () => {
  const rising = pick("workspace-2");
  expect(find(rising, "WorkspaceWave")?.props.isArrived).toBe(false);
  expect(shownWorkspace(rising)).toBe("workspace-1");
  call(rising, "WorkspaceWave", "onCovered");
  await Promise.resolve();
  const covered = draw();
  expect(shownWorkspace(covered)).toBe("workspace-2");
  expect(find(covered, "WorkspaceWave")?.props.isArrived).toBe(true);
  call(covered, "WorkspaceWave", "onDone");
  expect(find(draw(), "WorkspaceWave")).toBeUndefined();
});

test("the wave leaves and the old workspace stays when the phone cannot save the new one", async () => {
  saveSession.mockRejectedValueOnce(new Error("Not saved"));
  call(pick("workspace-2"), "WorkspaceWave", "onCovered");
  await new Promise((resolve) => setTimeout(resolve));
  const app = draw();
  expect(find(app, "WorkspaceWave")).toBeUndefined();
  expect(find(app, "ErrorBanner")?.props.message).toBe("Not saved");
  expect(shownWorkspace(app)).toBe("workspace-1");
});

test("the current workspace brings no wave", () => {
  expect(find(pick("workspace-1"), "WorkspaceWave")).toBeUndefined();
});
