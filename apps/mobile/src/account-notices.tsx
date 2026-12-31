import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { dayAndTime } from "../../operator/src/format.ts";
import { t } from "../../operator/src/text.ts";
import { ApiError, type DinghyApi } from "./api";
import { fonts } from "./fonts";
import type { Palette } from "./theme";
import { repliesOffReason } from "./thread-logic";
import type { Me, Workspace } from "./types";

const TRIAL_NOTICE_MS = 3 * 24 * 60 * 60_000;

type Notice = { text: string; action?: "cancelRemoval" | "resumeBots" };

export function accountNotices(me: Me, workspace: Workspace | null, now: number): Notice[] {
  const notices: Notice[] = [];
  if (me.removalCompletesAt) {
    notices.push({
      text: t("removalBanner", { date: dayAndTime(me.removalCompletesAt) }),
      action: "cancelRemoval",
    });
  }
  if (!workspace) return notices;
  const { trial, role } = workspace;
  const reason = repliesOffReason(workspace, false);
  if (reason) {
    notices.push({ text: t(reason) });
  } else {
    const until = trial?.emailsWaitUntil;
    if (until && Date.parse(until) > now) {
      notices.push({ text: t("mobileEmailsWait", { date: dayAndTime(until) }) });
    }
    const ends = trial?.endsAt;
    if (
      role === "owner" &&
      ends &&
      Date.parse(ends) > now &&
      Date.parse(ends) - now <= TRIAL_NOTICE_MS
    ) {
      notices.push({ text: t("trialEndsSoonShort", { date: dayAndTime(ends) }) });
    }
    if (workspace.botsPaused) {
      const by = workspace.botsPausedBy;
      notices.push({
        text: by ? t("mobileBotsPausedBy", { name: by }) : t("botsPausedBanner"),
        ...(role !== "member" && { action: "resumeBots" as const }),
      });
    }
  }
  return notices;
}

export function AccountNotices({
  api,
  me,
  workspace,
  palette,
  onRefresh,
  onError,
}: {
  api: DinghyApi;
  me: Me;
  workspace: Workspace | null;
  palette: Palette;
  onRefresh(): Promise<void>;
  onError(failure: unknown): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const notices = accountNotices(me, workspace, Date.now());
  if (!notices.length) return null;
  const act = async (action: NonNullable<Notice["action"]>) => {
    if (busy) return;
    setBusy(true);
    try {
      await api[action]();
      await onRefresh();
    } catch (error) {
      // Another device may already have cancelled the request.
      if (action === "cancelRemoval" && error instanceof ApiError && error.status === 409) {
        await onRefresh();
      } else await onError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      style={[s.list, { backgroundColor: palette.warm }]}
      keyboardShouldPersistTaps="handled"
    >
      {notices.map(({ text, action }) => (
        <View key={text} style={s.notice}>
          <Text accessibilityLiveRegion="polite" style={[s.text, { color: palette.ink }]}>
            {text}
          </Text>
          {action && (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              accessibilityState={{ busy, disabled: busy }}
              style={({ pressed }) => [s.button, { opacity: busy || pressed ? 0.55 : 1 }]}
              onPress={() => void act(action)}
            >
              <Text style={[s.action, { color: palette.blue }]}>
                {t(action === "cancelRemoval" ? "removalCancel" : "botsResume")}
              </Text>
            </Pressable>
          )}
        </View>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  list: { flexGrow: 0, maxHeight: "28%" },
  notice: {
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 12,
  },
  text: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 19,
    flexGrow: 1,
    flexBasis: 190,
    paddingVertical: 8,
  },
  button: { minHeight: 44, justifyContent: "center" },
  action: { fontFamily: fonts.semibold, fontSize: 14 },
});
