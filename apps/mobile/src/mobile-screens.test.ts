import { afterEach, expect, test, vi } from "vitest";
import { t } from "../../operator/src/text.ts";
import { AnalyticsScreen } from "./analytics-screen";
import { ContactMessageSheet } from "./contact-message";
import { NoteEditor } from "./contact-view";
import { ContactsList } from "./contacts-screen";
import { SavedRepliesSheet } from "./settings-screen";
import { render, resetHooks } from "./test-hooks";
import { InfoSheet } from "./thread-message";
import { ThreadScreen } from "./thread-screen";

vi.mock("react", async () => ({
  ...(await import("./test-hooks")).hooks,
  memo: (component: unknown) => component,
}));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  FlatList: "FlatList",
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Pressable: "Pressable",
  RefreshControl: "RefreshControl",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  Platform: { OS: "ios" },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "client-id" }));
vi.mock("expo-image", () => ({}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react-native-svg", () => ({}));
vi.mock("./AdminTools", () => ({}));
vi.mock("./analytics-scene", () => ({}));
vi.mock("./anchored-menu", () => ({ AnchoredMenu: "Menu" }));
vi.mock("./app-version", () => ({}));
vi.mock("./attachments", () => ({}));
vi.mock("./common", () => ({
  Avatar: "Avatar",
  visitorName: () => "Visitor",
  readableError: (error: Error) => error.message,
}));
vi.mock("./composer-tools", () => ({ ThreadComposer: "Composer" }));
vi.mock("./contact-parts", () => ({}));
vi.mock("./control-entrance", () => ({}));
vi.mock("./delete-account-sheet", () => ({}));
vi.mock("./draft-cards", () => ({ DraftCards: "DraftCards" }));
vi.mock("./edit-composer", () => ({}));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./haptics", () => ({ doneFeedback: vi.fn() }));
vi.mock("./icon", () => ({ Icon: "Icon" }));
vi.mock("./inbox-styles", () => ({ inboxStyles: {} }));
vi.mock("./labels", () => ({ LabelsSheet: "Labels" }));
vi.mock("./link-card", () => ({}));
vi.mock("./message-icon", () => ({ MessageIcon: "MessageIcon" }));
vi.mock("./message-markdown", () => ({}));
vi.mock("./native-tab-bar", () => ({}));
vi.mock("./pinned-header", () => ({ usePinnedHeaderLayout: () => ({ hideScene: true }) }));
vi.mock("./profile-sheet", () => ({}));
vi.mock("./scene-header", () => ({}));
vi.mock("./scene-motion", () => ({}));
vi.mock("./sheet", () => ({ Sheet: "Sheet" }));
vi.mock("./tab-bar-inset", () => ({ useTabBarInset: () => 0 }));
vi.mock("./tab-pane", () => ({ useRefreshOnReturn: vi.fn() }));
vi.mock("./theme", () => ({ night: {} }));
vi.mock("./thread-find", () => ({
  useThreadFind: () => ({ ids: [], words: "" }),
  useNewestArrow: () => ({ away: false }),
}));
vi.mock("./thread-notices", () => ({
  ThreadLabels: "ThreadLabels",
  TypingLine: "Typing",
  ThreadNotice: "Notice",
}));
vi.mock("./use-reduce-motion", () => ({ useReduceMotion: () => false }));
vi.mock("./use-suggested-replies", () => ({ useSuggestedReplies: () => ({ drafts: [] }) }));
vi.mock("./visitor-sheet", () => ({ VisitorDetails: "VisitorDetails" }));
vi.mock("./workspace-choices", () => ({}));

// Only the screen under test runs. Inspect its controls and invoke the handlers it gave them.
type Element = {
  type: unknown;
  props: {
    children: Element;
    onPress(): void;
    onChangeText(value: string): void;
    disabled: boolean;
    editable: boolean;
    value: string;
    accessibilityLabel: string;
    error: string;
    data: unknown[];
    onRetry(): void;
    ListFooterComponent: Element;
    refreshControl: { props: { onRefresh(): void } };
  };
};
function all(root: Element, type: string): Element["props"][] {
  if (Array.isArray(root)) return root.flatMap((child) => all(child, type));
  if (!root?.props) return [];
  return [...(root.type === type ? [root.props] : []), ...all(root.props.children, type)];
}
const text = (root: Element) => all(root, "Text").map((item) => item.children);
const palette = { green: "#00ff00" };
afterEach(() => {
  resetHooks();
  vi.useRealTimers();
});

test("refreshing an empty report while offline shows the failure and offers a retry", async () => {
  const api = {
    analytics: vi
      .fn()
      .mockResolvedValueOnce({ started: 0 })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ started: 0 }),
  };
  const show = () => render(() => AnalyticsScreen({ api, palette } as never));
  show();
  await Promise.resolve();
  all(show(), "ScrollView")[0].refreshControl.props.onRefresh();
  await Promise.resolve();
  const body = all(show(), "ScrollView")[0].children.props.children;
  expect(body.props.error).toBe("offline");
  body.props.onRetry();
  expect(api.analytics).toHaveBeenCalledTimes(3);
});

test("an older search cannot append contacts or move the new search cursor", async () => {
  vi.useFakeTimers();
  const old = Promise.withResolvers<unknown>();
  const contacts = vi
    .fn()
    .mockResolvedValueOnce({ contacts: [{ id: "old" }], next: "old-page" })
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ contacts: [{ id: "new" }], next: "new-page" })
    .mockResolvedValueOnce({ contacts: [], next: null });
  const api = { contacts };
  const show = (query: string) =>
    all(
      render(() => ContactsList({ api, palette, query } as never)),
      "FlatList",
    )[0];
  show("old");
  await vi.advanceTimersByTimeAsync(0);
  all(show("old").ListFooterComponent, "Pressable")[0].onPress();
  show("new");
  await vi.advanceTimersByTimeAsync(350);
  show("new");
  await vi.advanceTimersByTimeAsync(0);
  old.resolve({ contacts: [{ id: "stale" }], next: null });
  await vi.advanceTimersByTimeAsync(0);
  const list = show("new");
  expect(list.data).toEqual([{ id: "new" }]);
  all(list.ListFooterComponent, "Pressable")[0].onPress();
  expect(contacts).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: "new", before: "new-page" }),
  );
});

test("a refreshed contact follows the saved note until a local edit needs protection", () => {
  const show = (note: string) => render(() => NoteEditor({ contact: { note }, palette } as never));
  show("first");
  show("second");
  const input = all(show("second"), "TextInput")[0];
  expect(input.value).toBe("second");
  input.onChangeText("mine");
  show("theirs");
  const conflict = show("theirs");
  expect(all(conflict, "TextInput")[0].value).toBe("mine");
  expect(text(conflict)).toContain(t("mobileContactNoteConflict"));
  all(conflict, "TextInput")[0].onChangeText("theirs");
  expect(text(show("theirs"))).not.toContain(t("mobileContactNoteConflict"));
});

test("an unconfirmed send keeps the message sheet and its text open for retry", async () => {
  const request = Promise.withResolvers<void>();
  const api = {
    sendOutbound: vi.fn().mockReturnValueOnce(request.promise).mockResolvedValueOnce({}),
  };
  const onClose = vi.fn();
  const show = () =>
    render(() =>
      ContactMessageSheet({
        api,
        onClose,
        palette,
        contactId: "contact",
        visible: true,
        name: "Ada",
      } as never),
    );
  all(show(), "TextInput")[0].onChangeText("Hi");
  all(show(), "Pressable")[0].onPress();
  show().props.onClose();
  expect(onClose).not.toHaveBeenCalled();
  request.reject(new Error("offline"));
  await Promise.resolve();
  expect(text(show())).toContain(t("outboundUnconfirmed"));
  expect(all(show(), "TextInput")[0].value).toBe("Hi");
  all(show(), "Pressable")[0].onPress();
  await Promise.resolve();
  expect(onClose).toHaveBeenCalledOnce();
  expect(api.sendOutbound.mock.calls[1]).toEqual(api.sendOutbound.mock.calls[0]);
});

test("read-only operators see a load failure, then a clean sheet when it reopens", async () => {
  const api = {
    savedReplies: vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ savedReplies: [] }),
  };
  const show = (visible = true) =>
    render(() => SavedRepliesSheet({ api, visible, canWrite: false, palette } as never));
  show();
  await Promise.resolve();
  expect(text(show())).toContain("offline");
  show(false);
  show();
  expect(all(show(), "ActivityIndicator")).toHaveLength(1);
  await Promise.resolve();
  expect(text(show())).toEqual([t("savedRepliesNone")]);
});

test("while a reply saves the operator cannot start a second edit that would be lost", async () => {
  const pending = Promise.withResolvers<unknown>();
  const replies = ["a", "b"].map((id) => ({ id, shortcut: id, body: id }));
  const api = {
    savedReplies: async () => ({ savedReplies: replies }),
    changeSavedReply: vi.fn(() => pending.promise),
  };
  const show = () =>
    render(() => SavedRepliesSheet({ api, visible: true, canWrite: true, palette } as never));
  show();
  await Promise.resolve();
  all(show(), "Pressable")[0].onPress();
  all(show(), "TextInput")[1].onChangeText("edited");
  all(show(), "Pressable").at(-1)?.onPress();
  expect(api.changeSavedReply).toHaveBeenCalledWith("a", { shortcut: "a", body: "edited" });
  expect(all(show(), "TextInput").map((input) => input.editable)).toEqual([false, false]);
  for (const button of all(show(), "Pressable")) expect(button.disabled).toBe(true);
  pending.resolve({ id: "a", shortcut: "a", body: "edited" });
  await Promise.resolve();
  expect(all(show(), "TextInput")[1].editable).toBe(true);
});

test("a receipt lookup failure differs from a confirmed unread message", async () => {
  const api = {
    messageReceipt: vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ readAt: null, emailedAt: null }),
  };
  const show = (visible = true) =>
    render(() =>
      InfoSheet({
        api,
        visible,
        palette,
        message: { id: "a", kind: "text", via: null, createdAt: "2026-01-01" },
      } as never),
    );
  show();
  await Promise.resolve();
  expect(text(show())).toContain(t("mobileReceiptUnavailable"));
  show(false);
  show();
  await Promise.resolve();
  expect(text(show())).toContain(t("infoNotSeen"));
});

test.each(["open", "closed"])(
  "read-only and suspended workspaces have no status actions on %s chats",
  (status) => {
    const show = (readOnly: boolean, suspended: boolean) =>
      render(() =>
        ThreadScreen({
          palette,
          workspace: { active: true, readOnly, suspended },
          isLoaded: true,
          find: null,
          members: [],
          viewers: [],
          pending: [],
          labels: [],
          thread: null,
          conversation: { status, visitor: { id: null }, labelIds: [], snooze: null },
        } as never),
      );
    const label = t(status === "open" ? "mobileCloseConversation" : "mobileReopenConversation");
    const labels = (root: Element) =>
      all(root, "Pressable").map((button) => button.accessibilityLabel);
    const writable = show(false, false);
    expect(labels(writable)).toContain(label);
    if (status === "closed") expect(text(writable)).toContain(t("mobileReopenReply"));
    for (const screen of [show(true, false), show(false, true)]) {
      expect(labels(screen)).not.toContain(label);
      expect(text(screen)).not.toContain(t("mobileReopenReply"));
    }
  },
);
