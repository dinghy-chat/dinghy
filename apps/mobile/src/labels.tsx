import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import type { DinghyApi } from "./api";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { Sheet } from "./sheet";
import { night, type Palette } from "./theme";
import type { Label, LabelColor } from "./types";

type Tone = { soft: string; ink: string };

// The web's label pills (`[data-color]` in apps/operator/public/app.css), so a label looks the same
// on both.
const labelTones: Record<"day" | "night", Record<LabelColor, Tone>> = {
  day: {
    gray: { soft: "#eceae4", ink: "#4a5565" },
    red: { soft: "#fde3e1", ink: "#a8261d" },
    orange: { soft: "#fde8d6", ink: "#9a4a0b" },
    yellow: { soft: "#faf0c8", ink: "#7a5b00" },
    green: { soft: "#dcf1e4", ink: "#17703f" },
    teal: { soft: "#d8f0ef", ink: "#0f6a68" },
    blue: { soft: "#e0eaff", ink: "#1d55c4" },
    purple: { soft: "#ece4fb", ink: "#6237b3" },
  },
  night: {
    gray: { soft: "#26323f", ink: "#c3ccd6" },
    red: { soft: "#4a2226", ink: "#ff9d95" },
    orange: { soft: "#4a2f1b", ink: "#ffb77a" },
    yellow: { soft: "#43391a", ink: "#ffd96b" },
    green: { soft: "#1c3a2b", ink: "#7fdca5" },
    teal: { soft: "#183a3a", ink: "#7fd8d4" },
    blue: { soft: "#1b2f50", ink: "#9cc3ff" },
    purple: { soft: "#33264d", ink: "#c9adff" },
  },
};

export const labelTone = (palette: Palette, color: LabelColor): Tone =>
  labelTones[palette === night ? "night" : "day"][color];

export function sortedLabels(labels: Label[]): Label[] {
  return [...labels].sort((left, right) => left.name.localeCompare(right.name));
}

export function LabelPill({
  color,
  name,
  palette,
  large = false,
}: {
  color: LabelColor;
  name: string;
  palette: Palette;
  large?: boolean;
}) {
  const tone = labelTone(palette, color);
  return (
    <View style={[s.pill, large && s.pillLarge, { backgroundColor: tone.soft }]}>
      <View style={[s.pillDot, { backgroundColor: tone.ink }]} />
      <Text style={[s.pillText, large && s.pillTextLarge, { color: tone.ink }]}>{name}</Text>
    </View>
  );
}

/** The workspace's labels, loaded again when `version` goes up. Empty until they come. */
export function useLabels(api: DinghyApi, version: number): Label[] {
  const [loaded, setLoaded] = useState<{ api: DinghyApi; labels: Label[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  useEffect(() => {
    let isCurrent = true;
    api.labels().then(
      ({ labels }) => {
        if (isCurrent) setLoaded({ api, labels: sortedLabels(labels) });
      },
      // The rows show without their labels, and the next change of the workspace tries again.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [api, version]);
  return loaded?.api === api ? loaded.labels : NO_LABELS;
}
const NO_LABELS: Label[] = [];

/** The workspace's labels, to put on one conversation or take off, or to put on many. */
export function LabelsSheet({
  labels,
  selected,
  bottomInset,
  isBusy,
  isAddOnly = false,
  onClose,
  onToggle,
  palette,
  visible,
}: {
  labels: Label[];
  /** The labels it has now. */
  selected: string[];
  bottomInset: number;
  isBusy: boolean;
  /** For many conversations: a label that all of them have cannot come off here. */
  isAddOnly?: boolean;
  onClose(): void;
  onToggle(label: Label, added: boolean): void;
  palette: Palette;
  visible: boolean;
}) {
  return (
    <Sheet
      bottomInset={bottomInset}
      onClose={onClose}
      palette={palette}
      title={t("labelsTitle")}
      visible={visible}
    >
      <ScrollView contentContainerStyle={s.list} style={s.scroll}>
        {labels.length === 0 && (
          <Text style={[s.none, { color: palette.sub }]}>{t("labelsPageNone")}</Text>
        )}
        {labels.map((label) => {
          const isOn = selected.includes(label.id);
          const isDisabled = isBusy || (isAddOnly && isOn);
          return (
            <Pressable
              accessibilityLabel={label.name}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isOn, disabled: isDisabled }}
              disabled={isDisabled}
              key={label.id}
              onPress={() => onToggle(label, !isOn)}
              style={({ pressed }) => [
                s.row,
                { borderBottomColor: palette.line, opacity: pressed || isDisabled ? 0.6 : 1 },
              ]}
            >
              <LabelPill color={label.color} large name={label.name} palette={palette} />
              {isOn && <Icon color={palette.blue} name="check" size={20} />}
            </Pressable>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}

const s = StyleSheet.create({
  pill: {
    maxWidth: "100%",
    minHeight: 28,
    borderRadius: 14,
    paddingHorizontal: 11,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  pillLarge: { minHeight: 38, borderRadius: 19, paddingHorizontal: 15, gap: 9 },
  pillDot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 14.5, lineHeight: 19 },
  pillTextLarge: { fontSize: 17, lineHeight: 22 },
  scroll: { flexShrink: 1, maxHeight: 460 },
  list: { paddingHorizontal: 20, paddingBottom: 12 },
  row: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  none: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21, paddingVertical: 24 },
});
