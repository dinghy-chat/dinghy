import { Image } from "expo-image";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { EnrichedTextInputInstance, OnChangeStateEvent } from "react-native-enriched-html";
import { markdownText } from "../../../packages/widget/src/markdown.ts";
import { t } from "../../operator/src/text.ts";
import { messagePreview } from "./attachments";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import type { InlineFormat } from "./rich-draft";
import type { Palette } from "./theme";
import type { Message } from "./types";

export type Mode = "reply" | "note";

type IconName = Parameters<typeof Icon>[0]["name"];

/** Turns a format on or off at the selection, or for the next words typed. */
export const TOGGLE: Record<InlineFormat, (input: EnrichedTextInputInstance) => void> = {
  bold: (input) => input.toggleBold(),
  italic: (input) => input.toggleItalic(),
  code: (input) => input.toggleInlineCode(),
};

/**
 * The formats of the web composer, in the web's order: the styles that show each one as on, and
 * what it does. Code over several lines is a code block, as on the web.
 */
const FORMATS: {
  label: Parameters<typeof t>[0];
  icon: IconName;
  styles: ("bold" | "italic" | "inlineCode" | "codeBlock" | "unorderedList" | "orderedList")[];
  apply(input: EnrichedTextInputInstance, block: boolean): void;
}[] = [
  { label: "formatBold", icon: "bold", styles: ["bold"], apply: TOGGLE.bold },
  { label: "formatItalic", icon: "italic", styles: ["italic"], apply: TOGGLE.italic },
  {
    label: "formatCode",
    icon: "code",
    styles: ["inlineCode", "codeBlock"],
    apply: (input, block) => (block ? input.toggleCodeBlock() : TOGGLE.code(input)),
  },
  {
    label: "formatBulleted",
    icon: "bulletList",
    styles: ["unorderedList"],
    apply: (input) => input.toggleUnorderedList(),
  },
  {
    label: "formatNumbered",
    icon: "numberList",
    styles: ["orderedList"],
    apply: (input) => input.toggleOrderedList(),
  },
];

export function ReplyChip({
  replyingTo,
  name,
  onCancelReply,
  palette,
}: {
  replyingTo: Message;
  name: string;
  onCancelReply(): void;
  palette: Palette;
}) {
  return (
    <View style={[styles.replyChip, { backgroundColor: palette.wash }]}>
      <View style={styles.replyQuote}>
        <Text
          numberOfLines={1}
          style={[styles.replyTitle, { color: palette.blue, fontFamily: fonts.semibold }]}
        >
          {t("replyingTo", {
            name: replyingTo.fromVisitor ? name : (replyingTo.authorName ?? t("aTeammate")),
          })}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.replyText, { color: palette.sub, fontFamily: fonts.body }]}
        >
          {replyingTo.body
            ? markdownText(replyingTo.body)
            : t(replyingTo.kind === "image" ? "quoteImage" : "mobileAttachment")}
        </Text>
      </View>
      {replyingTo.attachment?.type === "image" && !replyingTo.attachment.removed && (
        <Image
          accessibilityIgnoresInvertColors
          source={messagePreview(replyingTo.id, replyingTo.attachment)}
          style={styles.replyImage}
        />
      )}
      <Pressable
        accessibilityLabel={t("cancelReply")}
        accessibilityRole="button"
        hitSlop={4}
        onPress={onCancelReply}
        style={styles.replyClose}
      >
        <Icon color={palette.sub} name="x" size={16} />
      </Pressable>
    </View>
  );
}

export function ComposerMode({
  mode,
  isOffline,
  switchMode,
  palette,
}: {
  mode: Mode;
  isOffline: boolean;
  switchMode(mode: Mode): void;
  palette: Palette;
}) {
  const isNote = mode === "note";
  return (
    <View style={styles.tools}>
      <View
        accessibilityRole="radiogroup"
        style={[styles.segment, { backgroundColor: isNote ? palette.warm : palette.wash }]}
      >
        {(["reply", "note"] as const).map((option) => {
          const selected = option === mode;
          return (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              hitSlop={{ top: 7, bottom: 7 }}
              key={option}
              onPress={() => switchMode(option)}
              style={[
                styles.segmentItem,
                selected && {
                  backgroundColor: option === "note" ? palette.note : palette.paper,
                },
                selected && styles.segmentOn,
              ]}
            >
              {option === "note" && (
                <Icon color={selected ? palette.noteInk : palette.sub} name="lock" size={12} />
              )}
              <Text
                style={[
                  styles.segmentText,
                  {
                    color: selected
                      ? option === "note"
                        ? palette.noteInk
                        : palette.ink
                      : palette.sub,
                    fontFamily: fonts.semibold,
                  },
                ]}
              >
                {option === "note" ? t("mobileNoteMode") : t("mobileReplyMode")}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {isNote && (
        <Text style={[styles.noteHint, { color: palette.noteInk, fontFamily: fonts.medium }]}>
          {t(isOffline ? "mobileOfflineNoteHint" : "mobileNoteModeHint")}
        </Text>
      )}
    </View>
  );
}

export type ComposerFormat = (typeof FORMATS)[number];

export function ComposerToolbar({
  palette,
  hasUploads,
  isOffline,
  formatting,
  listOpen,
  styleState,
  showFormats,
  applyFormat,
  pickFiles,
  pickPhotos,
  takePhoto,
  toggleSavedReplies,
}: {
  palette: Palette;
  /** Photos and files can go: a reply, in a workspace that takes them. */
  hasUploads: boolean;
  isOffline: boolean;
  formatting: boolean;
  listOpen: boolean;
  styleState: OnChangeStateEvent | null;
  showFormats(show: boolean): void;
  applyFormat(format: ComposerFormat): void;
  pickFiles(): void;
  pickPhotos(): void;
  takePhoto(): void;
  toggleSavedReplies(): void;
}) {
  return (
    <View style={styles.toolRow}>
      {formatting ? (
        <>
          <ToolButton
            icon="back"
            label={t("mobileComposerToolsBack")}
            onPress={() => showFormats(false)}
            palette={palette}
          />
          {FORMATS.map((format) => (
            <ToolButton
              icon={format.icon}
              key={format.label}
              label={t(format.label)}
              on={format.styles.some((style) => styleState?.[style].isActive === true)}
              onPress={() => applyFormat(format)}
              palette={palette}
            />
          ))}
        </>
      ) : (
        <>
          {hasUploads && (
            <>
              <ToolButton
                disabled={isOffline}
                icon="image"
                label={t("mobilePhotoTool")}
                onPress={pickPhotos}
                palette={palette}
                shown
              />
              <ToolButton
                disabled={isOffline}
                icon="camera"
                label={t("mobileCameraTool")}
                onPress={takePhoto}
                palette={palette}
                shown
              />
              <ToolButton
                disabled={isOffline}
                icon="file"
                label={t("mobileFileTool")}
                onPress={pickFiles}
                palette={palette}
                shown
              />
            </>
          )}
          <ToolButton
            expanded={listOpen}
            icon="savedReply"
            label={t("mobileUseSavedReply")}
            onPress={toggleSavedReplies}
            palette={palette}
            shown
          />
          <ToolButton
            icon="format"
            label={t("formatTools")}
            onPress={() => showFormats(true)}
            palette={palette}
            shown
          />
        </>
      )}
    </View>
  );
}

/**
 * A button of the tools row. With `shown`, its name shows next to its icon. A format button shows
 * only its icon, and its name is for VoiceOver. An open list or a format that is `on` at the caret
 * shows as lit.
 */
function ToolButton({
  disabled = false,
  expanded,
  icon,
  label,
  on,
  onPress,
  palette,
  shown = false,
}: {
  disabled?: boolean;
  expanded?: boolean;
  icon: IconName;
  label: string;
  on?: boolean;
  onPress(): void;
  palette: Palette;
  shown?: boolean;
}) {
  const lit = on ?? expanded ?? false;
  const color = lit ? palette.blue : palette.ink;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole={on === undefined ? "button" : "togglebutton"}
      accessibilityState={{ disabled, checked: on, expanded }}
      disabled={disabled}
      hitSlop={{ top: 4, bottom: 4 }}
      onPress={onPress}
      style={({ pressed }) => [
        shown ? styles.tool : styles.iconTool,
        {
          backgroundColor: lit || pressed ? palette.tint : palette.wash,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Icon color={color} name={icon} size={17} />
      {shown && (
        <Text style={[styles.toolText, { color, fontFamily: fonts.semibold }]}>{label}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The row wraps at large text and on narrow phones, so every name stays whole.
  toolRow: {
    paddingBottom: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },

  tools: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
  segment: { flexDirection: "row", borderRadius: 999, padding: 3 },
  segmentItem: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    borderRadius: 999,
  },
  segmentOn: {
    shadowColor: "#0b2239",
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  segmentText: { fontSize: 13, lineHeight: 17 },
  noteHint: { flex: 1, fontSize: 13, lineHeight: 17, marginLeft: 4 },
  tool: {
    flexShrink: 1,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 11,
    paddingRight: 14,
    borderRadius: 999,
  },
  iconTool: {
    minWidth: 44,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
  },
  toolText: { flexShrink: 1, fontSize: 13.5, lineHeight: 18 },
  replyChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 14,
    paddingLeft: 12,
    paddingRight: 2,
    paddingVertical: 4,
  },
  replyQuote: { flex: 1, minWidth: 0, paddingVertical: 3 },
  replyImage: { width: 34, height: 34, borderRadius: 7 },
  replyTitle: { fontSize: 12.5, lineHeight: 16 },
  replyText: { fontSize: 13, lineHeight: 17 },
  replyClose: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
});

export const composerStyles = StyleSheet.create({
  composer: {
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  round: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    flex: 1,
    minHeight: 38,
    // Six lines of 21 pt, then the field scrolls.
    maxHeight: 6 * 21 + 17,
    borderRadius: 19,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 8,
    fontSize: 16,
    lineHeight: 21,
  },
  connectionHint: { paddingHorizontal: 4, fontSize: 13, fontFamily: fonts.medium },
  // A bare chevron, as wide as the field is tall, so it lines up with a one-line field.
  chevron: { width: 30, height: 38, alignItems: "center", justifyContent: "center" },
  noteError: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 18, paddingHorizontal: 4 },
});
