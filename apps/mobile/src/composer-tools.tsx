import * as Crypto from "expo-crypto";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  EnrichedTextInput,
  type EnrichedTextInputInstance,
  type OnChangeStateEvent,
} from "react-native-enriched-html";
import { savedReplyText } from "../../../packages/widget/src/template.ts";
import { type LinkPreview, previewCard } from "../../operator/src/link-preview.ts";
import { mentionsIn } from "../../operator/src/mentions.ts";
import { t } from "../../operator/src/text.ts";
import type { ReplyDraft } from "../outbox";
import { ApiError, ConnectionError, type DinghyApi } from "./api";
import { useAttachmentComposer } from "./attachments";
import { readableError } from "./common";
import {
  type ComposerFormat,
  ComposerMode,
  ComposerToolbar,
  type Mode,
  ReplyChip,
  composerStyles as styles,
  TOGGLE,
} from "./composer-controls";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { animateControls } from "./keyboard-motion";
import { LinkCardView, useLinkPreview } from "./link-card";
import { MentionList } from "./mention-list";
import {
  draftHtml,
  draftMarkdown,
  formatPaste,
  hiddenOffset,
  type InlineFormat,
  insertSaved,
  visibleOffset,
} from "./rich-draft";
import { SavedReplyList } from "./saved-reply-list";
import type { Palette } from "./theme";
import {
  articleLink,
  matchArticles,
  matchMembers,
  matchSavedReplies,
  searchSavedReplies,
  typedAfter,
} from "./thread-logic";
import type { Conversation, HelpArticle, Member, Message, SavedReply } from "./types";
import { useReduceMotion } from "./use-reduce-motion";

type ComposerProps = {
  api: DinghyApi;
  bottomInset: number;
  conversationId: string;
  initialDraft: ReplyDraft;
  /** Nobody can reply here now. The draft stays for when they can. */
  isOff: boolean;
  /** Only text goes out, as in a read-only workspace's support chat. */
  isTextOnly: boolean;
  isOffline: boolean;
  inputRef: RefObject<EnrichedTextInputInstance | null>;
  keyboardVisible: boolean;
  meId: string;
  members: Member[];
  /** Who the saved replies are filled in for. */
  visitor: Conversation["visitor"];
  /** The visitor's name, for the placeholder and the reply chip. */
  name: string;
  palette: Palette;
  replyingTo: Message | null;
  onCancelReply(): void;
  onDraftChange(draft: ReplyDraft): void;
  onError(error: unknown): void;
  /** A note, a photo or a file that the server has. A reply goes through `onSend`. */
  onAdded(message: Message): void;
  onSend(body: string, replyToMessageId: string | null, preview: LinkPreview | null): boolean;
};

type Selection = { start: number; end: number };

/** A list that loads once it is wanted, and again only when the operator asks after a failure. */
function useListOnDemand<Item>(
  load: () => Promise<Item[]>,
  isWanted: boolean,
  onError: (failure: unknown) => void,
) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isDue = isWanted && items === null && error === null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: load and onError are new on each render.
  useEffect(() => {
    if (!isDue) return;
    let isCurrent = true;
    load().then(
      (loaded) => {
        if (isCurrent) setItems(loaded);
      },
      (failure: unknown) => {
        if (!isCurrent) return;
        setError(readableError(failure));
        if (failure instanceof ApiError && failure.status === 401) onError(failure);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [isDue]);
  return {
    items: items ?? [],
    error,
    isLoading: items === null && error === null,
    retry: () => setError(null),
  };
}

/**
 * A reply and a note keep separate drafts, so switching to Reply never turns note text into a message
 * the visitor receives. The reply draft is saved on the phone and sent through the outbox. A note
 * goes straight to the server and keeps its clientId until its text changes, so a retry after a lost
 * answer adds one note, not two.
 */
export function ThreadComposer({
  api,
  bottomInset,
  conversationId,
  initialDraft,
  isOff,
  isTextOnly,
  isOffline,
  inputRef,
  keyboardVisible,
  meId,
  members,
  visitor,
  name,
  palette,
  replyingTo,
  onCancelReply,
  onDraftChange,
  onError,
  onAdded,
  onSend,
}: ComposerProps) {
  const [mode, setMode] = useState<Mode>("reply");
  const [replyDraft, setReplyDraft] = useState(initialDraft.body);
  const [removedLinks, setRemovedLinks] = useState(initialDraft.removedLinks);
  const [noteDraft, setNoteDraft] = useState("");
  const [focused, setFocused] = useState(false);
  // The field's text as it shows it, without Markdown marks. Its selection counts in this text.
  const [initialHtml] = useState(() => draftHtml(initialDraft.body));
  const [fieldText, setFieldText] = useState(() => draftMarkdown(initialHtml).text);
  const [selection, setSelection] = useState<Selection>({
    start: fieldText.length,
    end: fieldText.length,
  });
  const [styleState, setStyleState] = useState<OnChangeStateEvent | null>(null);
  const field = useRef({ html: initialHtml, text: fieldText, mode: "reply" as Mode });
  const drafts = useRef({ reply: initialDraft.body, note: "" });
  const [toolsOpen, setToolsOpen] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const noteClientId = useRef<string | null>(null);
  const [savedToolOpen, setSavedToolOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  // Where the operator closed the `/` list. It stays closed until that slash is gone.
  const [dismissedSlash, setDismissedSlash] = useState<number | null>(null);

  const { fontScale } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const chevronProgress = useRef(new Animated.Value(0)).current;
  const isNote = mode === "note";
  const hasUploads = !isNote && !isTextOnly;
  const text = isNote ? noteDraft : replyDraft;
  const caret = selection.end;
  // A `/` in code is a path, not a saved reply.
  const inCode =
    styleState?.inlineCode.isActive === true || styleState?.codeBlock.isActive === true;
  const typedEnd = Math.min(caret, fieldText.length);
  const typed = inCode ? null : typedAfter("/", fieldText, typedEnd);
  const mention = inCode || !isNote ? null : typedAfter("@", fieldText, typedEnd);
  const mentionable = mention === null ? [] : matchMembers(members, meId, mention.word);
  // The names picked in this note, as two teammates can have one name.
  const picked = useRef(new Map<string, string>());
  const slashOpen = typed !== null && typed.from !== dismissedSlash;
  const listOpen = savedToolOpen || slashOpen;
  const showTools = focused || isNote || savedToolOpen || toolsOpen;
  const busy = isNote && noteBusy;
  const canSend = text.trim() !== "" && !busy && !(isNote && isOffline);
  const firstName = name.split(" ")[0] || name;

  useEffect(() => {
    const transition = Animated.timing(chevronProgress, {
      toValue: toolsOpen ? 1 : 0,
      duration: reduceMotion ? 0 : 200,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    transition.start();
    return () => transition.stop();
  }, [chevronProgress, toolsOpen, reduceMotion]);
  // The chevron points up to open the row and down to close it.
  const chevronTurn = chevronProgress.interpolate({
    inputRange: [0, 1],
    outputRange: ["180deg", "0deg"],
  });

  const slashGone = typed === null;
  useEffect(() => {
    if (slashGone) setDismissedSlash(null);
  }, [slashGone]);
  // A swipe or a menu Reply quotes a message, and only a reply can quote, so it leaves note mode.
  const quotedId = replyingTo?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Runs when a new message is quoted.
  useEffect(() => {
    if (quotedId !== null) switchMode("reply");
  }, [quotedId]);

  const savedReplies = useListOnDemand(
    async () => (await api.savedReplies()).savedReplies,
    listOpen,
    onError,
  );
  // A typed `/` finds saved replies only, as on the web, so the articles wait for the Saved tool.
  const articles = useListOnDemand(() => api.articles(), savedToolOpen, onError);

  const linkPreview = useLinkPreview({
    ask: (url) => api.linkPreview(conversationId, url),
    draft: replyDraft,
    // Closed conversations and read-only workspaces return an empty preview that would stick after reopening.
    isActive: !isOff && !isNote,
    removedLinks,
    setRemovedLinks: (links) => {
      setRemovedLinks(links);
      onDraftChange({ body: replyDraft, removedLinks: links });
    },
  });

  const attachments = useAttachmentComposer({
    api,
    bottomInset,
    conversationId,
    isOffline,
    replyToMessageId: replyingTo?.id,
    onError,
    onSent(message) {
      onAdded(message);
      onCancelReply();
    },
    palette,
  });

  const changeText = (body: string) => {
    const same = body.trim() === drafts.current[field.current.mode].trim();
    drafts.current[field.current.mode] = body;
    // Spaces at the ends, as the field writes them back after a mode switch, are not a new text.
    if (same) return;
    if (field.current.mode === "note") {
      setNoteDraft(body);
      setNoteError(null);
      // Changed text is a new note. It must not reuse a failed request's idempotency key.
      noteClientId.current = null;
      return;
    }
    setReplyDraft(body);
    onDraftChange({ body, removedLinks });
  };

  /**
   * Puts new HTML in the field, with the caret at `caret` or at the end, and returns its Markdown.
   * The formats that `ended` before the caret stay off for the next words typed, as on the web.
   */
  const showHtml = (html: string, caret?: number, ended: InlineFormat[] = []) => {
    const next = draftMarkdown(html);
    field.current.html = html;
    field.current.text = next.text;
    setFieldText(next.text);
    const at = caret ?? next.text.length;
    setSelection({ start: at, end: at });
    inputRef.current?.setValue(html);
    const visible = visibleOffset(next.text, at);
    const input = inputRef.current;
    input?.setSelection(visible, visible);
    if (input) for (const format of ended) TOGGLE[format](input);
    return next.markdown;
  };

  const changeHtml = (html: string) => {
    if (html === field.current.html) return;
    const before = field.current.text;
    const next = draftMarkdown(html);
    field.current.html = html;
    field.current.text = next.text;
    setFieldText(next.text);
    // Pasted Markdown shows as its formats, as on the web.
    const formatted = formatPaste(html, before);
    changeText(
      formatted ? showHtml(formatted.html, formatted.caret, formatted.ended) : next.markdown,
    );
  };

  const closeSavedTool = () => {
    setSavedToolOpen(false);
    setPickerQuery("");
  };

  const switchMode = (next: Mode) => {
    if (next === field.current.mode) return;
    animateControls(reduceMotion);
    setMode(next);
    field.current.mode = next;
    closeSavedTool();
    showHtml(draftHtml(drafts.current[next]));
    if (next === "note") AccessibilityInfo.announceForAccessibility(t("mobileNoteModeHint"));
  };

  /** Empties the field after a send, unless the operator wrote more or switched mode meanwhile. */
  const clearSent = (sent: Mode, body: string) => {
    if (drafts.current[sent].trim() !== body) return;
    drafts.current[sent] = "";
    if (sent === "note") setNoteDraft("");
    else setReplyDraft("");
    if (field.current.mode !== sent) return;
    showHtml("");
    // iOS skips the height update while the keyboard holds marked text, which left an empty field
    // six lines tall. The second empty value runs after the text is unmarked.
    requestAnimationFrame(() => {
      if (field.current.mode === sent && field.current.text === "") inputRef.current?.setValue("");
    });
  };

  const pickSaved = (reply: SavedReply) => {
    const place = slashOpen && typed ? { from: typed.from, to: typed.to } : null;
    const next = insertSaved(
      field.current.html,
      savedReplyText(reply.body, { ...visitor, language: visitor.locale }),
      place,
    );
    changeText(showHtml(next.html, next.caret, next.ended));
    closeSavedTool();
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Puts a link to the article at the caret, or in place of the selected words. */
  const pickArticle = (article: HelpArticle) => {
    const end = Math.min(selection.end, fieldText.length);
    const from = Math.min(selection.start, end);
    const isAfterWord = /[^\s\u200B]$/.test(fieldText.slice(0, from));
    const link = `${isAfterWord ? " " : ""}${articleLink(article)}`;
    const next = insertSaved(field.current.html, link, { from, to: end });
    changeText(showHtml(next.html, next.caret, next.ended));
    closeSavedTool();
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Opens or closes the row in place. The row slides in, unless the phone asks for less motion. */
  const toggleTools = (open = !toolsOpen) => {
    if (open) setFormatting(false);
    animateControls(reduceMotion);
    setToolsOpen(open);
  };

  const showFormats = (show: boolean) => {
    animateControls(reduceMotion);
    setFormatting(show);
  };

  /** One format on the selection, or on the next words typed when nothing is selected. */
  const applyFormat = (format: ComposerFormat) => {
    const input = inputRef.current;
    if (!input) return;
    const lines = fieldText.slice(selection.start, selection.end).includes("\n");
    format.apply(input, lines || styleState?.codeBlock.isActive === true);
    input.focus();
  };

  const attach = (open: () => Promise<void>) => () => {
    // The system's screen covers this one, so the keyboard goes first and the row closes.
    inputRef.current?.blur();
    toggleTools(false);
    void open();
  };

  const pickMember = (member: Member) => {
    if (mention === null) return;
    picked.current.set(member.name, member.id);
    const next = insertSaved(field.current.html, `@${member.name} `, mention);
    changeText(showHtml(next.html, next.caret, next.ended));
  };

  const toggleSavedReplies = () => {
    // Give the expanded list room above large accessibility text.
    if (!savedToolOpen && fontScale >= 2) inputRef.current?.blur();
    setPickerQuery("");
    setSavedToolOpen((open) => !open);
  };

  const sendReply = () => {
    const body = drafts.current.reply.trim();
    if (!body || !onSend(body, replyingTo?.id ?? null, linkPreview.card)) return;
    clearSent("reply", body);
    onCancelReply();
  };

  const sendNote = async () => {
    const body = noteDraft.trim();
    if (!body || noteBusy || isOffline) return;
    setNoteBusy(true);
    setNoteError(null);
    const clientId = noteClientId.current ?? Crypto.randomUUID();
    noteClientId.current = clientId;
    try {
      onAdded(
        await api.note(conversationId, clientId, body, mentionsIn(body, members, picked.current)),
      );
    } catch (failure) {
      if (
        failure instanceof ConnectionError ||
        (failure instanceof ApiError && failure.status === 401)
      ) {
        onError(failure);
      } else setNoteError(readableError(failure));
      return;
    } finally {
      setNoteBusy(false);
    }
    noteClientId.current = null;
    picked.current.clear();
    clearSent("note", body);
  };

  const allReplies = [...savedReplies.items].sort((a, b) => a.shortcut.localeCompare(b.shortcut));
  const shown =
    slashOpen && typed
      ? matchSavedReplies(allReplies, typed.word)
      : searchSavedReplies(allReplies, pickerQuery);
  const ink = isNote ? palette.noteInk : palette.ink;

  return (
    <View
      style={[
        styles.composer,
        {
          backgroundColor: isNote ? palette.note : palette.paper,
          borderTopColor: palette.line,
          paddingBottom: keyboardVisible ? 6 : Math.max(bottomInset, 8),
        },
      ]}
    >
      {listOpen && (
        <SavedReplyList
          error={savedReplies.error}
          highlightFirst={slashOpen}
          loading={savedReplies.isLoading}
          onClose={() => {
            closeSavedTool();
            if (typed) setDismissedSlash(typed.from);
          }}
          onPick={pickSaved}
          onRetry={savedReplies.retry}
          palette={palette}
          replies={shown}
          search={
            slashOpen
              ? null
              : {
                  articles: matchArticles(articles.items, pickerQuery, visitor.locale),
                  error: articles.error,
                  isLoading: articles.isLoading,
                  onPick: pickArticle,
                  onQuery: setPickerQuery,
                  onRetry: articles.retry,
                  query: pickerQuery,
                }
          }
          total={allReplies.length}
        />
      )}
      {mentionable.length > 0 && (
        <MentionList members={mentionable} onPick={pickMember} palette={palette} />
      )}
      {replyingTo && !isNote && (
        <ReplyChip
          replyingTo={replyingTo}
          name={name}
          onCancelReply={onCancelReply}
          palette={palette}
        />
      )}
      {linkPreview.card !== null && (
        <LinkCardView
          link={previewCard(linkPreview.card)}
          onRemove={linkPreview.remove}
          palette={palette}
        />
      )}
      {showTools && (
        <ComposerMode mode={mode} isOffline={isOffline} switchMode={switchMode} palette={palette} />
      )}
      {!isNote && isOffline && (
        <Text style={[styles.connectionHint, { color: palette.amber }]}>
          {t("mobileOfflineReplyHint")}
        </Text>
      )}
      {isNote && noteError && !isOffline && (
        <Text accessibilityRole="alert" style={[styles.noteError, { color: palette.noteInk }]}>
          {noteError}
        </Text>
      )}
      <View>
        {toolsOpen && (
          <ComposerToolbar
            palette={palette}
            hasUploads={hasUploads}
            isOffline={isOffline}
            formatting={formatting}
            listOpen={listOpen}
            styleState={styleState}
            showFormats={showFormats}
            applyFormat={applyFormat}
            pickFiles={attach(attachments.pickFiles)}
            pickPhotos={attach(attachments.pickPhotos)}
            takePhoto={attach(attachments.takePhoto)}
            toggleSavedReplies={toggleSavedReplies}
          />
        )}
        {toolsOpen && !formatting && hasUploads && isOffline && (
          <Text style={[styles.connectionHint, { color: palette.amber }]}>
            {t("mobileOfflinePhotoHint")}
          </Text>
        )}
        <View style={styles.row}>
          <Pressable
            accessibilityLabel={t("mobileComposerTools")}
            accessibilityRole="button"
            accessibilityState={{ expanded: toolsOpen }}
            hitSlop={{ top: 4, bottom: 4, left: 6 }}
            onPress={() => toggleTools()}
            style={({ pressed }) => [styles.chevron, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Animated.View style={{ transform: [{ rotate: chevronTurn }] }}>
              <Icon color={isNote ? palette.noteInk : palette.ink} name="down" size={22} />
            </Animated.View>
          </Pressable>
          <EnrichedTextInput
            editable={!isOff}
            accessibilityLabel={isNote ? t("mobilePrivateNoteTitle") : t("mobileReplyTo", { name })}
            defaultValue={initialHtml}
            htmlStyle={{
              a: { color: palette.blue, textDecorationLine: "underline" },
              blockquote: { borderColor: palette.line, color: palette.sub },
              code: { color: ink, backgroundColor: isNote ? palette.warm : palette.wash },
              codeblock: {
                color: ink,
                backgroundColor: isNote ? palette.warm : palette.wash,
                borderRadius: 8,
              },
              ol: { markerColor: ink },
              ul: { bulletColor: ink },
            }}
            // The editor would link "example.com" with no scheme, which the message shows as
            // Markdown. The message links web addresses itself.
            linkRegex={null}
            onBlur={() => setFocused(false)}
            onChangeHtml={(event) => changeHtml(event.nativeEvent.value)}
            onChangeSelection={({ nativeEvent: { start, end } }) => {
              // iOS counts the hidden character of an empty list line, and Android does not.
              const at = (offset: number) =>
                Platform.OS === "android" ? hiddenOffset(field.current.text, offset) : offset;
              setSelection({ start: at(start), end: at(end) });
            }}
            onChangeState={(event) => setStyleState(event.nativeEvent)}
            onFocus={() => setFocused(true)}
            placeholder={
              isNote
                ? t("mobilePrivateNotePlaceholder")
                : t("mobileReplyPlaceholder", { name: firstName })
            }
            placeholderTextColor={isNote ? palette.noteInk : palette.sub}
            ref={inputRef}
            style={{
              ...styles.input,
              backgroundColor: isNote ? palette.note : palette.paper,
              borderColor: isNote ? palette.noteInk : palette.line,
              color: ink,
              fontFamily: fonts.body,
            }}
          />
          {text.trim() !== "" && (
            <Pressable
              accessibilityLabel={t(
                isNote ? "mobileSendNote" : isOffline ? "mobileQueueReply" : "mobileSendReply",
              )}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend, busy }}
              disabled={!canSend}
              hitSlop={3}
              onPress={() => void (isNote ? sendNote() : sendReply())}
              style={({ pressed }) => [
                styles.round,
                {
                  backgroundColor: isNote ? palette.noteInk : palette.blue,
                  opacity: !canSend ? 0.5 : pressed ? 0.75 : 1,
                },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={palette.note} size="small" />
              ) : (
                <Icon
                  color={isNote ? palette.note : palette.onBlue}
                  name={isNote ? "check" : isOffline ? "clock" : "send"}
                  size={19}
                />
              )}
            </Pressable>
          )}
        </View>
      </View>
      {attachments.sheet}
    </View>
  );
}
