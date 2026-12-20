import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import type { TabPage } from "./common";
import { fonts } from "./fonts";
import type { Palette } from "./theme";
import { useReplayChoice } from "./use-replay-choice";
import { useScreenAnalytics } from "./use-screen-analytics";

// The two native screens share one recorder, even while a chat covers the tabs.
export function useReplayNotice(
  origin: string,
  operatorId: string | undefined,
  isForeground: boolean,
  isOffline: boolean,
  tab: TabPage | "contact",
  threadKey: string | undefined,
  palette: Palette,
) {
  const replay = useReplayChoice(origin, operatorId, isForeground);
  useScreenAnalytics(replay?.project ?? null, isForeground, isOffline, tab, threadKey);
  return {
    replayEnabled: Boolean(replay?.project),
    notice: replay && replayNotice(replay, tab, threadKey, palette),
  };
}

function replayNotice(
  replay: NonNullable<ReturnType<typeof useReplayChoice>>,
  tab: TabPage | "contact",
  threadKey: string | undefined,
  palette: Palette,
) {
  const { choice, choose } = replay;
  if (choice === "allow") {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => choose("decline")}
        style={[styles.row, { backgroundColor: palette.wash }]}
      >
        <View style={[styles.dot, { backgroundColor: palette.danger }]} />
        <Text style={[styles.label, { color: palette.ink }]}>{t("mobileReplayOn")}</Text>
        <Text style={[styles.action, { color: palette.blue }]}>{t("mobileReplayStop")}</Text>
      </Pressable>
    );
  }
  if (threadKey || (tab !== "settings" && tab !== "inbox")) return null;
  if (choice === "decline") {
    if (tab !== "settings") return null;
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => choose("ask")}
        style={[styles.row, { backgroundColor: palette.wash }]}
      >
        <Text style={[styles.label, { color: palette.ink }]}>{t("mobileReplayOff")}</Text>
        <Text style={[styles.action, { color: palette.blue }]}>{t("mobileReplayReview")}</Text>
      </Pressable>
    );
  }
  return (
    <View style={[styles.prompt, { backgroundColor: palette.tint }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: palette.ink }]}>
        {t("mobileReplayTitle")}
      </Text>
      <Text style={[styles.body, { color: palette.ink }]}>{t("mobileReplayDetail")}</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={() => choose("decline")}
          style={styles.button}
        >
          <Text style={[styles.action, { color: palette.blue }]}>{t("mobileReplayDecline")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => choose("allow")} style={styles.button}>
          <Text style={[styles.action, { color: palette.blue }]}>{t("mobileReplayAllow")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 16 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: { flex: 1, fontFamily: fonts.semibold, fontSize: 14 },
  prompt: { paddingHorizontal: 18, paddingTop: 14, gap: 4 },
  title: { fontFamily: fonts.displayBold, fontSize: 18 },
  body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 20 },
  actions: { flexDirection: "row", justifyContent: "space-between" },
  button: { minHeight: 44, justifyContent: "center" },
  action: { fontFamily: fonts.bold, fontSize: 15 },
});
