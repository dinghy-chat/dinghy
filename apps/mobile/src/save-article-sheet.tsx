import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ARTICLE_TITLE_MAX } from "../../../packages/widget/src/shared.ts";
import { t } from "../../operator/src/text.ts";
import { ApiError, type DinghyApi } from "./api";
import { readableError } from "./common";
import { fonts } from "./fonts";
import { doneFeedback } from "./haptics";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";

/** What went wrong with a save. Without an answer, a second save could add a second draft. */
function saveProblem(failure: unknown): string {
  if (!(failure instanceof ApiError) || failure.status >= 500) return t("mobileArticleUnconfirmed");
  return failure.status === 404 ? t("mobileArticleUnsupported") : readableError(failure);
}

/** A good reply becomes the draft of a help article, which someone publishes on the web. */
export function SaveArticleSheet({
  api,
  body,
  bottomInset,
  isOffline,
  lockedText,
  onClose,
  onError,
  palette,
}: {
  api: Pick<DinghyApi, "addArticleDraft">;
  /** The reply to save. Null while the sheet is closed. */
  body: string | null;
  bottomInset: number;
  isOffline: boolean;
  /** Why the workspace takes no changes, or null. */
  lockedText: string | null;
  onClose(): void;
  onError(failure: unknown): void;
  palette: Palette;
}) {
  const [title, setTitle] = useState("");
  const [isSaving, setSaving] = useState(false);
  const [isSaved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two taps can come before the button shows as disabled.
  const saving = useRef(false);
  const name = title.trim();

  const close = () => {
    if (saving.current) return;
    setTitle("");
    setError(null);
    setSaved(false);
    onClose();
  };
  const save = async () => {
    if (saving.current || body === null || name === "" || isOffline || lockedText !== null) return;
    saving.current = true;
    setSaving(true);
    setError(null);
    try {
      await api.addArticleDraft(name, body);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onError(failure);
      else setError(saveProblem(failure));
      return;
    } finally {
      saving.current = false;
      setSaving(false);
    }
    doneFeedback();
    setSaved(true);
  };

  const problem = lockedText ?? (isOffline ? t("mobileArticleOffline") : error);
  const isDisabled = isSaving || name === "" || isOffline || lockedText !== null;
  return (
    <Sheet
      bottomInset={bottomInset}
      dismissible={!isSaving}
      onClose={close}
      palette={palette}
      title={t("articleFromMessageTitle")}
      visible={body !== null}
    >
      {isSaved ? (
        <View accessibilityLiveRegion="polite" style={s.body}>
          <Text accessibilityRole="alert" style={[s.help, { color: palette.ink }]}>
            {t("mobileArticleSaved")}
          </Text>
        </View>
      ) : (
        <View style={s.body}>
          <Text style={[s.help, { color: palette.sub }]}>{t("mobileArticleHelp")}</Text>
          <TextInput
            accessibilityLabel={t("articleTitle")}
            editable={!isSaving}
            maxLength={ARTICLE_TITLE_MAX}
            onChangeText={setTitle}
            onSubmitEditing={() => void save()}
            placeholder={t("articleTitlePlaceholder")}
            placeholderTextColor={palette.sub}
            returnKeyType="done"
            style={[s.field, { backgroundColor: palette.wash, color: palette.ink }]}
            value={title}
          />
          {problem !== null && (
            <Text accessibilityRole="alert" style={[s.help, { color: palette.amber }]}>
              {problem}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy: isSaving, disabled: isDisabled }}
            disabled={isDisabled}
            onPress={() => void save()}
            style={({ pressed }) => [
              s.save,
              { backgroundColor: palette.blue, opacity: isDisabled ? 0.45 : pressed ? 0.72 : 1 },
            ]}
          >
            {isSaving ? (
              <ActivityIndicator color={palette.onBlue} size="small" />
            ) : (
              <Text style={[s.saveText, { color: palette.onBlue }]}>{t("articleSaveDraft")}</Text>
            )}
          </Pressable>
        </View>
      )}
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingBottom: 18, gap: 12 },
  help: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20 },
  field: {
    minHeight: 48,
    borderRadius: 14,
    paddingHorizontal: 14,
    fontFamily: fonts.body,
    fontSize: 16,
  },
  save: { minHeight: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  saveText: { fontFamily: fonts.semibold, fontSize: 16 },
});
