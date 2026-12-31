import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { markdownText } from "../../../packages/widget/src/markdown.ts";
import { t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import type { Palette } from "./theme";
import { savedReplyPreview } from "./thread-logic";
import type { HelpArticle, SavedReply } from "./types";

type ArticleSearch = {
  articles: HelpArticle[];
  error: string | null;
  isLoading: boolean;
  onPick(article: HelpArticle): void;
  onQuery(query: string): void;
  onRetry(): void;
  query: string;
};

/** Why a list could not load, and a button that tries again. */
function LoadProblem({
  onRetry,
  palette,
  text,
}: {
  onRetry(): void;
  palette: Palette;
  text: string;
}) {
  return (
    <View style={styles.state}>
      <Text style={[styles.note, { color: palette.sub }]}>{text}</Text>
      <Pressable accessibilityRole="button" onPress={onRetry} style={styles.retry}>
        <Text style={{ color: palette.blue, fontFamily: fonts.semibold, fontSize: 14 }}>
          {t("mobileReloadSavedReplies")}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * The saved replies above the composer, opened by `/` or by the Saved tool. A tap inserts one. The
 * tool's list also has a search, which finds the help articles too.
 */
export function SavedReplyList({
  error,
  highlightFirst,
  loading,
  onClose,
  onPick,
  onRetry,
  palette,
  replies,
  search,
  total,
}: {
  error: string | null;
  /** While `/` is typed, the first match is the likely pick, as on the web. */
  highlightFirst: boolean;
  loading: boolean;
  onClose(): void;
  onPick(reply: SavedReply): void;
  onRetry(): void;
  palette: Palette;
  replies: SavedReply[];
  /** Null while `/` is typed, which finds saved replies only. */
  search: ArticleSearch | null;
  /** How many saved replies the team has, to tell "none yet" from "none match". */
  total: number;
}) {
  const isSearching = search !== null && search.query.trim() !== "";
  const hasOthers =
    search !== null && (search.articles.length > 0 || search.isLoading || search.error !== null);
  const emptyText = isSearching
    ? t("mobilePickerNone")
    : total === 0
      ? t("mobileSavedRepliesEmpty")
      : t("pickerNoSavedReplies");
  return (
    <View style={[styles.card, { backgroundColor: palette.sheet, borderColor: palette.line }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: palette.sub, fontFamily: fonts.semibold }]}>
          {t(search === null ? "mobileUseSavedReply" : "pickerSavedReplies")}
        </Text>
        <Pressable
          accessibilityLabel={t("mobileDismiss")}
          accessibilityRole="button"
          hitSlop={6}
          onPress={onClose}
          style={styles.close}
        >
          <Icon color={palette.sub} name="x" size={16} />
        </Pressable>
      </View>
      {search !== null && (
        <TextInput
          accessibilityLabel={t("pickerSearch")}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={search.onQuery}
          placeholder={t("pickerSearch")}
          placeholderTextColor={palette.sub}
          returnKeyType="search"
          style={[styles.search, { backgroundColor: palette.wash, color: palette.ink }]}
          value={search.query}
        />
      )}
      <ScrollView
        keyboardShouldPersistTaps="always"
        style={search === null ? styles.scroll : styles.scrollUnderSearch}
      >
        {loading ? (
          <ActivityIndicator color={palette.blue} style={styles.state} />
        ) : error ? (
          <LoadProblem
            onRetry={onRetry}
            palette={palette}
            text={`${t("mobileSavedRepliesLoadFailed")} ${error}`}
          />
        ) : replies.length === 0 ? (
          !(isSearching && hasOthers) && (
            <Text style={[styles.note, styles.state, { color: palette.sub }]}>{emptyText}</Text>
          )
        ) : (
          replies.map((reply, index) => (
            <Pressable
              accessibilityHint={markdownText(reply.body)}
              accessibilityLabel={t("mobileInsertSavedReply", { shortcut: reply.shortcut })}
              accessibilityRole="button"
              key={reply.id}
              onPress={() => onPick(reply)}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor:
                    pressed || (highlightFirst && index === 0) ? palette.wash : "transparent",
                  borderTopColor: palette.line,
                  borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[styles.shortcut, { color: palette.blue, fontFamily: fonts.semibold }]}
              >
                /{reply.shortcut}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.preview, { color: palette.sub, fontFamily: fonts.body }]}
              >
                {savedReplyPreview(reply)}
              </Text>
            </Pressable>
          ))
        )}
        {search?.articles.map((article) => (
          <Pressable
            accessibilityHint={t("pickerArticle")}
            accessibilityLabel={t("mobileInsertArticle", { title: article.title })}
            accessibilityRole="button"
            key={article.id}
            onPress={() => search.onPick(article)}
            style={({ pressed }) => [
              styles.row,
              {
                backgroundColor: pressed ? palette.wash : "transparent",
                borderTopColor: palette.line,
                borderTopWidth: StyleSheet.hairlineWidth,
              },
            ]}
          >
            <Icon color={palette.blue} name="book" size={18} />
            <Text
              numberOfLines={2}
              style={[styles.preview, { color: palette.ink, fontFamily: fonts.medium }]}
            >
              {article.title}
            </Text>
          </Pressable>
        ))}
        {search?.isLoading && !loading && (
          <ActivityIndicator color={palette.blue} style={styles.state} />
        )}
        {search != null && search.error !== null && (
          <LoadProblem
            onRetry={search.onRetry}
            palette={palette}
            text={`${t("mobileArticlesLoadFailed")} ${search.error}`}
          />
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    shadowColor: "#0b2239",
    shadowOpacity: 0.16,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  head: { flexDirection: "row", alignItems: "center", paddingLeft: 14, minHeight: 36 },
  title: { flex: 1, fontSize: 12.5, lineHeight: 16 },
  close: { width: 40, height: 36, alignItems: "center", justifyContent: "center" },
  search: {
    minHeight: 40,
    borderRadius: 20,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 14,
    fontFamily: fonts.body,
    fontSize: 15,
  },
  scroll: { maxHeight: 232 },
  // The card keeps its height, which a small phone has room for above the keyboard.
  scrollUnderSearch: { maxHeight: 186 },
  row: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  shortcut: { minWidth: 84, maxWidth: 140, fontSize: 14, lineHeight: 19 },
  preview: { flex: 1, fontSize: 14, lineHeight: 19 },
  state: { paddingHorizontal: 14, paddingVertical: 16 },
  note: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19 },
  retry: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
});
