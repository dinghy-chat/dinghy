import { Alert } from "react-native";
import { afterEach, expect, test, vi } from "vitest";
import { t } from "../../operator/src/text.ts";
import { Outcomes } from "./analytics-outcomes";
import { AnalyticsScreen } from "./analytics-screen";
import { ContactMessageSheet } from "./contact-message";
import { NoteEditor } from "./contact-view";
import { ContactsList } from "./contacts-screen";
import { SavedRepliesSheet } from "./settings-screen";
import { render, resetHooks } from "./test-hooks";
import { InfoSheet } from "./thread-message";
import { ThreadScreen } from "./thread-screen";
import type { Message, Older } from "./types";

vi.mock("react", async () => ({
  ...(await import("./test-hooks")).hooks,
  memo: (component: unknown) => component,
}));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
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
vi.mock("./control-entrance", () => ({ ControlEntrance: "ControlEntrance" }));
vi.mock("./delete-account-sheet", () => ({}));
vi.mock("./draft-cards", () => ({ DraftCards: "DraftCards" }));
vi.mock("./edit-composer", () => ({ TextEditor: "TextEditor" }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./haptics", () => ({ doneFeedback: vi.fn() }));
vi.mock("./icon", () => ({ Icon: "Icon" }));
vi.mock("./inbox-styles", () => ({ inboxStyles: {} }));
vi.mock("./labels", () => ({ LabelsSheet: "Labels" }));
vi.mock("./link-card", () => ({}));
vi.mock("./list-menu", () => ({ ListMenu: "ListMenu" }));
vi.mock("./message-icon", () => ({ MessageIcon: "MessageIcon" }));
vi.mock("./message-markdown", () => ({}));
vi.mock("./native-tab-bar", () => ({}));
vi.mock("./pinned-header", () => ({ usePinnedHeaderLayout: () => ({ hideScene: true }) }));
vi.mock("./profile-sheet", () => ({}));
vi.mock("./scene-header", () => ({}));
vi.mock("./scene-motion", () => ({}));
vi.mock("./save-article-sheet", () => ({ SaveArticleSheet: "SaveArticle" }));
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
const suggested = vi.hoisted(() => ({ drafts: [] as { id: string; status: string }[] }));
vi.mock("./use-suggested-replies", () => ({ useSuggestedReplies: () => suggested }));
vi.mock("./visitor-sheet", () => ({ VisitorDetails: "VisitorDetails" }));
vi.mock("./workspace-choices", () => ({}));

// Only the screen under test runs. Inspect its controls and invoke the handlers it gave them.
type Element = {
  type: unknown;
  props: {
    children: Element;
    onPress(): void;
    onChangeText(value: string): void;
    onChange(value: string): void;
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
  suggested.drafts = [];
  vi.mocked(Alert.alert).mockClear();
  vi.useRealTimers();
});

test("the site tab loads only on demand and a late support report cannot replace it", async () => {
  const old = Promise.withResolvers<unknown>();
  const api = {
    analytics: () => old.promise,
    visitorStats: vi.fn().mockResolvedValue({ visits: 32 }),
  };
  const show = () => render(() => AnalyticsScreen({ api, palette } as never));
  const tabs = all(show(), "Pressable");
  expect(api.visitorStats).not.toHaveBeenCalled();
  tabs[1].onPress();
  show();
  await Promise.resolve();
  old.resolve({ started: 0 });
  await Promise.resolve();
  expect(api.visitorStats).toHaveBeenCalledWith(30, expect.any(String));
  expect(all(show(), "ScrollView")[0].children.props.children.props).toMatchObject({
    site: { visits: 32 },
  });
});

test("ratings are visible without a tap and only current servers offer conversation lists", () => {
  const numbers = {
    started: 6,
    answered: 5,
    firstReply: { fast: 2 },
    closed: 4,
    withVisitor: 6,
    noReplyClosed: 0,
    asOf: "2026-11-18T12:00:00Z",
    ratings: { good: 3, bad: 1 },
  };
  const show = () => render(() => Outcomes({ numbers, palette } as never));
  expect(text(show())).toContain("3 good, 1 bad");
  const rows = () => show().props.children[0].props.rows;
  rows()[0].onOpen();
  const sheet = all(show(), "Sheet")[0];
  expect(sheet).toMatchObject({ visible: true, title: "Started" });
  Reflect.deleteProperty(numbers, "ratings");
  Reflect.deleteProperty(numbers, "asOf");
  expect(text(show())).not.toContain("3 good, 1 bad");
  expect(rows()[0].onOpen).toBeUndefined();
});

test("the outcome list pages through the original report, retries and opens the chosen chat", async () => {
  const numbers = {
    started: 4,
    answered: 3,
    firstReply: { fast: 2 },
    closed: 3,
    withVisitor: 4,
    noReplyClosed: 0,
    days: 7,
    timeZone: "UTC",
    asOf: "2026-10-28T15:00:00Z",
  };
  const chat = {
    id: "one",
    visitorId: "v1",
    name: "Maria",
    createdAt: numbers.asOf,
    status: "closed",
  };
  const reportConversations = vi
    .fn()
    .mockResolvedValueOnce({ rows: [chat], more: true })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ rows: [{ ...chat, id: "two", name: "Ana" }], more: false });
  const onOpenConversation = vi.fn();
  const report = () =>
    render(() =>
      Outcomes({ api: { reportConversations }, numbers, palette, onOpenConversation } as never),
    );
  report().props.children[0].props.rows[0].onOpen();
  const child = all(report(), "Sheet")[0].children;
  resetHooks();
  const page = () => render(() => child.type(child.props));
  page();
  await Promise.resolve();
  expect(text(page())).toContain("Maria");
  all(page(), "Pressable")[1].onPress();
  page();
  await Promise.resolve();
  expect(text(page())).toContain("offline");
  all(page(), "Pressable")[0].onPress();
  page();
  await Promise.resolve();
  expect(reportConversations.mock.calls).toEqual([
    [numbers, "started", 0],
    [numbers, "started", 1],
    [numbers, "started", 1],
  ]);
  expect(text(page())).toContain("Ana");
  all(page(), "Pressable")[0].onPress();
  expect(onOpenConversation).toHaveBeenCalledWith("two");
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

test("Imported keeps its search and cursor when a visitor search finishes late", async () => {
  vi.useFakeTimers();
  const visitorSearch = Promise.withResolvers<unknown>();
  const row = { id: "imported", source: "crisp" };
  const api = {
    contacts: () => visitorSearch.promise,
    importedContacts: vi
      .fn()
      .mockResolvedValueOnce({ contacts: [row], next: "next-import" })
      .mockResolvedValueOnce({ contacts: [], next: null }),
  };
  const show = () => render(() => ContactsList({ api, palette, query: "Ana" } as never));
  all(show(), "ListMenu")[0].onChange("imported");
  expect(all(show(), "ListMenu")).toHaveLength(1);
  expect(api.importedContacts).toHaveBeenCalledWith("Ana", null);
  visitorSearch.resolve({ contacts: [{ id: "visitor" }], next: "other-page" });
  await vi.advanceTimersByTimeAsync(0);
  const list = all(show(), "FlatList")[0];
  expect(list.data).toEqual([row]);
  all(list.ListFooterComponent, "Pressable")[0].onPress();
  expect(api.importedContacts).toHaveBeenLastCalledWith("Ana", "next-import");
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

test("message info shows a failed email alongside a later read in chat", async () => {
  const api = {
    messageReceipt: async () => ({
      readAt: "2026-01-01T11:45:00Z",
      emailedAt: null,
      emailFailure: {
        reason: "rejected",
        attempts: 1,
        failedAt: "2026-01-01T11:30:00Z",
        deliveryId: "delivery",
        isRetrying: false,
      },
    }),
  };
  const show = () =>
    render(() =>
      InfoSheet({
        api,
        visible: true,
        palette,
        message: { id: "a", kind: "text", via: null, createdAt: "2026-01-01" },
      } as never),
    );
  show();
  await Promise.resolve();
  const lines = text(show());
  expect(lines).toContain(t("infoEmailRejected"));
  expect(lines).toContain(t("infoNoRetry"));
  expect(lines.join(" ")).toContain("after 1 attempt.");
  expect(lines.join(" ")).toContain("Read in chat at");
  expect(lines).not.toContain(t("infoRetry"));
});

test("message info sends a failed email again, and says why when it cannot", async () => {
  const receipt = (isRetrying: boolean) => ({
    readAt: null,
    emailedAt: null,
    emailFailure: {
      reason: "timeout",
      attempts: 6,
      failedAt: "2026-01-01T11:30:00Z",
      deliveryId: "delivery",
      isRetrying,
    },
  });
  const api = {
    messageReceipt: vi.fn().mockResolvedValueOnce(receipt(false)).mockResolvedValue(receipt(true)),
    retryEmail: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true }),
  };
  const show = (canWrite = true) =>
    render(() =>
      InfoSheet({
        api,
        canWrite,
        conversationId: "c",
        visible: true,
        palette,
        message: { id: "a", kind: "text", via: null, createdAt: "2026-01-01" },
      } as never),
    );
  const settled = () => new Promise((resolve) => setTimeout(resolve));
  show();
  await settled();
  expect(text(show(false))).not.toContain(t("infoRetry"));
  all(show(), "Pressable").at(-1)?.onPress();
  await settled();
  expect(text(show())).toContain("offline");
  all(show(), "Pressable").at(-1)?.onPress();
  await settled();
  show();
  await settled();
  expect(api.retryEmail).toHaveBeenCalledWith("c", "a");
  expect(text(show())).toContain(t("infoRetrying"));
  expect(text(show())).not.toContain(t("infoRetry"));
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
  expect(text(show())).toContain(t("receiptUnavailable"));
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

const writable = { active: true, readOnly: false, suspended: false, role: "admin" };
const line = (id: string, more: Partial<Message> = {}) =>
  ({ id, seq: id.slice(1), kind: "text", createdAt: "2026-12-01T10:00:00Z", ...more }) as Message;

function thread(more: Record<string, unknown> = {}) {
  const onOlder = vi.fn();
  const view = {
    messages: [] as Message[],
    older: "ready" as Older,
    isOffline: false,
    workspace: writable,
    welcome: false as boolean | undefined,
    ...more,
  };
  const show = () => {
    const { messages, welcome, ...props } = view;
    const conversation = {
      id: "chat",
      status: "open",
      welcome,
      visitor: { id: null },
      labelIds: [],
      snooze: null,
    };
    return render(() =>
      ThreadScreen({
        ...props,
        palette,
        isLoaded: true,
        find: null,
        members: [],
        viewers: [],
        pending: [],
        labels: [],
        bottomInset: 0,
        thread: { conversation, messages, receipts: null },
        conversation,
        onOlder,
        onEditingChange: vi.fn(),
      } as never),
    );
  };
  return { view, show, onOlder };
}
type Row = { props: { onOpenQuote(id: string): void; canReply: boolean; canWrite: boolean } };
type List = {
  data: Message[];
  ref: { current: unknown };
  renderItem(row: { item: Message; index: number }): Element;
  ListHeaderComponent: Element;
};
const listOf = (root: Element) => all(root, "FlatList")[0] as unknown as List;
/** The message component of the newest row. */
const newestRow = (root: Element) => {
  const list = listOf(root);
  const children = list.renderItem({ item: list.data[0] as Message, index: 0 }).props.children;
  return (children as unknown as Row[])[1] as Row;
};

test.each([
  ["read-only", { ...writable, readOnly: true }, false, "readOnlyMember"],
  [
    "read-only, on a server that does not name the chat",
    { ...writable, readOnly: true },
    undefined,
    "readOnlyMember",
  ],
  [
    "expired trial, for the owner",
    { ...writable, readOnly: true, role: "owner", trial: { emailsWaitUntil: null } },
    false,
    "mobileTrialEnded",
  ],
  ["suspended", { ...writable, suspended: true }, false, "suspendedHelp"],
  ["suspended, in the support chat", { ...writable, suspended: true }, true, "suspendedHelp"],
] as const)(
  "%s: the reply box gives way to the reason and keeps its draft",
  (_, workspace, welcome, reason) => {
    const { view, show } = thread({ messages: [line("m1")], welcome });
    expect(all(show(), "Composer")[0]).toMatchObject({ isOff: false, isTextOnly: false });
    view.workspace = workspace;
    const locked = show();
    expect(text(locked)).toContain(t(reason));
    // Still there, so an unsent reply or note is not lost.
    expect(all(locked, "Composer")[0]).toMatchObject({ isOff: true });
    expect(newestRow(locked).props).toMatchObject({ canReply: false, canWrite: false });
    expect(listOf(locked).ListHeaderComponent).toBeTruthy();
  },
);

test("the support chat takes text while the workspace is read-only, and nothing else", () => {
  const { show } = thread({
    messages: [line("m1")],
    workspace: { ...writable, readOnly: true },
    welcome: true,
  });
  const screen = show();
  expect(text(screen)).not.toContain(t("readOnlyMember"));
  expect(all(screen, "Composer")[0]).toMatchObject({ isOff: false, isTextOnly: true });
  expect(newestRow(screen).props).toMatchObject({ canReply: true, canWrite: false });
});

/** Taps the newest message's quote of m1, with a list that records where it scrolls. */
function tapQuote(view: ReturnType<typeof thread>) {
  const screen = view.show();
  const scrollToIndex = vi.fn();
  listOf(screen).ref.current = { scrollToIndex };
  newestRow(screen).props.onOpenQuote("m1");
  return scrollToIndex;
}

test("a tapped quote reads older pages until its message shows, then stops", () => {
  const chat = thread({ messages: [line("m30")] });
  const scrollToIndex = tapQuote(chat);
  expect(all(chat.show(), "Notice").length).toBeGreaterThan(0);
  expect(chat.onOlder).toHaveBeenCalledOnce();
  chat.view.older = "loading";
  chat.show();
  chat.view.older = "ready";
  chat.view.messages = [line("m20"), line("m30")];
  chat.show();
  expect(chat.onOlder).toHaveBeenCalledTimes(2);
  expect(scrollToIndex).not.toHaveBeenCalled();
  chat.view.messages = [line("m1"), line("m20"), line("m30")];
  chat.show();
  expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ index: 2, animated: false }),
  );
  chat.view.messages = [...chat.view.messages, line("m31")];
  chat.show();
  expect(scrollToIndex).toHaveBeenCalledOnce();
  expect(chat.onOlder).toHaveBeenCalledTimes(2);
});

test("a quote whose message is loaded scrolls at once", () => {
  const chat = thread({ messages: [line("m1"), line("m30")] });
  expect(tapQuote(chat)).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
  expect(chat.onOlder).not.toHaveBeenCalled();
});

test.each([
  ["the whole chat is loaded", { older: "done" }, "quoteMissing"],
  ["the phone is offline", { isOffline: true }, "mobileThreadOffline"],
] as const)("a quote that cannot be reached says why when %s", (_, more, reason) => {
  const chat = thread({ messages: [line("m30")], ...more });
  tapQuote(chat);
  chat.show();
  expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(t(reason));
  expect(chat.onOlder).not.toHaveBeenCalled();
});

test("a failed page ends the search for a quote, and the next tap tries again", () => {
  const chat = thread({ messages: [line("m30")] });
  tapQuote(chat);
  chat.show();
  chat.view.older = "failed";
  chat.show();
  // A page the operator loads later must not move the log.
  chat.view.older = "ready";
  chat.show();
  expect(chat.onOlder).toHaveBeenCalledOnce();
  chat.view.older = "failed";
  tapQuote(chat);
  expect(chat.onOlder).toHaveBeenCalledTimes(2);
});

test("an edited suggestion knows when the chat went on, and when the workspace closed", () => {
  const draft = { id: "draft", status: "open", body: "Hi", authorName: "Bot" };
  suggested.drafts = [draft];
  const chat = thread({ messages: [line("m1")] });
  const cards = all(listOf(chat.show()).ListHeaderComponent, "DraftCards")[0] as unknown as {
    onEdit(chosen: unknown): void;
  };
  cards.onEdit(draft);
  const editor = () => all(chat.show(), "TextEditor")[0];
  expect(editor()).toMatchObject({ isOutdated: false, conflict: "", initial: "Hi" });
  chat.view.messages = [line("m1"), line("m2", { kind: "note" })];
  expect(editor()).toMatchObject({ isOutdated: false });
  chat.view.messages = [...chat.view.messages, line("m3")];
  expect(editor()).toMatchObject({ isOutdated: true, conflict: "" });
  chat.view.workspace = { ...writable, readOnly: true };
  expect(editor()).toMatchObject({ conflict: t("readOnlyMember") });
});
