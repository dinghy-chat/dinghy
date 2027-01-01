import * as Clipboard from "expo-clipboard";
import { Image, type ImageSource } from "expo-image";
import { type ComponentRef, memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  Animated,
  type LayoutChangeEvent,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { plainText } from "../../../packages/widget/src/markdown.ts";
import { canRetryEmail, receiptLines } from "../../operator/src/receipt-state.ts";
import { t } from "../../operator/src/text.ts";
import { AnchoredMenu, type MenuItem } from "./anchored-menu";
import type { DinghyApi } from "./api";
import { imageRatio, MessageAttachmentView, messagePreview } from "./attachments";
import { readableError } from "./common";
import { fonts } from "./fonts";
import { tapFeedback } from "./haptics";
import { Icon } from "./icon";
import { LinkCardView } from "./link-card";
import type { Marked } from "./marked-text";
import { MessageIcon, type MessageIconName } from "./message-icon";
import { MessageMarkdown, markdownLinks, openMarkdownLink } from "./message-markdown";
import {
  canDeleteMessage,
  type EditAvailability,
  hasReceipt,
  type ReceiptState,
} from "./message-state";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";
import { BUBBLE_SHARE, fillsRow, type Rect } from "./thread-logic";
import { conversationBackEdge } from "./thread-route";
import type { Message, Quote } from "./types";

function quoteAuthor(quote: Quote, visitorName: string): string {
  return quote.authorName ?? (quote.fromVisitor ? visitorName : t("aTeammate"));
}

function quoteText(quote: Quote): string {
  if (quote.id === null) return t("quoteDeleted");
  if (quote.hasImage && !quote.text.trim()) return t("quoteImage");
  return plainText(quote.text);
}

export function MessageQuote({
  quote,
  visitorName,
  palette,
  onImageError,
  onLongPress,
  onOpen,
}: {
  quote: Quote;
  visitorName: string;
  palette: Palette;
  onImageError(): void;
  onLongPress?(): void;
  /** Goes to the original message. */
  onOpen(id: string): void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const image = quote.image && quote.image.url !== failedUrl ? quote.image : null;
  const source: ImageSource | null =
    image && (quote.id === null ? { uri: image.url } : messagePreview(quote.id, image));
  const { id } = quote;
  return (
    <Pressable
      accessibilityLabel={t("quoteLabel", { name: quoteAuthor(quote, visitorName) })}
      accessibilityRole="button"
      delayLongPress={300}
      disabled={id === null}
      onLongPress={onLongPress}
      onPress={() => id !== null && onOpen(id)}
      style={({ pressed }) => [
        messageStyles.quote,
        { borderLeftColor: palette.blue, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[messageStyles.quoteAuthor, { color: palette.blue, fontFamily: fonts.semibold }]}
      >
        {quoteAuthor(quote, visitorName)}
      </Text>
      {image ? (
        <Image
          accessibilityLabel={t("imageAlt")}
          onError={() => {
            setFailedUrl(image.url);
            onImageError();
          }}
          source={source}
          style={[messageStyles.quoteImage, { aspectRatio: imageRatio(image) }]}
        />
      ) : (
        <Text
          numberOfLines={2}
          style={[messageStyles.quoteText, { color: palette.sub, fontFamily: fonts.body }]}
        >
          {quoteText(quote)}
        </Text>
      )}
    </Pressable>
  );
}

const RETRY_IDLE = { isBusy: false, error: null };

export function InfoSheet({
  api,
  bottomInset,
  canWrite,
  conversationId,
  message,
  meId,
  onClose,
  palette,
  visible,
  visitorName,
}: {
  api: DinghyApi;
  bottomInset: number;
  canWrite: boolean;
  conversationId: string;
  message: Message;
  meId: string;
  onClose(): void;
  palette: Palette;
  visible: boolean;
  visitorName: string;
}) {
  type Receipt = Awaited<ReturnType<DinghyApi["messageReceipt"]>>;
  const [receipt, setReceipt] = useState<Receipt | "failed" | null>(null);
  const [retry, setRetry] = useState<{ isBusy: boolean; error: string | null }>(RETRY_IDLE);
  // Counts the retries that worked, so each one loads the receipt again.
  const [retries, setRetries] = useState(0);
  const wantsReceipt = hasReceipt(message);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retries asks for a load.
  useEffect(() => {
    if (!visible || !wantsReceipt) return;
    let active = true;
    setReceipt(null);
    setRetry(RETRY_IDLE);
    void api.messageReceipt(conversationId, message.id).then(
      (found) => {
        if (active) setReceipt(found);
      },
      () => {
        if (active) setReceipt("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [api, conversationId, message.id, retries, visible, wantsReceipt]);
  const retryEmail = async () => {
    setRetry({ isBusy: true, error: null });
    try {
      await api.retryEmail(conversationId, message.id);
      setRetries((count) => count + 1);
    } catch (error) {
      setRetry({ isBusy: false, error: readableError(error) });
    }
  };
  const author = message.fromVisitor
    ? visitorName
    : message.authorOperatorId === meId
      ? t("you")
      : (message.authorName ?? t("aTeammate"));
  const via =
    message.via === null
      ? author
      : message.via === "api"
        ? t("infoViaApi", { name: author })
        : message.via === "mcp"
          ? t("infoViaMcp", { name: author })
          : message.via === "draft"
            ? t("infoViaDraft", { name: author })
            : t("infoViaEmail", { name: author });
  const delivery =
    receipt === null
      ? [t("loading")]
      : receipt === "failed"
        ? [t("receiptUnavailable")]
        : receiptLines(receipt, shortTime);
  return (
    <Sheet
      bottomInset={bottomInset}
      onClose={onClose}
      palette={palette}
      title={t("infoTitle")}
      visible={visible}
    >
      <View style={messageStyles.info}>
        <View style={messageStyles.infoRow}>
          <Text style={[messageStyles.infoLabel, { color: palette.sub }]}>
            {t("infoSentLabel")}
          </Text>
          <Text style={[messageStyles.infoValue, { color: palette.ink }]}>
            {new Date(message.createdAt).toLocaleString([], {
              dateStyle: "full",
              timeStyle: "short",
            })}
          </Text>
        </View>
        <View
          style={[
            messageStyles.infoRow,
            messageStyles.infoDivider,
            { borderTopColor: palette.line },
          ]}
        >
          <Text style={[messageStyles.infoLabel, { color: palette.sub }]}>
            {t("infoAuthorLabel")}
          </Text>
          <View style={messageStyles.infoValues}>
            <Text style={[messageStyles.infoValue, { color: palette.ink }]}>{via}</Text>
            {message.fromAddress && (
              <Text selectable style={[messageStyles.infoValue, { color: palette.ink }]}>
                {message.fromAddress}
              </Text>
            )}
          </View>
        </View>
        {wantsReceipt && (
          <View
            style={[
              messageStyles.infoRow,
              messageStyles.infoDivider,
              { borderTopColor: palette.line },
            ]}
          >
            <Text style={[messageStyles.infoLabel, { color: palette.sub }]}>
              {t("infoDeliveryLabel")}
            </Text>
            <View style={messageStyles.infoValues}>
              {delivery.map((line) => (
                <Text
                  selectable
                  key={line}
                  style={[messageStyles.infoValue, { color: palette.ink }]}
                >
                  {line}
                </Text>
              ))}
              {retry.error !== null && (
                <Text
                  accessibilityRole="alert"
                  style={[messageStyles.infoValue, { color: palette.danger }]}
                >
                  {retry.error}
                </Text>
              )}
              {canWrite && receipt !== null && receipt !== "failed" && canRetryEmail(receipt) && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ busy: retry.isBusy }}
                  disabled={retry.isBusy}
                  onPress={() => void retryEmail()}
                  style={[
                    messageStyles.infoRetry,
                    { backgroundColor: palette.blue },
                    retry.isBusy && { opacity: 0.65 },
                  ]}
                >
                  <Text style={[messageStyles.infoRetryText, { color: palette.onBlue }]}>
                    {t("infoRetry")}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
      </View>
    </Sheet>
  );
}

function shortTime(iso: string): string {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

const replyThreshold = 64;
const replyMax = 96;
const backEdge = Platform.OS === "ios" ? conversationBackEdge : 24;

function SwipeReply({
  children,
  enabled,
  full,
  outgoing,
  onReply,
  palette,
}: {
  children: React.ReactNode;
  enabled: boolean;
  /** The row takes its whole width instead of its content's. */
  full: boolean;
  outgoing: boolean;
  onReply(): void;
  palette: Palette;
}) {
  const offset = useRef(new Animated.Value(0)).current;
  const touchStart = useRef(0);
  const latest = useRef({ enabled, onReply });
  latest.current = { enabled, onReply };
  const pan = useMemo(() => {
    const reset = () =>
      Animated.spring(offset, {
        toValue: 0,
        damping: 24,
        stiffness: 320,
        mass: 0.75,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: (event) => {
        touchStart.current = event.nativeEvent.pageX;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        latest.current.enabled &&
        touchStart.current >= backEdge &&
        gesture.numberActiveTouches === 1 &&
        gesture.dx > 8 &&
        gesture.dx > Math.abs(gesture.dy) * 1.5,
      onPanResponderGrant: () => offset.stopAnimation(),
      // Once the row follows the finger, the list must not take the gesture back mid-swipe.
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (event) => {
        const dx = Math.max(0, event.nativeEvent.pageX - touchStart.current);
        offset.setValue(
          dx <= replyThreshold
            ? dx
            : Math.min(replyMax, replyThreshold + (dx - replyThreshold) / 3),
        );
      },
      onPanResponderRelease: (event) => {
        const commit =
          latest.current.enabled && event.nativeEvent.pageX - touchStart.current >= replyThreshold;
        reset();
        if (!commit) return;
        tapFeedback();
        latest.current.onReply();
      },
      onPanResponderTerminate: reset,
    });
  }, [offset]);
  const reveal = offset.interpolate({
    inputRange: [0, replyThreshold],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });
  const scale = offset.interpolate({
    inputRange: [0, replyThreshold],
    outputRange: [0.75, 1],
    extrapolate: "clamp",
  });
  const armed = offset.interpolate({
    inputRange: [replyThreshold - 0.5, replyThreshold],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });
  // The arrow sits 36 pt left of the bubble. An incoming bubble starts at the list's 16 pt margin,
  // so early in the drag the arrow holds at 12 pt from the screen edge instead of leaving it.
  const hold = outgoing
    ? 0
    : offset.interpolate({ inputRange: [0, 32], outputRange: [32, 0], extrapolate: "clamp" });
  return (
    <View
      style={[messageStyles.swipeWrap, outgoing ? messageStyles.sideOut : messageStyles.sideIn]}
    >
      <Animated.View
        {...pan.panHandlers}
        style={[
          messageStyles.swipeRow,
          full && messageStyles.fullRow,
          { transform: [{ translateX: offset }] },
        ]}
      >
        {enabled && (
          <Animated.View
            accessibilityElementsHidden
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={[
              messageStyles.swipeHint,
              {
                backgroundColor: palette.tint,
                opacity: reveal,
                transform: [{ translateX: hold }, { scale }],
              },
            ]}
          >
            <MessageIcon color={palette.blue} name="reply" size={16} />
            <Animated.View
              style={[messageStyles.swipeArmed, { backgroundColor: palette.blue, opacity: armed }]}
            >
              <MessageIcon color={palette.onBlue} name="reply" size={16} />
            </Animated.View>
          </Animated.View>
        )}
        {children}
      </Animated.View>
    </View>
  );
}

/** Memoized, so a new message or a typed letter does not draw every row again. */
export const ThreadMessage = memo(function ThreadMessage({
  api,
  availability,
  bottomInset,
  canReply,
  canWrite,
  conversationId,
  mayDeleteAnyone,
  meId,
  message,
  meta,
  onReload,
  onEdit,
  onError,
  onOpenQuote,
  onReply,
  onSaveArticle,
  palette,
  receipt,
  visitorName,
  marked,
}: {
  api: DinghyApi;
  /** Whether the operator may still edit it. */
  availability: EditAvailability;
  bottomInset: number;
  canReply: boolean;
  canWrite: boolean;
  conversationId: string;
  mayDeleteAnyone: boolean;
  meId: string;
  message: Message;
  meta: string | null;
  onReload(): void;
  onEdit(message: Message): void;
  onError(error: unknown): void;
  onOpenQuote(id: string): void;
  onReply(message: Message): void;
  /** Starts a help article from a reply. Null for someone who may not write articles. */
  onSaveArticle: ((body: string) => void) | null;
  palette: Palette;
  receipt: ReceiptState | null;
  visitorName: string;
  /** The find bar's words, when this message holds them. */
  marked: Marked | null;
}) {
  const [menuAnchor, setMenuAnchor] = useState<Rect | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Null until the operator asks for it, so a row holds no sheet that nobody opened.
  const [infoOpen, setInfoOpen] = useState<boolean | null>(null);
  const screen = useWindowDimensions();
  const [wrappedFor, setWrappedFor] = useState<string | null>(null);
  const bubbleRef = useRef<ComponentRef<typeof View>>(null);
  if (message.kind === "closed" || message.kind === "reopened") {
    return (
      <Text style={[messageStyles.status, { color: palette.sub, fontFamily: fonts.body }]}>
        {message.kind === "closed" ? t("closedPlain") : t("reopenedPlain")} ·{" "}
        {shortTime(message.createdAt)}
        {message.rating && ` · ${t(message.rating === "good" ? "ratedGood" : "ratedBad")}`}
      </Text>
    );
  }
  const outgoing = !message.fromVisitor;
  const isNote = message.kind === "note";
  const mayReply = canReply && !message.deleted && !isNote;
  // A new text, screen width or text size can unwrap the text, so the bubble fits it again first.
  const layoutKey = `${screen.width}|${screen.fontScale}|${message.body}`;
  const full = !message.deleted && message.body !== null && wrappedFor === layoutKey;
  // iOS measures a bubble that fits its text at a narrower width than it draws, and wrapped text
  // then leaves empty lines at the bottom. A bubble as wide as its row holds wrapped text, so it
  // takes the row's width and is measured again at that width.
  const measure = (event: LayoutChangeEvent) => {
    if (fillsRow(event.nativeEvent.layout.width, screen.width)) setWrappedFor(layoutKey);
  };
  const copyable = !message.deleted && (message.kind === "text" || isNote) && Boolean(message.body);
  const links = copyable ? markdownLinks(message.body ?? "") : [];
  const openMenu = () => {
    bubbleRef.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      tapFeedback();
      setMenuAnchor({ x, y, width, height });
      setMenuOpen(true);
    });
  };
  const copy = (text: string, announcement: string) => {
    void Clipboard.setStringAsync(text)
      .then(() => AccessibilityInfo.announceForAccessibility(announcement))
      .catch(() => {});
  };
  const remove = () =>
    Alert.alert(t("messageDeleteTitle"), t(isNote ? "noteDeleteText" : "messageDeleteText"), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("messageDeleteYes"),
        style: "destructive",
        onPress: () => void api.deleteMessage(conversationId, message.id).then(onReload, onError),
      },
    ]);
  const icon = (name: MessageIconName) => (color: string) => (
    <MessageIcon color={color} name={name} size={20} />
  );
  const items: MenuItem[] = [];
  if (mayReply)
    items.push({ label: t("messageReply"), icon: icon("reply"), run: () => onReply(message) });
  if (copyable) {
    items.push({
      label: t("messageCopyText"),
      icon: icon("copy"),
      run: () => copy(message.body ?? "", t("copied")),
    });
  }
  const { body } = message;
  if (
    onSaveArticle !== null &&
    message.kind === "text" &&
    message.authorOperatorId === meId &&
    !message.deleted &&
    body
  ) {
    items.push({
      label: t("articleFromMessage"),
      icon: (color) => <Icon color={color} name="book" size={20} />,
      run: () => onSaveArticle(body),
    });
  }
  items.push({ label: t("infoTitle"), icon: icon("info"), run: () => setInfoOpen(true) });
  if (availability !== "unavailable") {
    items.push({
      label: t("messageEdit"),
      icon: icon("edit"),
      hint: availability === "read" ? t("messageAlreadyRead") : undefined,
      disabled: availability === "emailed" ? t("messageAlreadyEmailed") : undefined,
      run: () => onEdit(message),
    });
  }
  if (canDeleteMessage(message, meId, canWrite, mayDeleteAnyone)) {
    items.push({
      label: t("messageDelete"),
      icon: icon("trash"),
      danger: true,
      run: remove,
    });
  }
  const quote = message.replyTo && (
    <MessageQuote
      onImageError={onReload}
      onLongPress={openMenu}
      onOpen={onOpenQuote}
      palette={palette}
      quote={message.replyTo}
      visitorName={visitorName}
    />
  );
  const bubble = isNote ? (
    <View
      onLayout={measure}
      style={[
        messageStyles.note,
        full && messageStyles.fullBubble,
        { backgroundColor: palette.note },
      ]}
    >
      <View style={messageStyles.noteHead}>
        <Icon color={palette.noteInk} name="lock" size={13} />
        <Text
          style={[messageStyles.noteLabel, { color: palette.noteInk, fontFamily: fonts.semibold }]}
        >
          {message.authorName
            ? t("mobilePrivateNoteBy", { name: message.authorName })
            : t("mobilePrivateNote")}
        </Text>
      </View>
      {quote}
      {message.deleted ? (
        <Text style={[messageStyles.deleted, { color: palette.noteInk }]}>
          {t("messageDeleted")}
        </Text>
      ) : (
        <MessageMarkdown
          lineHeight={20}
          palette={palette}
          size={14.5}
          source={message.body ?? ""}
          marked={marked}
          tone={{
            ink: palette.noteInk,
            link: palette.noteInk,
            quoteLine: palette.noteInk,
            quoteInk: palette.noteInk,
          }}
        />
      )}
    </View>
  ) : !message.deleted && message.attachment ? (
    <View style={messageStyles.attachmentStack}>
      {quote}
      <MessageAttachmentView
        attachment={message.attachment}
        fromVisitor={message.fromVisitor}
        messageId={message.id}
        onLongPress={openMenu}
        onReload={onReload}
        palette={palette}
      />
    </View>
  ) : (
    <View
      onLayout={measure}
      style={[
        messageStyles.bubble,
        outgoing ? messageStyles.out : messageStyles.in,
        full && messageStyles.fullBubble,
        { backgroundColor: outgoing ? palette.tint : palette.wash },
      ]}
    >
      {quote}
      {message.deleted || !message.body ? (
        <Text style={[messageStyles.deleted, { color: palette.sub }]}>
          {message.deleted ? t("messageDeleted") : t("mobileAttachment")}
        </Text>
      ) : (
        <MessageMarkdown
          palette={palette}
          source={message.body}
          marked={marked}
          tone={{
            ink: palette.ink,
            link: palette.blue,
            quoteLine: palette.blue,
            quoteInk: palette.sub,
          }}
        />
      )}
      {!message.deleted && message.link && (
        <LinkCardView link={message.link} onImageError={onReload} palette={palette} />
      )}
    </View>
  );
  const quotedId = message.replyTo?.id ?? null;
  const accessibilityActions = [
    ...(message.replyTo && quotedId !== null
      ? [
          {
            name: "quote",
            label: t("quoteLabel", { name: quoteAuthor(message.replyTo, visitorName) }),
          },
        ]
      : []),
    ...(mayReply ? [{ name: "reply", label: t("messageReply") }] : []),
    ...(copyable ? [{ name: "copy", label: t("messageCopyText") }] : []),
    ...links.map((link, index) => ({
      name: `link-${index}`,
      label: t("mobileOpenLink", { link: link.label || link.href }),
    })),
    { name: "menu", label: t("messageActions") },
  ];
  const attachmentName =
    message.attachment?.type === "file" && !message.attachment.removed
      ? message.attachment.name
      : t("mobileAttachment");
  const receiptLabel =
    receipt === "sent"
      ? t("receiptSent")
      : receipt === "emailed"
        ? t("receiptEmailed")
        : receipt === "emailFailed"
          ? t("receiptEmailFailed")
          : receipt === "read"
            ? t("receiptRead")
            : null;
  const sentFrom = message.fromAddress
    ? t("repliedByEmailFrom", { address: message.fromAddress })
    : null;
  const accessibilityLabel = [
    isNote ? t("mobilePrivateNote") : null,
    message.deleted ? t("messageDeleted") : message.body ? plainText(message.body) : attachmentName,
    sentFrom,
    meta,
    receiptLabel,
  ]
    .filter((part): part is string => Boolean(part))
    .join(". ");
  return (
    <>
      <SwipeReply
        enabled={mayReply}
        full={full}
        onReply={() => onReply(message)}
        outgoing={outgoing}
        palette={palette}
      >
        <Pressable
          accessible
          accessibilityActions={accessibilityActions}
          accessibilityHint={mayReply ? t("mobileSwipeToReply") : undefined}
          accessibilityLabel={accessibilityLabel}
          delayLongPress={300}
          onAccessibilityAction={(event) => {
            const action = event.nativeEvent.actionName;
            if (action === "reply") onReply(message);
            else if (action === "quote" && quotedId !== null) onOpenQuote(quotedId);
            else if (action === "copy") copy(message.body ?? "", t("copied"));
            else if (action === "menu") openMenu();
            else {
              const link = links.findIndex((_, index) => action === `link-${index}`);
              if (link >= 0) void openMarkdownLink(links[link]?.href ?? "");
            }
          }}
          onLongPress={openMenu}
        >
          <View
            accessibilityElementsHidden
            accessible={false}
            collapsable={false}
            importantForAccessibility="no-hide-descendants"
            ref={bubbleRef}
          >
            {bubble}
          </View>
        </Pressable>
      </SwipeReply>
      {sentFrom && (
        <Text
          accessible={false}
          importantForAccessibility="no"
          style={[
            messageStyles.meta,
            messageStyles.metaIn,
            meta !== null && messageStyles.metaJoined,
            { color: palette.sub, fontFamily: fonts.body },
          ]}
        >
          {sentFrom}
        </Text>
      )}
      {receipt === "emailFailed" ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setInfoOpen(true)}
          hitSlop={8}
          style={messageStyles.receipt}
        >
          <MessageIcon color={palette.danger} name="info" size={14} />
          <Text
            style={[
              messageStyles.receiptText,
              { color: palette.danger, fontFamily: fonts.body, textDecorationLine: "underline" },
            ]}
          >
            {receiptLabel}
          </Text>
        </Pressable>
      ) : (
        receipt && (
          <View
            accessibilityElementsHidden
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={messageStyles.receipt}
          >
            <MessageIcon color={palette.sub} name="checks" size={14} />
            <Text
              style={[messageStyles.receiptText, { color: palette.sub, fontFamily: fonts.body }]}
            >
              {receiptLabel}
            </Text>
          </View>
        )
      )}
      {meta && (
        <Text
          accessible={false}
          importantForAccessibility="no"
          style={[
            messageStyles.meta,
            outgoing ? messageStyles.metaOut : messageStyles.metaIn,
            { color: palette.sub, fontFamily: fonts.body },
          ]}
        >
          {meta}
        </Text>
      )}
      {menuAnchor !== null && (
        <AnchoredMenu
          anchor={menuAnchor}
          items={items}
          label={t("messageActions")}
          lift={bubble}
          onClose={() => setMenuOpen(false)}
          palette={palette}
          side={outgoing ? "end" : "start"}
          visible={menuOpen}
        />
      )}
      {infoOpen !== null && (
        <InfoSheet
          api={api}
          bottomInset={bottomInset}
          canWrite={canWrite}
          conversationId={conversationId}
          message={message}
          meId={meId}
          onClose={() => setInfoOpen(false)}
          palette={palette}
          visible={infoOpen}
          visitorName={visitorName}
        />
      )}
    </>
  );
});

const messageStyles = StyleSheet.create({
  quote: { borderLeftWidth: 2, paddingLeft: 8, marginBottom: 7, gap: 1 },
  quoteAuthor: { fontSize: 11, lineHeight: 15 },
  quoteText: { fontSize: 12, lineHeight: 16 },
  quoteImage: { height: 96, maxWidth: "100%", marginTop: 3, borderRadius: 7 },
  status: { textAlign: "center", fontSize: 11, lineHeight: 16, marginVertical: 10 },
  swipeWrap: { position: "relative", marginBottom: 3 },
  sideIn: { alignItems: "flex-start" },
  sideOut: { alignItems: "flex-end" },
  swipeRow: { maxWidth: `${BUBBLE_SHARE * 100}%` },
  fullRow: { width: `${BUBBLE_SHARE * 100}%` },
  fullBubble: { alignSelf: "stretch" },
  swipeHint: {
    position: "absolute",
    left: -36,
    top: "50%",
    marginTop: -15,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  swipeArmed: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  bubble: { paddingHorizontal: 12, paddingVertical: 9 },
  in: {
    alignSelf: "flex-start",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomRightRadius: 16,
    borderBottomLeftRadius: 4,
  },
  out: {
    alignSelf: "flex-end",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 4,
  },
  deleted: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21, fontStyle: "italic" },
  attachmentStack: { gap: 5 },
  note: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginVertical: 7 },
  noteHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 },
  noteLabel: { flex: 1, fontSize: 12 },
  receipt: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 2,
    marginRight: 3,
  },
  receiptText: { fontSize: 10, lineHeight: 14 },
  meta: { fontSize: 10, lineHeight: 14, marginBottom: 8 },
  metaIn: { alignSelf: "flex-start", marginLeft: 3 },
  metaJoined: { marginBottom: 0 },
  metaOut: { alignSelf: "flex-end", marginRight: 3 },
  info: { paddingHorizontal: 20, paddingBottom: 8 },
  infoRow: {
    flexDirection: "row",
    gap: 14,
    paddingVertical: 12,
  },
  infoDivider: { borderTopWidth: StyleSheet.hairlineWidth },
  infoLabel: { width: 60, fontFamily: fonts.body, fontSize: 12, lineHeight: 18 },
  infoValue: { flex: 1, fontFamily: fonts.medium, fontSize: 13, lineHeight: 18 },
  infoValues: { flex: 1, gap: 3 },
  infoRetry: {
    minHeight: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 18,
    marginTop: 6,
  },
  infoRetryText: { fontFamily: fonts.semibold, fontSize: 14 },
});
