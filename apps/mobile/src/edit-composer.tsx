import { PostHogMaskView } from "posthog-react-native";
import { type Ref, useImperativeHandle, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { EnrichedTextInput } from "react-native-enriched-html";
import { t } from "../../operator/src/text.ts";
import { ApiError, type DinghyApi } from "./api";
import { readableError } from "./common";
import { useCopy } from "./contact-parts";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { editAvailability, editBody } from "./message-state";
import { draftMarkdown, editableHtml } from "./rich-draft";
import type { Palette } from "./theme";
import type { Message, ReplyReceipts } from "./types";

export function EditComposer({
  ref,
  api,
  bottomInset,
  original,
  current,
  receipts,
  meId,
  canWrite,
  palette,
  onChanged,
  onClose,
  onError,
}: {
  ref: Ref<(afterClose?: () => void) => void>;
  api: DinghyApi;
  bottomInset: number;
  original: Message;
  current: Message | undefined;
  receipts: ReplyReceipts | null;
  meId: string;
  canWrite: boolean;
  palette: Palette;
  onChanged(): void;
  onClose(): void;
  onError(error: unknown): void;
}) {
  const initial = original.body ?? "";
  const [draft, setDraft] = useState(initial);
  const [html] = useState(() => editableHtml(initial));
  const { copy, copied } = useCopy();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tooLate, setTooLate] = useState(false);
  const availability = current
    ? editAvailability(current, meId, receipts, canWrite)
    : "unavailable";
  const conflict =
    tooLate || availability === "read" || availability === "emailed"
      ? t("mobileEditTooLate")
      : availability === "unavailable" || current?.body !== initial
        ? t("mobileEditChanged")
        : "";
  const body = editBody(initial, current?.body ?? null, draft);
  const blocked = saving || body === null || Boolean(conflict);
  const note = original.kind === "note";
  const title = t(note ? "mobileEditNoteTitle" : "mobileEditMessageTitle");
  const ink = note ? palette.noteInk : palette.ink;
  const change = (value: string) => {
    setDraft(value);
    setError("");
  };
  const cancel = (afterClose?: () => void) => {
    if (saving) return;
    const discard = () => {
      onClose();
      afterClose?.();
    };
    if (draft.trim() === initial.trim()) return discard();
    Alert.alert(t("mobileDiscardEdit"), undefined, [
      { text: t("mobileKeepEditing"), style: "cancel" },
      { text: t("discardUnsent"), style: "destructive", onPress: discard },
    ]);
  };
  useImperativeHandle(ref, () => cancel);
  const save = async () => {
    if (blocked || !current) return;
    setSaving(true);
    setError("");
    try {
      await api.editMessage(current.conversationId, current.id, body, note ? current.mentions : []);
      onClose();
      onChanged();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onError(failure);
      else if (failure instanceof ApiError && failure.code === "message_seen") {
        setTooLate(true);
        onChanged();
      } else setError(readableError(failure));
    } finally {
      setSaving(false);
    }
  };
  const field = {
    accessibilityLabel: title,
    autoFocus: true,
    editable: !saving,
    style: { ...s.field, color: ink, borderColor: note ? palette.noteInk : palette.line },
  };
  return (
    <View
      style={[
        s.editor,
        {
          backgroundColor: note ? palette.note : palette.paper,
          borderTopColor: palette.line,
          paddingBottom: bottomInset,
        },
      ]}
    >
      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => cancel()}
          style={({ pressed }) => [s.action, pressed && s.pressed]}
        >
          <Text style={[s.cancel, { color: palette.blue }]}>{t("cancel")}</Text>
        </Pressable>
        <View style={s.heading}>
          <Icon name={note ? "lock" : "pencil"} color={ink} size={16} />
          <Text accessibilityRole="header" style={[s.title, { color: ink }]}>
            {title}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={conflict ? !draft.trim() : blocked}
          onPress={() => (conflict ? copy(draft) : void save())}
          style={({ pressed }) => [
            s.action,
            { opacity: blocked && !conflict ? 0.45 : pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={[s.save, { color: palette.onBlue, backgroundColor: palette.blue }]}>
            {conflict
              ? t(copied ? "copied" : "copy")
              : saving
                ? t("mobileSavingChanges")
                : t("saveEdit")}
          </Text>
        </Pressable>
      </View>
      <PostHogMaskView>
        {html === null ? (
          <TextInput
            {...field}
            value={draft}
            multiline
            textAlignVertical="top"
            onChangeText={change}
          />
        ) : (
          <EnrichedTextInput
            {...field}
            defaultValue={html}
            linkRegex={null}
            onChangeHtml={({ nativeEvent }) => change(draftMarkdown(nativeEvent.value).markdown)}
          />
        )}
      </PostHogMaskView>
      {(conflict || error) !== "" && (
        <Text accessibilityRole="alert" style={[s.error, { color: palette.danger }]}>
          {conflict || error}
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  editor: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 2,
    gap: 4,
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 6 },
  heading: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
  },
  title: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 16 },
  action: { minHeight: 44, minWidth: 76, alignItems: "center", justifyContent: "center" },
  cancel: { fontFamily: fonts.medium, fontSize: 15 },
  save: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    borderRadius: 17,
    overflow: "hidden",
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  pressed: { opacity: 0.6 },
  field: {
    minHeight: 48,
    maxHeight: 7 * 22 + 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
    lineHeight: 22,
    borderWidth: 1,
    borderRadius: 18,
  },
  error: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19, paddingHorizontal: 4 },
});
