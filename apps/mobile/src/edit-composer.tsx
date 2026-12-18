import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { EnrichedTextInput } from "react-native-enriched-html";
import { t } from "../../operator/src/text.ts";
import { ApiError, type DinghyApi } from "./api";
import { readableError } from "./common";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { editAvailability, editBody } from "./message-state";
import { draftHtml, draftMarkdown } from "./rich-draft";
import type { Palette } from "./theme";
import type { Message, ReplyReceipts } from "./types";

/** The edit lives outside the recycled message row and never writes to the reply or note draft. */
export function EditComposer({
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
  // Keep the source if the rich field would rewrite it, e.g. a list starting at 5.
  const [html] = useState(() => {
    const value = draftHtml(initial);
    return draftMarkdown(value).markdown === initial ? value : null;
  });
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
          onPress={onClose}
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
          disabled={blocked}
          onPress={() => void save()}
          style={({ pressed }) => [s.action, { opacity: blocked ? 0.45 : pressed ? 0.7 : 1 }]}
        >
          <Text style={[s.save, { color: palette.onBlue, backgroundColor: palette.blue }]}>
            {saving ? t("mobileSavingChanges") : t("saveEdit")}
          </Text>
        </Pressable>
      </View>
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
  action: { minHeight: 44, minWidth: 64, alignItems: "center", justifyContent: "center" },
  cancel: { fontFamily: fonts.medium, fontSize: 15 },
  save: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    borderRadius: 17,
    overflow: "hidden",
    paddingVertical: 7,
    paddingHorizontal: 16,
  },
  pressed: { opacity: 0.6 },
  field: {
    minHeight: 48,
    maxHeight: 7 * 22 + 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontFamily: fonts.body,
    fontSize: 16,
    lineHeight: 22,
    borderWidth: 1,
    borderRadius: 18,
  },
  error: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19, paddingHorizontal: 4 },
});
