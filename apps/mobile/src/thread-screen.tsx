import * as Clipboard from "expo-clipboard";
import {
  type ComponentRef,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { EnrichedTextInputInstance } from "react-native-enriched-html";
import { dayTime } from "../../operator/src/format.ts";
import type { LinkPreview } from "../../operator/src/link-preview.ts";
import { SNOOZE_CHOICES } from "../../operator/src/snooze.ts";
import { plural, type TextId, t } from "../../operator/src/text.ts";
import type { PendingReply, ReplyDraft } from "../outbox";
import { AnchoredMenu, type MenuItem } from "./anchored-menu";
import type { DinghyApi } from "./api";
import { Avatar, readableError, SheetCloseButton, visitorName } from "./common";
import { ThreadComposer } from "./composer-tools";
import { ConversationList, otherConversations } from "./contact-view";
import { ControlEntrance } from "./control-entrance";
import { DraftCards } from "./draft-cards";
import { EditComposer, TextEditor } from "./edit-composer";
import { fonts } from "./fonts";
import { doneFeedback } from "./haptics";
import { Icon } from "./icon";
import { LabelsSheet } from "./labels";
import { MessageIcon } from "./message-icon";
import { MessageMarkdown } from "./message-markdown";
import { editAvailability, shownReceipts } from "./message-state";
import { SaveArticleSheet } from "./save-article-sheet";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";
import { FindBar, type Finding, NewestArrow, useNewestArrow, useThreadFind } from "./thread-find";
import {
  isEditOutdated,
  latestChatSeq,
  ownershipOf,
  type Rect,
  repliesOffReason,
  visitorContext,
} from "./thread-logic";
import { MessageQuote, ThreadMessage } from "./thread-message";
import { ThreadLabels, ThreadNotice, TypingLine } from "./thread-notices";
import type {
  Conversation,
  Label,
  Member,
  Message,
  Older,
  SuggestedReply,
  Thread,
  Workspace,
} from "./types";
import type { LiveTyping } from "./use-changes";
import { useReduceMotion } from "./use-reduce-motion";
import { useStableCallback } from "./use-stable-callback";
import { useSuggestedReplies } from "./use-suggested-replies";
import { VisitorDetails } from "./visitor-sheet";

/** How close to the newest message, in points, still follows a new message. */
const NEWEST_SLACK = 80;
/** How many screens above the operator the next older page starts to load. */
const OLDER_PREFETCH_SCREENS = 2;
/** Drawing the log for each page would keep a slow phone busy while a find reads a long history. */
const FIND_PAGES = 10;
/** How many times the find tries again to scroll to a row the list had not measured. */
const SHOW_TRIES = 3;
/** How long the message that a tapped quote leads to stays lit. */
const LIT_MS = 1_800;
const NO_MESSAGES: Message[] = [];

/** At the top of the log: the visitor's other conversations, which open in a sheet. */
function OtherConversationsLink({
  count,
  onPress,
  palette,
}: {
  count: number;
  onPress(): void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [screenStyles.othersLink, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[screenStyles.othersText, { color: palette.blue, fontFamily: fonts.semibold }]}>
        {plural(count, "contactOtherConversationsOne", "contactOtherConversationsMany")}
      </Text>
      <Icon color={palette.blue} name="next" size={16} />
    </Pressable>
  );
}

/** Above the oldest loaded message, or above the log when a find cannot reach the older ones. */
function OlderMessagesLink({
  older,
  onPress,
  palette,
}: {
  older: Older;
  onPress(): void;
  palette: Palette;
}) {
  const isLoading = older === "loading";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: isLoading, disabled: isLoading }}
      disabled={isLoading}
      onPress={onPress}
      style={({ pressed }) => [screenStyles.othersLink, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[screenStyles.othersText, { color: palette.blue, fontFamily: fonts.semibold }]}>
        {t(older === "failed" ? "retryOlder" : isLoading ? "loading" : "loadMore")}
      </Text>
    </Pressable>
  );
}

function OtherConversationsSheet({
  bottomInset,
  currentId,
  detail,
  onClose,
  onOpen,
  palette,
  visible,
}: {
  bottomInset: number;
  currentId: string;
  detail: ContactDetail | null;
  onClose(): void;
  onOpen(conversationId: string): void;
  palette: Palette;
  visible: boolean;
}) {
  if (!visible || detail === null) return null;
  const others = otherConversations(detail, currentId);
  return (
    <Sheet bottomInset={bottomInset} onClose={onClose} palette={palette} visible={visible}>
      <View style={[screenStyles.assignHead, screenStyles.assignTitleRow]}>
        <Text style={[screenStyles.assignTitle, { color: palette.ink, fontFamily: fonts.display }]}>
          {plural(others.length, "contactOtherConversationsOne", "contactOtherConversationsMany")}
        </Text>
        <SheetCloseButton label={t("mobileDismiss")} onPress={onClose} palette={palette} />
      </View>
      <ScrollView contentContainerStyle={screenStyles.crewList} style={screenStyles.sheetScroll}>
        <ConversationList
          conversations={others}
          onOpen={(other) => onOpen(other.id)}
          palette={palette}
        />
      </ScrollView>
    </Sheet>
  );
}

function HandoffRow({
  detail,
  face,
  name,
  onPress,
  palette,
  selected,
}: {
  detail: string;
  face: ReactNode;
  name: string;
  onPress(): void;
  palette: Palette;
  selected: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        screenStyles.crewRow,
        {
          backgroundColor: selected ? palette.tint : palette.wash,
          borderColor: selected ? palette.blue : palette.line,
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <View style={screenStyles.crewFace}>{face}</View>
      <View style={screenStyles.crewCopy}>
        <Text style={[screenStyles.crewName, { color: palette.ink, fontFamily: fonts.semibold }]}>
          {name}
        </Text>
        <Text style={[screenStyles.crewMeta, { color: palette.sub, fontFamily: fonts.body }]}>
          {detail}
        </Text>
      </View>
      <View
        style={[screenStyles.crewRadio, { borderColor: selected ? palette.blue : palette.sub }]}
      >
        {selected && (
          <View style={[screenStyles.crewRadioDot, { backgroundColor: palette.blue }]} />
        )}
      </View>
    </Pressable>
  );
}

function SnoozeSheet({
  bottomInset,
  onClose,
  onPick,
  palette,
  visible,
}: {
  bottomInset: number;
  onClose(): void;
  onPick(until: string | null): void;
  palette: Palette;
  visible: boolean;
}) {
  return (
    <Sheet
      bottomInset={bottomInset}
      onClose={onClose}
      palette={palette}
      title={t("snooze")}
      visible={visible}
    >
      <View style={screenStyles.choices}>
        {SNOOZE_CHOICES.map(({ text, until }) => {
          const end = until(new Date());
          return (
            <Pressable
              accessibilityRole="button"
              key={text}
              onPress={() => onPick(end)}
              style={({ pressed }) => [
                screenStyles.choice,
                { borderBottomColor: palette.line, opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Text style={{ color: palette.ink, fontFamily: fonts.medium, fontSize: 16 }}>
                {t(text)}
              </Text>
              {end !== null && (
                <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 14 }}>
                  {dayTime(end)}
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

function HandoffSheet({
  bottomInset,
  busy,
  conversationName,
  members,
  meId,
  onClose,
  onConfirm,
  onSelect,
  palette,
  selectedId,
  subject,
  visible,
}: {
  bottomInset: number;
  busy: boolean;
  conversationName: string;
  members: Member[];
  meId: string;
  onClose(): void;
  onConfirm(): void;
  onSelect(operatorId: string | null): void;
  palette: Palette;
  /** Null for the whole team. */
  selectedId: string | null;
  subject?: string | null;
  visible: boolean;
}) {
  if (!visible) return null;
  const selectedMember = members.find((member) => member.id === selectedId);
  return (
    <Sheet bottomInset={bottomInset} onClose={onClose} palette={palette} visible={visible}>
      <View style={screenStyles.assignHead}>
        <View style={screenStyles.assignTitleRow}>
          <Text
            style={[screenStyles.assignTitle, { color: palette.ink, fontFamily: fonts.display }]}
          >
            {t("mobileHandoff")}
          </Text>
          <SheetCloseButton label={t("mobileDismiss")} onPress={onClose} palette={palette} />
        </View>
        <Text style={[screenStyles.assignContext, { color: palette.sub, fontFamily: fonts.body }]}>
          {subject
            ? t("mobileHandoffContext", { name: conversationName, subject })
            : conversationName}
        </Text>
      </View>
      <Text style={[screenStyles.assignLabel, { color: palette.ink, fontFamily: fonts.display }]}>
        {t("mobileAssignTo")}
      </Text>
      <ScrollView
        contentContainerStyle={screenStyles.crewList}
        showsVerticalScrollIndicator={false}
        style={screenStyles.crewScroll}
      >
        <HandoffRow
          detail={t("handlerTeamDetail")}
          face={<Icon color={palette.sub} name="people" size={26} />}
          name={t("handlerTeam")}
          onPress={() => onSelect(null)}
          palette={palette}
          selected={selectedId === null}
        />
        {members.map((member) => (
          <HandoffRow
            detail={member.email}
            face={
              <Avatar name={member.name} picture={member.pictureUrl} size={40} palette={palette} />
            }
            key={member.id}
            name={member.id === meId ? t("mobileMemberYou", { name: member.name }) : member.name}
            onPress={() => onSelect(member.id)}
            palette={palette}
            selected={member.id === selectedId}
          />
        ))}
      </ScrollView>
      <View style={screenStyles.sheetAction}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={onConfirm}
          style={({ pressed }) => [
            screenStyles.handoffButton,
            {
              backgroundColor: palette.blue,
              opacity: busy ? 0.45 : pressed ? 0.72 : 1,
            },
          ]}
        >
          <Text style={[screenStyles.handoffButtonText, { fontFamily: fonts.semibold }]}>
            {busy
              ? t("mobileHandingOff")
              : t("mobileConfirmHandoffTo", {
                  name: selectedMember?.name ?? t("handoffToTeam"),
                })}
          </Text>
        </Pressable>
      </View>
    </Sheet>
  );
}

function SmallAction({
  label,
  onPress,
  palette,
}: {
  label: string;
  onPress(): void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        screenStyles.smallAction,
        { backgroundColor: palette.tint, opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <Text style={{ color: palette.blue, fontFamily: fonts.semibold, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

function PendingBubble({
  reply,
  palette,
  isOffline,
  isClosed,
  offReason,
  sendingId,
  onDiscard,
  onRetry,
  onImageError,
  onOpenQuote,
  quote,
  visitor,
}: {
  reply: PendingReply;
  palette: Palette;
  isOffline: boolean;
  isClosed: boolean;
  /** Why the workspace takes no reply here, or null. */
  offReason: TextId | null;
  sendingId: string | null;
  onDiscard(): void;
  onRetry(): void;
  onImageError(): void;
  onOpenQuote(id: string): void;
  quote: Message["replyTo"];
  visitor: string;
}) {
  const issue = reply.deliveryIssue;
  const isSending = sendingId === reply.clientId;
  const isBlocked = isClosed || offReason !== null;
  const canRetry =
    !sendingId && !isOffline && !isBlocked && (issue === "retry" || issue === "reopen");
  const state = isSending
    ? "mobileReplySending"
    : issue || isBlocked
      ? "mobileReplyFailed"
      : isOffline
        ? "mobileReplyWaiting"
        : "mobileReplyQueued";
  const detail = isSending
    ? null
    : offReason !== null
      ? offReason
      : issue === "rejected"
        ? "mobileReplyRejectedHelp"
        : isClosed
          ? "mobileReopenRetry"
          : issue
            ? "mobileReplyFailedHelp"
            : null;
  const statusColor = issue || isOffline ? palette.amber : palette.sub;
  return (
    <View style={[screenStyles.pending, { backgroundColor: palette.wash }]}>
      <View style={screenStyles.pendingHeading} accessibilityLiveRegion="polite">
        {isSending ? (
          <ActivityIndicator color={statusColor} size={14} />
        ) : (
          <Icon color={statusColor} name="clock" size={14} />
        )}
        <Text
          style={[screenStyles.pendingLabel, { color: statusColor, fontFamily: fonts.semibold }]}
        >
          {t(state)}
        </Text>
      </View>
      {quote && (
        <MessageQuote
          onImageError={onImageError}
          onOpen={onOpenQuote}
          palette={palette}
          quote={quote}
          visitorName={visitor}
        />
      )}
      <View style={screenStyles.pendingBody}>
        <MessageMarkdown
          lineHeight={21}
          palette={palette}
          size={15}
          source={reply.body}
          tone={{
            ink: palette.ink,
            link: palette.blue,
            quoteLine: palette.blue,
            quoteInk: palette.sub,
          }}
        />
      </View>
      {detail && (
        <Text style={[screenStyles.pendingDetail, { color: palette.sub, fontFamily: fonts.body }]}>
          {t(detail)}
        </Text>
      )}
      {!isSending && (issue !== null || isOffline || isBlocked) && (
        <View style={screenStyles.pendingActions}>
          {canRetry && <SmallAction label={t("mobileRetry")} onPress={onRetry} palette={palette} />}
          {(issue === "rejected" || offReason !== null) && (
            <SmallAction
              label={t("messageCopyText")}
              onPress={() => void Clipboard.setStringAsync(reply.body)}
              palette={palette}
            />
          )}
          <SmallAction label={t("draftDiscard")} onPress={onDiscard} palette={palette} />
        </View>
      )}
    </View>
  );
}

function dayLabel(iso: string): string {
  const day = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) return t("today");
  if (day.toDateString() === yesterday.toDateString()) return t("yesterday");
  return day.toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

function sameMessageAuthor(one: Message, two: Message): boolean {
  return Boolean(
    two.kind !== "closed" &&
      two.kind !== "reopened" &&
      one.fromVisitor === two.fromVisitor &&
      one.authorOperatorId === two.authorOperatorId &&
      one.authorApiKeyId === two.authorApiKeyId &&
      (one.kind === "note") === (two.kind === "note"),
  );
}

function messageMeta(messages: Message[], index: number, meId: string): string | null {
  const message = messages[index];
  if (!message || message.kind === "closed" || message.kind === "reopened") return null;
  const next = messages[index + 1];
  const edited = message.editedAt !== null && !message.deleted;
  const ends =
    !next ||
    !sameMessageAuthor(message, next) ||
    new Date(next.createdAt).toDateString() !== new Date(message.createdAt).toDateString();
  if (!edited && !ends) return null;
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const timed = edited ? `${time} · ${t("messageEdited")}` : time;
  if (message.fromVisitor) return timed;
  const author =
    message.authorOperatorId === meId ? t("you") : (message.authorName ?? t("aTeammate"));
  return `${author} · ${timed}`;
}

type ContactDetail = Awaited<ReturnType<DinghyApi["contact"]>>;

/** A 16% wash of a six-digit color, for a tinted button behind an icon of that color. */
const wash16 = (hex: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? `${hex}29` : hex);

export function ThreadScreen({
  keyboardVisible,
  api,
  conversation,
  thread,
  older,
  pending,
  isOffline,
  sendingId,
  bottomInset,
  initialDraft,
  loading,
  palette,
  meId,
  members,
  labels,
  workspace,
  viewers,
  typing,
  draftsVersion,
  needsDraftTimer,
  isLoaded,
  onBack,
  onChange,
  onDelete,
  onDiscard,
  onDraftChange,
  onError,
  onMessage,
  onOlder,
  onReload,
  onSend,
  onRetry,
  onOpenConversation,
  onEditingChange,
  find,
}: {
  api: DinghyApi;
  conversation: Conversation;
  thread: Thread | null;
  older: Older;
  pending: PendingReply[];
  isOffline: boolean;
  sendingId: string | null;
  bottomInset: number;
  initialDraft: ReplyDraft;
  loading: boolean;
  palette: Palette;
  meId: string;
  members: Member[];
  labels: Label[];
  workspace: Workspace | null;
  /** The other operators who have this conversation open. */
  viewers: string[];
  typing: LiveTyping;
  /** Goes up when a suggested reply here changed. */
  draftsVersion: number;
  /** The app is in use and online, with no live feed to raise `draftsVersion`. */
  needsDraftTimer: boolean;
  /** False while the conversation only stands in for one that an alert or a link named. */
  isLoaded: boolean;
  onBack(): void;
  /** Changes the conversation on the server, then loads it again. It reports a failure itself. */
  onChange(work: (conversationId: string) => Promise<unknown>): Promise<void>;
  onDelete(): Promise<void>;
  onDiscard(reply: PendingReply): void;
  onDraftChange(draft: ReplyDraft): void;
  onError(failure: unknown): void;
  /** Shows a message that the server just answered with. */
  onMessage(message: Message): void;
  /** Loads some pages of the messages above the loaded ones. */
  onOlder(pages: number): void;
  onReload(): void;
  onSend(
    body: string,
    replyToMessageId: string | null,
    preview: LinkPreview | null,
  ): string | undefined;
  onRetry(reply: PendingReply): Promise<void>;
  onOpenConversation(conversationId: string): void;
  onEditingChange(editing: boolean): void;
  keyboardVisible: boolean;
  /**
   * The inbox search's words, when it found this conversation by its messages. Each opening from
   * the search is a new object, so the find bar opens again after the operator closed it.
   */
  find: { words: string } | null;
}) {
  const reduceMotion = useReduceMotion();
  const cancelEdit = useRef<((afterClose?: () => void) => void) | null>(null);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (keyboardVisible) {
        Keyboard.dismiss();
        return true;
      }
      if (cancelEdit.current) cancelEdit.current();
      else onBack();
      return true;
    });
    return () => back.remove();
  }, [keyboardVisible, onBack]);
  const [editing, setEditing] = useState<Message | null>(null);
  const [editingDraft, setEditingDraft] = useState<{
    draft: SuggestedReply;
    /** The newest message when the edit started. */
    afterSeq: bigint;
  } | null>(null);
  const [articleBody, setArticleBody] = useState<string | null>(null);
  const isEditing = editing !== null || editingDraft !== null;
  useEffect(() => {
    if (!isEditing) return;
    onEditingChange(true);
    return () => onEditingChange(false);
  }, [isEditing, onEditingChange]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<Rect | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loadedContact, setContact] = useState<ContactDetail | null>(null);
  const [contactFailure, setContactFailure] = useState<string | null>(null);
  const [contactRequest, setContactRequest] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const input = useRef<EnrichedTextInputInstance>(null);
  const moreButton = useRef<ComponentRef<typeof View>>(null);
  const list = useRef<FlatList<Message | PendingReply>>(null);
  const [followClientId, setFollowClientId] = useState<string>();
  const current = thread?.conversation ?? conversation;
  const isClosed = current.status === "closed";
  const canWrite =
    workspace === null || (workspace.active && !workspace.readOnly && !workspace.suspended);
  const offReason = repliesOffReason(workspace, current.welcome === true);
  // Why the workspace takes no change at all, which holds in the support chat too.
  const lockedReason: TextId | null = canWrite ? null : (offReason ?? "readOnlyRefused");
  const isComposerOff = isClosed || offReason !== null;
  const hideComposer = isComposerOff || isEditing;
  useEffect(() => {
    // On Android, blurring the reply field hides the keyboard for the edit field too.
    if (isComposerOff && !isEditing) input.current?.blur();
  }, [isComposerOff, isEditing]);
  const name = visitorName(current.visitor);
  const visitorId = current.visitor.id;
  const contact = loadedContact?.id === visitorId ? loadedContact : null;
  const owner = current.assigneeOperatorId;
  const assignee = members.find((member) => member.id === owner);
  const messages = thread?.messages ?? NO_MESSAGES;
  // Newest first: the log is inverted, so it opens at the newest message without scrolling there.
  const rows = useMemo(() => {
    const deliveredIds = new Set(messages.map((message) => message.clientId));
    const all: (Message | PendingReply)[] = [
      ...messages,
      ...pending.filter((reply) => !deliveredIds.has(reply.clientId)),
    ];
    return all.reverse();
  }, [messages, pending]);
  const shouldFollowSend =
    followClientId !== undefined && rows.some((row) => row.clientId === followClientId);
  useLayoutEffect(() => {
    if (!shouldFollowSend) return;
    const frame = requestAnimationFrame(() => {
      list.current?.scrollToOffset({ offset: 0, animated: false });
      setFollowClientId((current) => (current === followClientId ? undefined : current));
    });
    return () => cancelAnimationFrame(frame);
  }, [followClientId, shouldFollowSend]);

  const isPending = (row: Message | PendingReply): row is PendingReply => !("kind" in row);
  const [finding, setFinding] = useState<Finding | null>(
    find === null ? null : { query: find.words, opening: find, focus: false },
  );
  useEffect(() => {
    if (find !== null) setFinding({ query: find.words, opening: find, focus: false });
  }, [find]);
  // The message the find scrolls to. A row the list has not measured yet takes a few tries, and
  // each try finds the message again, as a new message moves every row.
  const centerEdit = useRef<string | null>(null);
  const showing = useRef<{ id: string; tries: number } | null>(null);
  const rowsNow = useRef(rows);
  rowsNow.current = rows;
  const showMessage = (id: string, animated: boolean) => {
    const index = rowsNow.current.findIndex((row) => !isPending(row) && row.id === id);
    if (index < 0) return;
    showing.current = { id, tries: 0 };
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: animated && !reduceMotion });
  };
  // The original of a tapped quote, while older pages load to reach it.
  const [soughtId, setSoughtId] = useState<string | null>(null);
  const [litId, setLitId] = useState<string | null>(null);
  useEffect(() => {
    if (litId === null) return;
    const timer = setTimeout(() => setLitId(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [litId]);
  const showOriginal = (id: string, animated: boolean) => {
    if (!messages.some((message) => message.id === id)) return false;
    showMessage(id, animated);
    setLitId(id);
    return true;
  };
  // Offline, the find has what is on the phone.
  const found = useThreadFind(
    finding,
    messages,
    thread !== null && !loading,
    older === "done" || isOffline,
    showMessage,
  );
  // The find counts every match, so it needs the whole conversation.
  const isSeeking = found.words !== "";
  const loadOlder = useStableCallback(() =>
    onOlder(isSeeking || soughtId !== null ? FIND_PAGES : 1),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a page that could not start yet starts after the next load.
  useEffect(() => {
    if (isSeeking && older === "ready" && !isOffline) loadOlder();
  }, [isSeeking, older, isOffline, thread, loadOlder]);
  const openQuote = useStableCallback((id: string) => {
    setSoughtId(null);
    if (showOriginal(id, true)) return;
    if (older === "done") Alert.alert(t("quoteMissing"));
    else if (isOffline) Alert.alert(t("mobileThreadOffline"));
    else {
      setSoughtId(id);
      // A page that failed waits for a tap, and this is one.
      if (older === "failed") loadOlder();
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each load of the thread looks again.
  useEffect(() => {
    if (soughtId === null) return;
    if (!showOriginal(soughtId, false)) {
      if (older === "loading") return;
      if (older === "ready" && !isOffline) return loadOlder();
      // The app shows a lost connection or a failed page itself.
      if (older === "done") Alert.alert(t("quoteMissing"));
    }
    setSoughtId(null);
  }, [soughtId, older, isOffline, thread, loadOlder]);
  const foundIds = useMemo(() => new Set(found.ids), [found.ids]);
  const marks = useMemo(
    () => ({
      found: { words: found.words, style: { backgroundColor: palette.mark } },
      shown: {
        words: found.words,
        style: { backgroundColor: palette.markNow, color: palette.markNowInk },
      },
    }),
    [found.words, palette],
  );
  const markOf = (id: string) =>
    !foundIds.has(id) ? null : id === found.shown ? marks.shown : marks.found;
  const newestArrow = useNewestArrow(messages.at(-1)?.seq ?? null);

  const receiptByMessage = shownReceipts(messages, thread?.receipts ?? null);
  const canChange = canWrite && isLoaded;
  const isAdmin = workspace?.role === "owner" || workspace?.role === "admin";

  // The header's place, page and local time come from the contact record. A new request also runs
  // when the details open, so both show the page the visitor is on now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each contactRequest reloads the contact.
  useEffect(() => {
    if (!visitorId) return;
    let active = true;
    setContactFailure(null);
    void api.contact(visitorId).then(
      (detail) => {
        if (active) setContact(detail);
      },
      (failure) => {
        if (active) setContactFailure(readableError(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [api, visitorId, contactRequest]);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const otherCount = contact === null ? 0 : otherConversations(contact, current.id).length;
  const openOther = (conversationId: string) => {
    const open = () => {
      setOthersOpen(false);
      setDetailsOpen(false);
      onOpenConversation(conversationId);
    };
    if (cancelEdit.current) cancelEdit.current(open);
    else open();
  };

  const { place, time } = visitorContext(contact?.country ?? null, contact?.timeZone ?? null, now);
  const contextPlace = place ?? current.visitor.email;
  const contextTime = time ? t("mobileVisitorTimeThere", { time }) : null;
  const context = [contextPlace, contextTime]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  const openDetails = () => {
    setContactRequest((value) => value + 1);
    setDetailsOpen(true);
  };
  const suggested = useSuggestedReplies({
    api,
    conversationId: current.id,
    version: draftsVersion,
    isOffline,
    needsTimer: needsDraftTimer,
    onError,
    onMessage(message) {
      setFollowClientId(message.clientId);
      onMessage(message);
    },
  });

  // One function each for the life of the screen, so the memoized rows keep still.
  const replyTo = useStableCallback((message: Message) => {
    setReplyingTo(message);
    requestAnimationFrame(() => input.current?.focus());
  });
  const editMessage = useStableCallback((message: Message) => {
    input.current?.blur();
    centerEdit.current = message.id;
    setEditing(message);
  });
  const reload = useStableCallback(onReload);
  const reportError = useStableCallback(onError);

  /** Changes the conversation, one change at a time. The app shows a failure. */
  const run = async (work: (conversationId: string) => Promise<unknown>) => {
    if (isBusy) return false;
    setBusy(true);
    try {
      await onChange(work);
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };
  const changeStatus = async () => {
    if (!canChange || statusBusy) return;
    setStatusBusy(true);
    const status = isClosed ? "open" : "closed";
    if (await run((id) => api.setStatus(id, status))) doneFeedback();
    setStatusBusy(false);
  };
  const confirmStatus = () => {
    if (!canChange || statusBusy) return;
    Alert.alert(
      t(isClosed ? "mobileReopenConfirmTitle" : "mobileCloseConfirmTitle"),
      t(isClosed ? "mobileReopenConfirmText" : "mobileCloseConfirmText"),
      [
        { text: t("cancel"), style: "cancel" },
        {
          text: t(isClosed ? "mobileReopenConfirmYes" : "mobileCloseConfirmYes"),
          style: isClosed ? "default" : "destructive",
          onPress: () => void changeStatus(),
        },
      ],
    );
  };
  const assignToMe = () => void run((id) => api.assign(id, meId));
  // Taking a chat a teammate owns asks first. An unowned chat is yours at once.
  const confirmAssign = () => {
    if (!owner) {
      assignToMe();
      return;
    }
    Alert.alert(
      t("mobileTakeOverTitle"),
      t("mobileTakeOverText", { name: assignee?.name ?? t("aTeammate") }),
      [
        { text: t("cancel"), style: "cancel" },
        { text: t("keysAssignMe"), onPress: assignToMe },
      ],
    );
  };
  const openHandoff = () => {
    setSelectedMemberId(assignee?.id ?? members.find((member) => member.id !== meId)?.id ?? null);
    setHandoffOpen(true);
  };
  const handoff = async () => {
    // A failure keeps the selection open, so the operator can retry.
    if (await run((id) => api.assign(id, selectedMemberId))) setHandoffOpen(false);
  };
  const snoozeFor = (until: string | null) => {
    setSnoozeOpen(false);
    void run((id) => api.setSnooze(id, { until }));
  };
  const endSnooze = () => void run((id) => api.setSnooze(id, null));
  const giveBack = async () => {
    if (await run((id) => api.giveBack(id))) Alert.alert(t("giveBackDone"));
  };
  const sendTranscript = async () => {
    if (await run((id) => api.sendTranscript(id))) Alert.alert(t("transcriptSent"));
  };
  const confirmDelete = () =>
    Alert.alert(t("deleteTitle"), t("deleteConfirm"), [
      { text: t("cancel"), style: "cancel" },
      { text: t("deleteYes"), style: "destructive", onPress: () => void onDelete() },
    ]);
  const openMenu = () => {
    moreButton.current?.measureInWindow((x, y, width, height) => {
      setMenuAnchor({ x, y, width, height });
      setMenuOpen(true);
    });
  };
  const icon = (name: Parameters<typeof Icon>[0]["name"]) => (color: string) => (
    <Icon color={color} name={name} size={19} />
  );
  // Until it loads, the app does not know who has it, so it offers no change of that.
  const ownership = ownershipOf(owner, meId, isLoaded);
  const isOpen = canChange && !isClosed;
  // A person handles it and a bot took part, so the bot can have it back.
  const canGiveBack = isOpen && current.bot != null && current.handler?.kind !== "bot";
  const menuItems: MenuItem[] = [
    {
      label: t("findLabel"),
      icon: icon("search"),
      run: () => setFinding((now) => now ?? { query: "", opening: {}, focus: true }),
    },
  ];
  if (isOpen) {
    if (ownership !== "me") {
      menuItems.push({ label: t("keysAssignMe"), icon: icon("person"), run: confirmAssign });
    }
    menuItems.push({ label: t("mobileHandoff"), icon: icon("hand"), run: openHandoff });
    if (canGiveBack) {
      menuItems.push({ label: t("giveBack"), icon: icon("bot"), run: () => void giveBack() });
    }
    menuItems.push(
      current.snooze === null
        ? { label: t("snooze"), icon: icon("clock"), run: () => setSnoozeOpen(true) }
        : { label: t("unsnooze"), icon: icon("clock"), run: endSnooze },
    );
  }
  if (canChange) {
    menuItems.push({ label: t("labelsButton"), icon: icon("tag"), run: () => setLabelsOpen(true) });
  }
  menuItems.push(
    {
      label: t("mobileVisitorDetails"),
      icon: (color) => <MessageIcon color={color} name="info" size={20} />,
      run: openDetails,
    },
    {
      label: t("messageCopyLink"),
      icon: (color) => <MessageIcon color={color} name="link" size={20} />,
      run: () => {
        void Clipboard.setStringAsync(api.conversationLink(current.id))
          .then(() => AccessibilityInfo.announceForAccessibility(t("linkCopied")))
          .catch(() => {});
      },
    },
  );
  if (canChange) {
    menuItems.push({
      label: t("emailTranscript"),
      icon: icon("mail"),
      disabled: current.visitor.email === null ? t("transcriptNoEmail") : undefined,
      run: () => void sendTranscript(),
    });
  }
  if (canChange && isClosed) {
    menuItems.push({ label: t("reopen"), icon: icon("reopen"), run: confirmStatus });
  }
  if (canChange && isAdmin) {
    menuItems.push({
      label: t("deleteConversation"),
      icon: icon("trash"),
      danger: true,
      group: 1,
      run: confirmDelete,
    });
  }
  const shownLabels = labels.filter((label) => current.labelIds.includes(label.id));

  return (
    // Android draws edge to edge and no longer resizes the window for the keyboard, so both
    // platforms pad the screen above it.
    <KeyboardAvoidingView
      behavior="padding"
      style={[screenStyles.page, { backgroundColor: palette.paper }]}
    >
      <View style={[screenStyles.header, { borderBottomColor: palette.line }]}>
        <View style={screenStyles.headerRow}>
          <Pressable
            accessibilityLabel={t("back")}
            accessibilityRole="button"
            onPress={() => {
              if (cancelEdit.current) cancelEdit.current();
              else onBack();
            }}
            style={({ pressed }) => [screenStyles.back, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Icon
              color={palette.blue}
              name={Platform.OS === "ios" ? "back" : "androidBack"}
              size={24}
            />
          </Pressable>
          <Pressable
            accessibilityHint={context || undefined}
            accessibilityLabel={t("mobileOpenVisitorDetails", { name })}
            accessibilityRole="button"
            onPress={openDetails}
            style={({ pressed }) => [screenStyles.person, { opacity: pressed ? 0.68 : 1 }]}
          >
            <View>
              <Avatar
                name={name}
                picture={current.visitor.pictureUrl}
                size={34}
                palette={palette}
              />
              {thread?.visitorOnline && (
                <View
                  style={[
                    screenStyles.online,
                    { backgroundColor: palette.green, borderColor: palette.paper },
                  ]}
                />
              )}
            </View>
            <View style={screenStyles.personCopy}>
              <Text
                numberOfLines={1}
                style={[screenStyles.name, { color: palette.ink, fontFamily: fonts.displayBold }]}
              >
                {name}
              </Text>
              {context !== "" && (
                <View style={screenStyles.contextRow}>
                  {contextPlace && (
                    <Text
                      numberOfLines={1}
                      style={[
                        screenStyles.context,
                        screenStyles.contextPlace,
                        { color: palette.sub, fontFamily: fonts.medium },
                      ]}
                    >
                      {contextPlace}
                    </Text>
                  )}
                  {contextTime && (
                    <Text
                      numberOfLines={1}
                      style={[
                        screenStyles.context,
                        screenStyles.contextTime,
                        { color: palette.sub, fontFamily: fonts.medium },
                      ]}
                    >
                      {`${contextPlace ? " · " : ""}${contextTime}`}
                    </Text>
                  )}
                </View>
              )}
            </View>
          </Pressable>
          <Pressable
            accessibilityLabel={t("mobileConversationMore")}
            accessibilityRole="button"
            hitSlop={3}
            onPress={openMenu}
            style={({ pressed }) => [
              screenStyles.round,
              { backgroundColor: palette.wash, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <View collapsable={false} ref={moreButton} style={screenStyles.roundInner}>
              <Icon color={palette.ink} name="dots" size={20} />
            </View>
          </Pressable>
          {canChange && (
            <Pressable
              accessibilityLabel={
                isClosed ? t("mobileReopenConversation") : t("mobileCloseConversation")
              }
              accessibilityRole="button"
              accessibilityState={{ busy: statusBusy, disabled: statusBusy }}
              disabled={statusBusy}
              hitSlop={3}
              onPress={confirmStatus}
              style={({ pressed }) => [
                screenStyles.round,
                {
                  backgroundColor: isClosed ? palette.wash : wash16(palette.green),
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              {statusBusy ? (
                <ActivityIndicator color={isClosed ? palette.ink : palette.green} size="small" />
              ) : (
                <Icon
                  color={isClosed ? palette.ink : palette.green}
                  name={isClosed ? "reopen" : "check"}
                  size={20}
                />
              )}
            </Pressable>
          )}
        </View>
        <ThreadLabels labels={shownLabels} onPress={() => setLabelsOpen(true)} palette={palette} />
        {isOpen && ownership === "nobody" && (
          <ThreadNotice
            action={{ label: t("keysAssignMe"), run: confirmAssign }}
            icon="person"
            isBusy={isBusy}
            palette={palette}
            text={t("mobileNobodyOwns")}
          />
        )}
        {isOpen && ownership === "teammate" && (
          <ThreadNotice
            action={{ label: t("mobileHandoff"), run: openHandoff }}
            icon="person"
            isBusy={isBusy}
            palette={palette}
            text={
              assignee ? t("mobileTeammateOwns", { name: assignee.name }) : t("mobileSomeoneOwns")
            }
          />
        )}
        {viewers.length > 0 && (
          <ThreadNotice
            icon="people"
            palette={palette}
            text={t(viewers.length === 1 ? "isReplying" : "areReplying", {
              names: viewers.join(", "),
            })}
          />
        )}
        {isOpen && current.snooze !== null && (
          <ThreadNotice
            action={{ label: t("unsnooze"), run: endSnooze }}
            icon="clock"
            isBusy={isBusy}
            isCalm
            palette={palette}
            text={
              current.snooze.until === null
                ? t("snoozed")
                : t("snoozedUntil", { time: dayTime(current.snooze.until) })
            }
          />
        )}
      </View>

      {finding !== null && (
        <ControlEntrance reduceMotion={reduceMotion}>
          <FindBar
            finding={finding}
            found={found}
            onClose={() => setFinding(null)}
            onQuery={(query) => setFinding({ ...finding, query })}
            palette={palette}
          />
        </ControlEntrance>
      )}
      {soughtId !== null && (
        <ThreadNotice
          action={{ label: t("cancel"), run: () => setSoughtId(null) }}
          icon="search"
          isCalm
          palette={palette}
          text={t("mobileQuoteSeeking")}
        />
      )}
      {isSeeking && older === "failed" && (
        <OlderMessagesLink older={older} onPress={loadOlder} palette={palette} />
      )}
      <View style={screenStyles.logWrap}>
        <FlatList
          ref={list}
          onLayout={() => {
            if (!editing || centerEdit.current !== editing.id) return;
            showMessage(editing.id, false);
            if (keyboardVisible) centerEdit.current = null;
          }}
          data={rows}
          inverted
          onScroll={newestArrow.onScroll}
          onScrollBeginDrag={() => {
            centerEdit.current = null;
          }}
          scrollEventThrottle={100}
          // The log is inverted, so its end is the oldest message.
          onEndReached={() => {
            if (older === "ready") loadOlder();
          }}
          onEndReachedThreshold={OLDER_PREFETCH_SCREENS}
          // A row the list has not measured yet: go near it, then to it once it is drawn.
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
            const target = showing.current;
            if (target === null || target.tries >= SHOW_TRIES) return;
            target.tries += 1;
            requestAnimationFrame(() => {
              if (showing.current !== target) return;
              showMessage(target.id, false);
              if (showing.current !== null) showing.current.tries = target.tries;
            });
          }}
          keyExtractor={(item) => (isPending(item) ? `pending-${item.clientId}` : item.id)}
          contentContainerStyle={screenStyles.log}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          // And its header shows under the newest one.
          ListHeaderComponent={
            <>
              {!isClosed && (
                <TypingLine conversationId={conversation.id} live={typing} palette={palette} />
              )}
              <DraftCards
                canDiscard={canWrite}
                canSend={!isClosed && canWrite && !isOffline && !isEditing}
                onEdit={(draft) => {
                  input.current?.blur();
                  setEditingDraft({ draft, afterSeq: latestChatSeq(messages) });
                }}
                palette={palette}
                replies={suggested}
                visitorName={name}
              />
            </>
          }
          // The log is inverted, so its footer shows above the oldest message.
          ListFooterComponent={
            isOffline && (thread === null || older !== "done") ? (
              <Text style={[screenStyles.offlineHistory, { color: palette.sub }]}>
                {t("mobileThreadOffline")}
              </Text>
            ) : older !== "done" ? (
              <OlderMessagesLink older={older} onPress={loadOlder} palette={palette} />
            ) : otherCount > 0 ? (
              <OtherConversationsLink
                count={otherCount}
                onPress={() => setOthersOpen(true)}
                palette={palette}
              />
            ) : undefined
          }
          ListEmptyComponent={
            loading && thread === null && !isOffline ? (
              <View style={screenStyles.loadingLog}>
                <ActivityIndicator accessibilityLabel={t("loading")} color={palette.sub} />
              </View>
            ) : undefined
          }
          // The native anchor can restore the old position during the same commit as our reply.
          maintainVisibleContentPosition={
            shouldFollowSend
              ? undefined
              : { minIndexForVisible: 0, autoscrollToTopThreshold: NEWEST_SLACK }
          }
          renderItem={({ item, index: fromNewest }) => {
            if (isPending(item)) {
              const quoted = messages.find((message) => message.id === item.replyToMessageId);
              return (
                <PendingBubble
                  isClosed={isClosed}
                  isOffline={isOffline}
                  offReason={offReason}
                  sendingId={sendingId}
                  onDiscard={() => onDiscard(item)}
                  onRetry={() => void onRetry(item)}
                  onImageError={onReload}
                  onOpenQuote={openQuote}
                  palette={palette}
                  reply={item}
                  quote={
                    quoted
                      ? {
                          id: quoted.id,
                          authorName: quoted.authorName,
                          fromVisitor: quoted.fromVisitor,
                          text:
                            quoted.attachment?.type === "file" && !quoted.attachment.removed
                              ? quoted.attachment.name
                              : (quoted.body ?? ""),
                          hasImage: quoted.kind === "image",
                          image:
                            quoted.attachment?.type === "image" && !quoted.attachment.removed
                              ? quoted.attachment
                              : null,
                        }
                      : null
                  }
                  visitor={name}
                />
              );
            }
            const index = rows.length - 1 - fromNewest;
            const previous = messages[index - 1];
            const startsDay =
              !previous ||
              new Date(previous.createdAt).toDateString() !==
                new Date(item.createdAt).toDateString();
            return (
              <View
                style={item.id === litId && [screenStyles.lit, { backgroundColor: palette.mark }]}
              >
                {startsDay && (
                  <Text
                    style={[screenStyles.day, { color: palette.sub, fontFamily: fonts.semibold }]}
                  >
                    {dayLabel(item.createdAt)}
                  </Text>
                )}
                <ThreadMessage
                  api={api}
                  availability={editAvailability(
                    item,
                    meId,
                    thread?.receipts ?? null,
                    !isEditing && canWrite,
                  )}
                  bottomInset={bottomInset}
                  canReply={!isEditing && !isComposerOff}
                  canWrite={!isEditing && canWrite}
                  conversationId={current.id}
                  mayDeleteAnyone={isAdmin}
                  meId={meId}
                  message={item}
                  meta={messageMeta(messages, index, meId)}
                  onReload={reload}
                  onEdit={editMessage}
                  onError={reportError}
                  onOpenQuote={openQuote}
                  onReply={replyTo}
                  onSaveArticle={isAdmin && canWrite && !isEditing ? setArticleBody : null}
                  palette={palette}
                  receipt={receiptByMessage.get(item.id) ?? null}
                  visitorName={name}
                  marked={markOf(item.id)}
                />
              </View>
            );
          }}
        />
        {newestArrow.away && (
          <NewestArrow
            missed={newestArrow.missed}
            onPress={() => list.current?.scrollToOffset({ offset: 0, animated: !reduceMotion })}
            palette={palette}
          />
        )}
      </View>

      {editing && (
        <ControlEntrance reduceMotion={reduceMotion}>
          <EditComposer
            ref={cancelEdit}
            api={api}
            bottomInset={keyboardVisible ? 6 : Math.max(bottomInset, 8)}
            original={editing}
            current={messages.find((message) => message.id === editing.id)}
            receipts={thread?.receipts ?? null}
            meId={meId}
            members={members}
            lockedReason={lockedReason}
            palette={palette}
            onChanged={onReload}
            onClose={() => setEditing(null)}
            onError={onError}
            onSaved={onMessage}
          />
        </ControlEntrance>
      )}
      {editingDraft && (
        <ControlEntrance reduceMotion={reduceMotion}>
          <TextEditor
            ref={cancelEdit}
            action={t("draftSend")}
            bodyOf={(draft) => draft.trim() || null}
            bottomInset={keyboardVisible ? 6 : Math.max(bottomInset, 8)}
            busyText={t("mobileReplySending")}
            conflict={
              lockedReason !== null
                ? t(lockedReason)
                : suggested.drafts.some((draft) => draft.id === editingDraft.draft.id)
                  ? ""
                  : t("mobileDraftGone")
            }
            isOutdated={isEditOutdated(editingDraft, messages, suggested.drafts)}
            icon="bot"
            initial={editingDraft.draft.body}
            onClose={() => setEditingDraft(null)}
            onSave={async (body) => {
              if ((await suggested.send(editingDraft.draft, body)) === "done") {
                setEditingDraft(null);
              }
              return null;
            }}
            palette={palette}
            title={t("draftEditing", { name: editingDraft.draft.authorName })}
          />
        </ControlEntrance>
      )}
      {canChange && isClosed && !isEditing && (
        <Pressable
          accessibilityRole="button"
          onPress={confirmStatus}
          style={({ pressed }) => [
            screenStyles.reopen,
            {
              borderTopColor: palette.line,
              minHeight: 50 + bottomInset,
              opacity: pressed ? 0.68 : 1,
              paddingBottom: bottomInset,
            },
          ]}
        >
          <Icon color={palette.blue} name="reopen" size={18} />
          <Text style={[screenStyles.reopenText, { color: palette.ink, fontFamily: fonts.medium }]}>
            {t("mobileReopenReply")}
          </Text>
        </Pressable>
      )}
      {isComposerOff && !isEditing && lockedReason !== null && (
        <View
          accessibilityLiveRegion="polite"
          style={[
            screenStyles.repliesOff,
            { borderTopColor: palette.line, paddingBottom: 12 + bottomInset },
          ]}
        >
          <Icon color={palette.sub} name="lock" size={18} />
          <Text style={[screenStyles.repliesOffText, { color: palette.sub }]}>
            {t(lockedReason)}
          </Text>
        </View>
      )}
      {/* display:none recycles the native editor on iOS, leaving a blank field with a sendable draft. */}
      <View
        collapsable={false}
        pointerEvents={hideComposer ? "none" : "auto"}
        accessibilityElementsHidden={hideComposer}
        importantForAccessibility={hideComposer ? "no-hide-descendants" : "auto"}
        style={hideComposer && screenStyles.hiddenComposer}
      >
        <ThreadComposer
          api={api}
          bottomInset={bottomInset}
          conversationId={current.id}
          initialDraft={initialDraft}
          isOff={isComposerOff}
          isTextOnly={!canWrite}
          isOffline={isOffline}
          inputRef={input}
          keyboardVisible={keyboardVisible}
          meId={meId}
          members={members}
          visitor={current.visitor}
          name={name}
          onAdded={(message) => {
            setFollowClientId(message.clientId);
            onMessage(message);
          }}
          onCancelReply={() => setReplyingTo(null)}
          onDraftChange={onDraftChange}
          onError={onError}
          onSend={(body, replyToMessageId, preview) => {
            const clientId = onSend(body, replyToMessageId, preview);
            if (clientId !== undefined) setFollowClientId(clientId);
            return clientId !== undefined;
          }}
          palette={palette}
          replyingTo={replyingTo}
        />
      </View>
      <AnchoredMenu
        anchor={menuAnchor}
        items={menuItems}
        label={t("mobileConversationMore")}
        onClose={() => setMenuOpen(false)}
        palette={palette}
        side="end"
        visible={menuOpen}
      />
      <SaveArticleSheet
        api={api}
        body={articleBody}
        bottomInset={bottomInset}
        isOffline={isOffline}
        lockedText={lockedReason === null ? null : t(lockedReason)}
        onClose={() => setArticleBody(null)}
        onError={onError}
        palette={palette}
      />
      <Sheet
        bottomInset={bottomInset}
        fullBleed
        onClose={() => setDetailsOpen(false)}
        palette={palette}
        visible={detailsOpen}
      >
        <VisitorDetails
          conversation={current}
          detail={contact}
          failure={contactFailure}
          meId={meId}
          members={members}
          name={name}
          onClose={() => setDetailsOpen(false)}
          onOpenConversation={openOther}
          onRetry={() => setContactRequest((value) => value + 1)}
          palette={palette}
          pinnedDetails={workspace?.pinnedDetails ?? []}
        />
      </Sheet>
      <OtherConversationsSheet
        bottomInset={bottomInset}
        currentId={current.id}
        detail={contact}
        onClose={() => setOthersOpen(false)}
        onOpen={openOther}
        palette={palette}
        visible={othersOpen}
      />
      <HandoffSheet
        bottomInset={bottomInset}
        busy={isBusy}
        conversationName={name}
        meId={meId}
        members={members}
        onClose={() => {
          if (!isBusy) setHandoffOpen(false);
        }}
        onConfirm={() => void handoff()}
        onSelect={setSelectedMemberId}
        palette={palette}
        selectedId={selectedMemberId}
        subject={current.subject ?? null}
        visible={handoffOpen}
      />
      <SnoozeSheet
        bottomInset={bottomInset}
        onClose={() => setSnoozeOpen(false)}
        onPick={snoozeFor}
        palette={palette}
        visible={snoozeOpen}
      />
      <LabelsSheet
        bottomInset={bottomInset}
        isBusy={isBusy || !canWrite}
        labels={labels}
        onClose={() => setLabelsOpen(false)}
        onToggle={(label, added) => void run((id) => api.setLabel(id, label.id, added))}
        palette={palette}
        selected={current.labelIds}
        visible={labelsOpen}
      />
    </KeyboardAvoidingView>
  );
}

const screenStyles = StyleSheet.create({
  page: { flex: 1 },
  hiddenComposer: { position: "absolute", bottom: 0, left: 0, right: 0, opacity: 0 },
  sheetScroll: { flexShrink: 1 },
  assignHead: { paddingLeft: 20, paddingRight: 11, paddingBottom: 5 },
  assignTitleRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 },
  assignTitle: { flex: 1, fontSize: 28, lineHeight: 31, letterSpacing: -0.9 },
  assignContext: { fontSize: 13, lineHeight: 18, marginTop: 3, paddingRight: 9 },
  assignLabel: {
    fontSize: 16,
    lineHeight: 20,
    marginTop: 12,
    marginBottom: 8,
    marginHorizontal: 20,
  },
  crewScroll: { flexShrink: 1 },
  crewList: { gap: 8, alignItems: "stretch", paddingHorizontal: 20, paddingBottom: 12 },
  crewRow: {
    minHeight: 68,
    borderRadius: Platform.OS === "android" ? 10 : 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  crewFace: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  choices: { paddingHorizontal: 20, paddingBottom: 12 },
  choice: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  crewCopy: { flex: 1, minWidth: 0 },
  crewName: { fontSize: 15, lineHeight: 19 },
  crewMeta: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  crewRadio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  crewRadioDot: { width: 12, height: 12, borderRadius: 6 },
  sheetAction: { paddingHorizontal: 20, paddingTop: 2 },
  handoffButton: {
    minHeight: 46,
    borderRadius: 23,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 17,
  },
  handoffButtonText: { color: "#ffffff", fontSize: 15 },
  header: { borderBottomWidth: StyleSheet.hairlineWidth },
  headerRow: {
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 2,
    paddingRight: 10,
  },
  back: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  round: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  roundInner: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  person: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 },
  online: {
    position: "absolute",
    right: -1,
    bottom: -1,
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2,
  },
  personCopy: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, lineHeight: 21, letterSpacing: -0.2 },
  contextRow: { flexDirection: "row", minWidth: 0, overflow: "hidden" },
  context: { fontSize: 12.5, lineHeight: 16 },
  contextPlace: { flexShrink: 1 },
  contextTime: { flexShrink: 0 },
  logWrap: { flex: 1 },
  // The log is inverted, so its top padding shows under the newest message.
  log: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 },
  loadingLog: { flex: 1, alignItems: "center", justifyContent: "center" },
  othersLink: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    marginBottom: 6,
  },
  othersText: { fontSize: 13, lineHeight: 18 },
  day: { textAlign: "center", fontSize: 12, lineHeight: 16, marginTop: 4, marginBottom: 10 },
  pending: {
    alignSelf: "flex-end",
    maxWidth: "91%",
    borderRadius: 17,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginVertical: 10,
  },
  pendingHeading: { flexDirection: "row", alignItems: "center", gap: 7 },
  pendingLabel: { fontSize: 12 },
  pendingBody: { marginVertical: 5 },
  pendingDetail: { fontSize: 13, lineHeight: 18, marginTop: 2 },
  pendingActions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  offlineHistory: { textAlign: "center", paddingVertical: 12, fontFamily: fonts.body },
  smallAction: {
    minHeight: 44,
    borderRadius: 22,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  reopen: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lit: { borderRadius: 16 },
  repliesOff: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  repliesOffText: { flex: 1, fontFamily: fonts.body, fontSize: 14, lineHeight: 19 },
  reopenText: { flex: 1, fontSize: 14 },
});
