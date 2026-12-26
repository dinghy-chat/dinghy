import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { LabelPill } from "./labels";
import type { Palette } from "./theme";
import type { Label } from "./types";
import { type LiveTyping, useTyping } from "./use-changes";

/** A line under the conversation's header, with one thing to do about it. */
export function ThreadNotice({
  action,
  icon,
  isBusy = false,
  isCalm = false,
  palette,
  text,
}: {
  action?: { label: string; run(): void };
  icon: Parameters<typeof Icon>[0]["name"];
  isBusy?: boolean;
  /** Nothing to act on, so it does not ask for attention. */
  isCalm?: boolean;
  palette: Palette;
  text: string;
}) {
  const color = isCalm ? palette.sub : palette.amber;
  return (
    <View
      style={[
        s.notice,
        {
          backgroundColor: isCalm ? palette.paper : palette.warm,
          borderTopColor: palette.line,
        },
      ]}
    >
      <Icon color={color} name={icon} size={15} />
      <Text numberOfLines={1} style={[s.text, { color }]}>
        {text}
      </Text>
      {action && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: isBusy }}
          disabled={isBusy}
          hitSlop={{ top: 2, bottom: 2, left: 8, right: 8 }}
          onPress={action.run}
          style={({ pressed }) => [s.action, { opacity: isBusy ? 0.45 : pressed ? 0.6 : 1 }]}
        >
          <Text style={[s.link, { color: palette.blue }]}>{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** The conversation's labels under its header. A tap opens the list to change them. */
export function ThreadLabels({
  labels,
  onPress,
  palette,
}: {
  labels: Label[];
  onPress(): void;
  palette: Palette;
}) {
  if (labels.length === 0) return null;
  return (
    <ScrollView
      contentContainerStyle={s.labels}
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={s.labelRow}
    >
      <Pressable
        accessibilityLabel={`${t("labelsTitle")}: ${labels.map((label) => label.name).join(", ")}`}
        accessibilityRole="button"
        hitSlop={6}
        onPress={onPress}
        style={s.labels}
      >
        {labels.map((label) => (
          <LabelPill color={label.color} key={label.id} name={label.name} palette={palette} />
        ))}
      </Pressable>
    </ScrollView>
  );
}

/** Under the newest message: what the visitor types right now, or that a bot does. */
export function TypingLine({
  conversationId,
  live,
  palette,
}: {
  conversationId: string;
  live: LiveTyping;
  palette: Palette;
}) {
  const typing = useTyping(live, conversationId);
  if (typing === null) return null;
  const isVisitor = typing.kind === "visitor";
  return (
    <View
      accessibilityLabel={
        isVisitor ? t("visitorTypingLabel") : t("botTyping", { name: typing.name })
      }
      accessible
      style={[s.typing, isVisitor ? s.typingIn : s.typingOut, { backgroundColor: palette.wash }]}
    >
      <Text style={[s.typingText, { color: palette.sub }]}>
        {isVisitor ? `${typing.draft} …` : t("botTyping", { name: typing.name })}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  notice: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1, fontFamily: fonts.medium, fontSize: 13.5, lineHeight: 18 },
  action: { minHeight: 40, justifyContent: "center", paddingHorizontal: 8 },
  link: { fontFamily: fonts.semibold, fontSize: 13.5, lineHeight: 18 },
  labelRow: { flexGrow: 0 },
  labels: { flexDirection: "row", gap: 6, paddingHorizontal: 8, paddingBottom: 4 },
  typing: {
    maxWidth: "88%",
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 6,
  },
  typingIn: { alignSelf: "flex-start", borderBottomLeftRadius: 4 },
  typingOut: { alignSelf: "flex-end", borderBottomRightRadius: 4 },
  typingText: { fontFamily: fonts.body, fontSize: 15, lineHeight: 20, fontStyle: "italic" },
});
