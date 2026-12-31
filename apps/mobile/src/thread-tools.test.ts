import { Alert } from "react-native";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { t } from "../../operator/src/text.ts";
import { ApiError, ConnectionError } from "./api";
import { DraftCards } from "./draft-cards";
import { EditComposer, TextEditor } from "./edit-composer";
import { SaveArticleSheet } from "./save-article-sheet";
import { SavedReplyList } from "./saved-reply-list";
import { render, resetHooks } from "./test-hooks";
import { InfoSheet, ThreadMessage } from "./thread-message";
import type { Message, ReplyReceipts } from "./types";

vi.mock("react", async () => ({
  ...(await import("./test-hooks")).hooks,
  memo: (component: unknown) => component,
  useImperativeHandle: () => undefined,
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: {},
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
  Animated: {},
  PanResponder: {},
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react-native-enriched-html", () => ({ EnrichedTextInput: "RichInput" }));
vi.mock("./anchored-menu", () => ({ AnchoredMenu: "Menu" }));
vi.mock("./attachments", () => ({}));
vi.mock("./common", () => ({ readableError: (error: Error) => error.message }));
vi.mock("./contact-parts", () => ({ useCopy: () => ({ copy: vi.fn(), copied: false }) }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./haptics", () => ({ doneFeedback: vi.fn(), tapFeedback: vi.fn() }));
vi.mock("./icon", () => ({ Icon: "Icon" }));
vi.mock("./link-card", () => ({}));
vi.mock("./message-icon", () => ({ MessageIcon: "MessageIcon" }));
vi.mock("./message-markdown", () => ({ MessageMarkdown: "Markdown", markdownLinks: () => [] }));
vi.mock("./sheet", () => ({ Sheet: "Sheet" }));
vi.mock("./thread-route", () => ({ conversationBackEdge: 24 }));

type Props = {
  children: unknown;
  accessibilityLabel: string;
  accessibilityActions: { name: string }[];
  disabled: boolean;
  items: { label: string; run(): void }[];
  onAccessibilityAction(event: unknown): void;
  onChangeHtml(event: unknown): void;
  onChangeText(value: string): void;
  onClose(): void;
  onPress(): void;
  visible: boolean;
};
function all(root: unknown, type: string): Props[] {
  if (Array.isArray(root)) return root.flatMap((child) => all(child, type));
  const element = root as { type: unknown; props?: Props } | null | undefined;
  if (!element?.props) return [];
  // The small components a screen is made of draw here too, as long as they keep no state.
  if (typeof element.type === "function" && /LoadProblem/.test(element.type.name)) {
    return all(element.type(element.props), type);
  }
  const found = element.type === type ? [element.props] : [];
  return [...found, ...all(element.props.children, type)];
}
const text = (root: unknown) => all(root, "Text").map((item) => item.children);
const settle = () => new Promise((resolve) => setTimeout(resolve));
const palette = {};

beforeEach(() => vi.mocked(Alert.alert).mockClear());
afterEach(resetHooks);

test("a teammate can also make a suggestion stale, so the fold never names the visitor", () => {
  const cards = render(() =>
    DraftCards({
      palette,
      replies: { drafts: [{ status: "stale" }] },
      visitorName: "Liam",
    } as never),
  );
  expect(text(cards)).toContain("A newer message arrived.");
});

test("an outdated edit asks first: Keep editing keeps the text, Send anyway sends it", async () => {
  const onSave = vi.fn(async () => null);
  let isOutdated = false;
  const show = () =>
    render(() =>
      TextEditor({
        action: "Send",
        bodyOf: (draft: string) => draft.trim() || null,
        conflict: "",
        initial: "Hello",
        isOutdated,
        onSave,
        palette,
        title: "Edit",
      } as never),
    );
  const type = (words: string) =>
    all(show(), "RichInput")[0]?.onChangeHtml({ nativeEvent: { value: `<p>${words}</p>` } });
  type("Hello Ana");
  isOutdated = true;
  all(show(), "Pressable")[1]?.onPress();
  expect(onSave).not.toHaveBeenCalled();
  const [title, , buttons] = vi.mocked(Alert.alert).mock.calls[0] ?? [];
  expect(title).toBe(t("draftMessageWhileEditing"));
  expect(buttons?.map((button) => button.text)).toEqual([
    t("draftKeepEditing"),
    t("draftSendAnyway"),
  ]);
  expect(buttons?.[0]?.onPress).toBeUndefined();
  buttons?.[1]?.onPress?.();
  await settle();
  expect(onSave).toHaveBeenCalledExactlyOnceWith("Hello Ana");
});

function articleSheet(addArticleDraft: () => Promise<unknown>) {
  const props = {
    api: { addArticleDraft: vi.fn(addArticleDraft) },
    body: "Open **Billing**." as string | null,
    isOffline: false,
    lockedText: null as string | null,
    onClose: vi.fn(),
    onError: vi.fn(),
    palette,
  };
  const show = () => render(() => SaveArticleSheet(props as never));
  const save = async (title = "Refunds") => {
    all(show(), "TextInput")[0]?.onChangeText(title);
    all(show(), "Pressable")[0]?.onPress();
    await settle();
    return show();
  };
  return { props, show, save };
}

test("a reply becomes an article draft once, also after two taps", async () => {
  const answer = Promise.withResolvers<unknown>();
  const { props, show, save } = articleSheet(() => answer.promise);
  await save(" Refunds ");
  all(show(), "Pressable")[0]?.onPress();
  all(show(), "Sheet")[0]?.onClose();
  expect(props.onClose).not.toHaveBeenCalled();
  answer.resolve({});
  await settle();
  expect(props.api.addArticleDraft).toHaveBeenCalledExactlyOnceWith("Refunds", "Open **Billing**.");
  expect(text(show())).toContain(t("mobileArticleSaved"));
  all(show(), "Sheet")[0]?.onClose();
  expect(props.onClose).toHaveBeenCalledOnce();
});

test.each([
  ["a lost answer", new ConnectionError("lost"), "mobileArticleUnconfirmed"],
  ["a server error", new ApiError(500, null, "Failed"), "mobileArticleUnconfirmed"],
  ["a server without articles", new ApiError(404, "not_found", "?"), "mobileArticleUnsupported"],
] as const)("%s keeps the title and says what to do", async (_, failure, reason) => {
  const { save } = articleSheet(() => Promise.reject(failure));
  const screen = await save();
  expect(text(screen)).toContain(t(reason));
  expect(all(screen, "TextInput")[0]).toMatchObject({ value: "Refunds" });
});

test("an article draft waits for a connection and a workspace that takes changes", async () => {
  const { props, save } = articleSheet(async () => ({}));
  props.isOffline = true;
  expect(text(await save())).toContain(t("mobileArticleOffline"));
  props.lockedText = t("readOnlyHelp");
  props.isOffline = false;
  expect(text(await save())).toContain(t("readOnlyHelp"));
  expect(props.api.addArticleDraft).not.toHaveBeenCalled();
});

test("the picker keeps the replies when the articles fail, and offers a retry", () => {
  const search = {
    articles: [] as unknown[],
    error: "offline" as string | null,
    isLoading: false,
    onPick: vi.fn(),
    onQuery: vi.fn(),
    onRetry: vi.fn(),
    query: "",
  };
  const show = (replies: unknown[]) =>
    SavedReplyList({ error: null, loading: false, palette, replies, search, total: 1 } as never);
  const failed = show([{ id: "a", shortcut: "hello", body: "Hello" }]);
  expect(all(failed, "Pressable").map((button) => button.accessibilityLabel)).toContain(
    t("mobileInsertSavedReply", { shortcut: "hello" }),
  );
  expect(text(failed)).toContain(`${t("mobileArticlesLoadFailed")} offline`);
  all(failed, "Pressable").at(-1)?.onPress();
  expect(search.onRetry).toHaveBeenCalledOnce();

  search.error = null;
  search.query = "refund";
  expect(text(show([]))).toContain(t("mobilePickerNone"));
  const article = { id: "r", title: "Refunds", locale: "en", url: "https://help.example.org/r/" };
  search.articles = [article];
  const found = show([]);
  expect(text(found)).not.toContain(t("mobilePickerNone"));
  all(found, "Pressable").at(-1)?.onPress();
  expect(search.onPick).toHaveBeenCalledWith(article);
});

const message = {
  id: "m1",
  kind: "text",
  body: "Yes, go ahead",
  fromVisitor: true,
  authorOperatorId: null,
  replyTo: { id: "m0", authorName: "Me", fromVisitor: false, text: "Shall I?", hasImage: false },
  via: "email",
  fromAddress: "assistant@example.net",
  deleted: false,
  createdAt: "2026-12-01T10:00:00Z",
} as Message;
function row(one: Partial<Message>, more: Record<string, unknown> = {}) {
  const onOpenQuote = vi.fn();
  const screen = render(() =>
    ThreadMessage({
      api: {},
      availability: "unavailable",
      canReply: true,
      canWrite: true,
      meId: "me",
      message: { ...message, ...one },
      meta: null,
      onOpenQuote,
      onSaveArticle: null,
      palette,
      visitorName: "Ana",
      ...more,
    } as never),
  );
  return { screen, onOpenQuote };
}

test("the phone still lets the author save a read reply unless an email carried it", () => {
  const original = { ...message, seq: "1", fromVisitor: false, via: null, authorOperatorId: "me" };
  const editor = (emails: ReplyReceipts["emails"]) =>
    render(() =>
      EditComposer({
        original,
        current: original,
        meId: "me",
        lockedReason: null,
        receipts: { readSeq: "1", emails, notEmailed: [] },
      } as never),
    );
  expect(editor([]).props.conflict).toBe("");
  expect(editor([{ fromSeq: "1", toSeq: "1", sent: true }]).props.conflict).toBe(
    t("mobileEditTooLate"),
  );
});

test("a reply from another address names it, on screen, to VoiceOver and in the info", () => {
  const from = t("repliedByEmailFrom", { address: "assistant@example.net" });
  const { screen } = row({});
  expect(text(screen)).toContain(from);
  expect(all(screen, "Pressable")[0]?.accessibilityLabel).toContain(from);
  resetHooks();
  // The contact's own address, and a server that sends none.
  for (const fromAddress of [null, undefined]) {
    expect(text(row({ fromAddress } as Partial<Message>).screen).join()).not.toContain("by email");
    resetHooks();
  }
  const info = render(() =>
    InfoSheet({ api: {}, message, palette, visible: true, visitorName: "Ana" } as never),
  );
  expect(text(info)).toContain("assistant@example.net");
});

test("VoiceOver can go to a quoted message, unless it was deleted", () => {
  const { screen, onOpenQuote } = row({});
  const bubble = all(screen, "Pressable")[0];
  expect(bubble?.accessibilityActions.map(({ name }) => name)).toContain("quote");
  bubble?.onAccessibilityAction({ nativeEvent: { actionName: "quote" } });
  expect(onOpenQuote).toHaveBeenCalledExactlyOnceWith("m0");
  resetHooks();
  const gone = row({ replyTo: { ...message.replyTo, id: null } as Message["replyTo"] });
  const actions = all(gone.screen, "Pressable")[0]?.accessibilityActions ?? [];
  expect(actions.map(({ name }) => name)).not.toContain("quote");
});
