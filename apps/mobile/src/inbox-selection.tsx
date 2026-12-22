import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { BulkResult } from "../../operator/src/api.ts";
import { bulkToast } from "../../operator/src/bulk-toast.ts";
import { plural, type TextId, t } from "../../operator/src/text.ts";
import { Avatar } from "./common";
import { fonts } from "./fonts";
import { doneFeedback } from "./haptics";
import { Icon } from "./icon";
import { LabelsSheet } from "./labels";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";
import type { BulkAction, Conversation, Label, Member } from "./types";

/** Takes the place of the filters while conversations are selected. */
export function SelectionHeader({
  count,
  onClear,
  palette,
}: {
  count: number;
  onClear(): void;
  palette: Palette;
}) {
  return (
    <View style={[s.header, { backgroundColor: palette.paper, borderBottomColor: palette.line }]}>
      <Pressable
        accessibilityLabel={t("bulkClear")}
        accessibilityRole="button"
        onPress={onClear}
        style={({ pressed }) => [s.clear, pressed && { opacity: 0.6 }]}
      >
        <Icon color={palette.ink} name="x" size={20} />
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={[s.count, { color: palette.ink }]}>
        {t("bulkCount", { count })}
      </Text>
    </View>
  );
}

function BarButton({
  disabled,
  icon,
  label,
  onPress,
  palette,
}: {
  disabled: boolean;
  icon: Parameters<typeof Icon>[0]["name"];
  label: TextId;
  onPress(): void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.button, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
    >
      <Icon color={palette.ink} name={icon} size={21} />
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={[s.label, { color: palette.ink }]}>
        {t(label)}
      </Text>
    </Pressable>
  );
}

/** What to do with the selected conversations, in one request. */
export function SelectionBar({
  bottomInset,
  canDelete,
  canWrite,
  dockInset,
  labels,
  meId,
  members,
  onBulk,
  onDone,
  onError,
  palette,
  selected,
}: {
  bottomInset: number;
  canDelete: boolean;
  /** False in a read-only or suspended workspace, where only reading is left. */
  canWrite: boolean;
  /** The floating tab bar's height, which the bar sits above. */
  dockInset: number;
  labels: Label[];
  meId: string;
  members: Member[];
  onBulk(conversationIds: string[], change: BulkAction): Promise<BulkResult[]>;
  onDone(): void;
  onError(failure: unknown): void;
  palette: Palette;
  selected: Conversation[];
}) {
  const [isBusy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<"assign" | "label" | null>(null);

  async function run(change: BulkAction) {
    setSheet(null);
    setBusy(true);
    try {
      const results = await onBulk(
        selected.map((conversation) => conversation.id),
        change,
      );
      const { ok, sentences, values } = bulkToast(results, change.action, null);
      if (ok) doneFeedback();
      else Alert.alert(sentences.map((sentence) => t(sentence, values)).join(" "));
    } catch (failure) {
      onError(failure);
    } finally {
      setBusy(false);
      // Also after a failure, as some may have changed before it.
      onDone();
    }
  }

  const confirmDelete = () =>
    Alert.alert(plural(selected.length, "bulkDeleteOne", "bulkDeleteMany"), t("bulkDeleteText"), [
      { text: t("cancel"), style: "cancel" },
      { text: t("delete"), style: "destructive", onPress: () => void run({ action: "delete" }) },
    ]);

  const isClosedOnly = selected.every((conversation) => conversation.status === "closed");
  const assignees = [
    { id: null, name: t("handlerTeam"), pictureUrl: null },
    ...members.map((member) => ({
      id: member.id,
      name: member.id === meId ? t("mobileMemberYou", { name: member.name }) : member.name,
      pictureUrl: member.pictureUrl,
    })),
  ];
  return (
    <View
      accessibilityLabel={t("bulkBarLabel")}
      accessibilityRole="toolbar"
      style={[
        s.bar,
        { backgroundColor: palette.paper, borderTopColor: palette.line, marginBottom: dockInset },
      ]}
    >
      {!isClosedOnly && (
        <BarButton
          disabled={isBusy || !canWrite}
          icon="done"
          label="close"
          onPress={() => void run({ action: "close" })}
          palette={palette}
        />
      )}
      <BarButton
        disabled={isBusy}
        icon="check"
        label="bulkMarkRead"
        onPress={() => void run({ action: "mark_read" })}
        palette={palette}
      />
      <BarButton
        disabled={isBusy || !canWrite}
        icon="person"
        label="bulkAssign"
        onPress={() => setSheet("assign")}
        palette={palette}
      />
      <BarButton
        disabled={isBusy || !canWrite}
        icon="tag"
        label="bulkLabel"
        onPress={() => setSheet("label")}
        palette={palette}
      />
      {canDelete && (
        <BarButton
          disabled={isBusy || !canWrite}
          icon="trash"
          label="delete"
          onPress={confirmDelete}
          palette={palette}
        />
      )}
      <Sheet
        bottomInset={bottomInset}
        onClose={() => setSheet(null)}
        palette={palette}
        title={t("bulkAssign")}
        visible={sheet === "assign"}
      >
        <ScrollView contentContainerStyle={s.list} style={s.scroll}>
          {assignees.map((one) => (
            <Pressable
              accessibilityRole="button"
              key={one.id ?? "team"}
              onPress={() => void run({ action: "assign", operatorId: one.id })}
              style={({ pressed }) => [
                s.row,
                { borderBottomColor: palette.line, opacity: pressed ? 0.6 : 1 },
              ]}
            >
              {one.id === null ? (
                <View style={s.team}>
                  <Icon color={palette.sub} name="people" size={24} />
                </View>
              ) : (
                <Avatar name={one.name} palette={palette} picture={one.pictureUrl} size={36} />
              )}
              <Text numberOfLines={1} style={[s.name, { color: palette.ink }]}>
                {one.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
      <LabelsSheet
        bottomInset={bottomInset}
        isAddOnly
        isBusy={isBusy}
        labels={labels}
        onClose={() => setSheet(null)}
        onToggle={(label) => void run({ action: "label", labelId: label.id })}
        palette={palette}
        selected={labels
          .filter((label) => selected.every((one) => one.labelIds.includes(label.id)))
          .map((label) => label.id)}
        visible={sheet === "label"}
      />
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    minHeight: 54,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  clear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  count: { fontFamily: fonts.semibold, fontSize: 17 },
  bar: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  button: { flex: 1, minHeight: 50, alignItems: "center", justifyContent: "center", gap: 3 },
  label: { fontFamily: fonts.semibold, fontSize: 12 },
  scroll: { flexShrink: 1, maxHeight: 460 },
  list: { paddingHorizontal: 20, paddingBottom: 12 },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  team: { width: 36, alignItems: "center" },
  name: { flex: 1, fontFamily: fonts.medium, fontSize: 16 },
});
