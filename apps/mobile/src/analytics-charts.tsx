import { useMemo, useRef, useState } from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Line, Path, Rect } from "react-native-svg";
import { weekdayNames } from "../../operator/src/format.ts";
import { plural, t } from "../../operator/src/text.ts";
import { Card } from "./analytics-card";
import {
  type Analytics,
  averageText,
  barLayout,
  calendarDay,
  chats,
  dailySummary,
  dayAt,
  heatLevel,
  peakSlot,
  twoHourSlots,
} from "./analytics-logic";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { night, type Palette } from "./theme";

const DAY_NAMES_SHORT = weekdayNames("short");
const DAY_NAMES = weekdayNames("long");
const HOUR_NAMES = Array.from({ length: 24 }, (_, hour) =>
  new Date(2024, 0, 1, hour).toLocaleTimeString([], { hour: "numeric" }),
);
const CHART_HEIGHT = 132;
const CHART_TOP = 16;
const CHART_BASE = CHART_HEIGHT - 2;

// The operator web app's tokens (app.css): the night sky of the pixel scenes and the heat ramp.
const HEAT = {
  day: ["#d6e4ff", "#9dbdff", "#5b8fff", "#1f5ad6"],
  night: ["#1d3558", "#24508f", "#3a74d6", "#7fb0ff"],
};

const longDay = (date: string) =>
  calendarDay(date).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const shortDay = (date: string) =>
  calendarDay(date).toLocaleDateString([], { month: "short", day: "numeric" });
const slotName = (day: number, slot: number) =>
  t("mobileHoursSlot", {
    day: DAY_NAMES_SHORT[day] ?? "",
    from: HOUR_NAMES[slot * 2] ?? "",
    to: HOUR_NAMES[(slot * 2 + 2) % 24] ?? "",
  });

function stepAction(event: AccessibilityActionEvent): 1 | -1 | 0 {
  if (event.nativeEvent.actionName === "increment") return 1;
  if (event.nativeEvent.actionName === "decrement") return -1;
  return 0;
}

const ADJUSTABLE_ACTIONS: AccessibilityActionInfo[] = [
  { name: "increment" },
  { name: "decrement" },
];

function StepButton({
  icon,
  label,
  disabled = false,
  onPress,
  palette,
}: {
  icon: "back" | "next" | "x";
  label: string;
  disabled?: boolean;
  onPress(): void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.step,
        { backgroundColor: palette.wash, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 },
      ]}
    >
      <Icon name={icon} size={16} color={palette.ink} />
    </Pressable>
  );
}

function barPath(x: number, y: number, width: number, height: number): string {
  const r = Math.min(3, width / 2, height);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

export function DailyChart({
  perDay,
  unit,
  palette,
}: {
  perDay: { date: string; count: number }[];
  unit: "chats" | "visits";
  palette: Palette;
}) {
  const title = t(unit === "visits" ? "mobileVisitsTitle" : "mobileChartTitle");
  const amount =
    unit === "visits"
      ? (count: number) => plural(count, "statsVisitsOne", "statsVisitsMany")
      : chats;
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const summary = useMemo(() => dailySummary(perDay), [perDay]);
  const count = perDay.length;
  const layout = barLayout(count, width);
  const plot = CHART_BASE - CHART_TOP;
  const averageY = CHART_BASE - (summary.average / summary.most) * plot;
  const busiest = perDay[summary.busiest];
  const day = selected === null ? undefined : perDay[selected];

  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  const gesture = useRef({ start: 0, before: null as number | null, last: -1 });
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: (event) => {
          const index = dayAt(event.nativeEvent.locationX, width, count);
          gesture.current.start = event.nativeEvent.locationX;
          gesture.current.last = index;
          gesture.current.before = selectedNow.current;
        },
        onPanResponderMove: (_, move) => {
          if (Math.abs(move.dx) < Math.max(4, Math.abs(move.dy))) return;
          const index = dayAt(gesture.current.start + move.dx, width, count);
          if (index === gesture.current.last) return;
          gesture.current.last = index;
          setSelected(index);
        },
        onPanResponderRelease: (_, move) => {
          // A second tap on the same bar clears it.
          const tap = Math.abs(move.dx) < 4 && Math.abs(move.dy) < 4;
          if (tap) {
            const { before, last } = gesture.current;
            setSelected(before === last ? null : last);
          }
        },
      }),
    [count, width],
  );

  const step = (by: number) =>
    setSelected((current) =>
      Math.min(count - 1, Math.max(0, current === null ? (by > 0 ? 0 : count - 1) : current + by)),
    );

  const dayText = (index: number) => {
    const item = perDay[index];
    return item === undefined
      ? ""
      : t("mobileChartDay", { day: longDay(item.date), chats: amount(item.count) });
  };
  const overview =
    busiest === undefined
      ? ""
      : t("mobileChartSummary", {
          chats: amount(summary.total),
          days: count,
          average: averageText(summary.average),
          day: longDay(busiest.date),
          busiest: amount(busiest.count),
        });

  return (
    <Card title={title} palette={palette}>
      <View style={styles.readout}>
        {day === undefined || selected === null ? (
          <View style={styles.readoutText}>
            <Text style={[styles.readoutMain, { color: palette.ink }]}>
              {busiest === undefined
                ? ""
                : t("mobileChartBusiest", {
                    day: longDay(busiest.date),
                    chats: amount(busiest.count),
                  })}
            </Text>
            <Text style={[styles.readoutHint, { color: palette.sub }]}>{t("mobileChartHint")}</Text>
          </View>
        ) : (
          <>
            <StepButton
              icon="back"
              label={t("mobileChartPrevious")}
              disabled={selected === 0}
              onPress={() => step(-1)}
              palette={palette}
            />
            <Text
              accessibilityLiveRegion="polite"
              numberOfLines={1}
              style={[styles.readoutSelected, { color: palette.ink }]}
            >
              {dayText(selected)}
            </Text>
            <StepButton
              icon="next"
              label={t("mobileChartNext")}
              disabled={selected === count - 1}
              onPress={() => step(1)}
              palette={palette}
            />
            <StepButton
              icon="x"
              label={t("mobileChartClear")}
              onPress={() => setSelected(null)}
              palette={palette}
            />
          </>
        )}
      </View>
      <View style={styles.chart} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {width > 0 && (
          <Svg width={width} height={CHART_HEIGHT}>
            {perDay.map((item, index) => {
              const x = layout.x(index);
              if (item.count === 0) {
                return (
                  <Rect
                    key={item.date}
                    x={x}
                    y={CHART_BASE - 2}
                    width={layout.bar}
                    height={2}
                    fill={index === selected ? palette.blue : palette.line}
                  />
                );
              }
              const height = Math.max(3, (item.count / summary.most) * plot);
              return (
                <Path
                  key={item.date}
                  d={barPath(x, CHART_BASE - height, layout.bar, height)}
                  fill={palette.blue}
                  opacity={selected === null || selected === index ? 1 : 0.3}
                />
              );
            })}
            <Line
              x1={0}
              x2={width}
              y1={averageY}
              y2={averageY}
              stroke={palette.sub}
              strokeDasharray="4 4"
              strokeWidth={1}
            />
          </Svg>
        )}
        <Text
          style={[
            styles.averageLabel,
            { color: palette.sub, backgroundColor: palette.sheet, top: Math.max(0, averageY - 17) },
          ]}
        >
          {t("mobileChartAverage", { value: averageText(summary.average) })}
        </Text>
        <View
          {...responder.panHandlers}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={title}
          accessibilityValue={{ text: selected === null ? overview : dayText(selected) }}
          accessibilityActions={ADJUSTABLE_ACTIONS}
          onAccessibilityAction={(event) => {
            const by = stepAction(event);
            if (by !== 0) step(by);
          }}
          style={StyleSheet.absoluteFill}
        />
      </View>
      <View accessible={false} style={styles.axis}>
        {summary.axis.map((index, position) => {
          const item = perDay[index];
          return (
            <Text
              key={index}
              style={[
                styles.axisText,
                { color: palette.sub },
                position === 0
                  ? styles.axisStart
                  : position === summary.axis.length - 1
                    ? styles.axisEnd
                    : styles.axisMiddle,
              ]}
            >
              {item === undefined ? "" : shortDay(item.date)}
            </Text>
          );
        })}
      </View>
    </Card>
  );
}

export function BusiestHours({ hours, palette }: { hours: Analytics["hours"]; palette: Palette }) {
  const slots = useMemo(() => twoHourSlots(hours), [hours]);
  const peak = useMemo(() => peakSlot(slots), [slots]);
  const filled = useMemo(
    () =>
      slots.flatMap((row, day) => row.flatMap((count, slot) => (count > 0 ? [{ day, slot }] : []))),
    [slots],
  );
  const [selected, setSelected] = useState<{ day: number; slot: number } | null>(null);
  const ramp = palette === night ? HEAT.night : HEAT.day;
  const most = peak?.count ?? 1;
  const cellText = (day: number, slot: number) =>
    t("mobileHoursCell", { slot: slotName(day, slot), chats: chats(slots[day]?.[slot] ?? 0) });
  const busiest =
    peak === null
      ? ""
      : t("mobileHoursBusiest", { slot: slotName(peak.day, peak.slot), chats: chats(peak.count) });

  const step = (by: number) => {
    if (filled.length === 0) return;
    const at =
      selected === null
        ? -1
        : filled.findIndex((cell) => cell.day === selected.day && cell.slot === selected.slot);
    const next =
      at === -1 ? (by > 0 ? 0 : filled.length - 1) : (at + by + filled.length) % filled.length;
    setSelected(filled[next] ?? null);
  };

  return (
    <Card title={t("hoursTitle")} palette={palette}>
      <View style={styles.readout}>
        {selected === null ? (
          <View style={styles.readoutText}>
            <Text style={[styles.readoutMain, { color: palette.ink }]}>{busiest}</Text>
            <Text style={[styles.readoutHint, { color: palette.sub }]}>{t("mobileHoursHint")}</Text>
          </View>
        ) : (
          <>
            <Text
              accessibilityLiveRegion="polite"
              numberOfLines={1}
              style={[styles.readoutSelected, { color: palette.ink }]}
            >
              {cellText(selected.day, selected.slot)}
            </Text>
            <StepButton
              icon="x"
              label={t("mobileChartClear")}
              onPress={() => setSelected(null)}
              palette={palette}
            />
          </>
        )}
      </View>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t("hoursTitle")}
        accessibilityValue={{
          text: selected === null ? busiest : cellText(selected.day, selected.slot),
        }}
        accessibilityActions={ADJUSTABLE_ACTIONS}
        onAccessibilityAction={(event) => {
          const by = stepAction(event);
          if (by !== 0) step(by);
        }}
      >
        <View style={styles.heatAxis}>
          <View style={styles.heatDay} />
          {[0, 3, 6, 9].map((slot) => (
            <Text key={slot} numberOfLines={1} style={[styles.heatHour, { color: palette.sub }]}>
              {HOUR_NAMES[slot * 2]}
            </Text>
          ))}
        </View>
        {slots.map((row, day) => (
          <View key={DAY_NAMES[day] ?? day} style={styles.heatRow}>
            <Text style={[styles.heatDay, { color: palette.sub }]}>{DAY_NAMES_SHORT[day]}</Text>
            {row.map((count, slot) => {
              const level = heatLevel(count, most);
              const active = selected?.day === day && selected.slot === slot;
              return (
                <Pressable
                  // biome-ignore lint/suspicious/noArrayIndexKey: the slots do not move.
                  key={slot}
                  accessible={false}
                  hitSlop={1}
                  onPress={() => setSelected(active ? null : { day, slot })}
                  style={[
                    styles.heatCell,
                    {
                      backgroundColor: level === 0 ? palette.wash : ramp[level - 1],
                      borderColor: active ? palette.ink : "transparent",
                    },
                  ]}
                />
              );
            })}
          </View>
        ))}
        <View style={styles.heatLegend}>
          <Text style={[styles.heatLegendText, { color: palette.sub }]}>{t("hoursFewer")}</Text>
          {ramp.map((color) => (
            <View key={color} style={[styles.heatSwatch, { backgroundColor: color }]} />
          ))}
          <Text style={[styles.heatLegendText, { color: palette.sub }]}>{t("hoursMore")}</Text>
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  readout: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  readoutText: { flex: 1 },
  readoutMain: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19 },
  readoutHint: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  readoutSelected: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 20,
    textAlign: "center",
  },
  step: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  chart: { height: CHART_HEIGHT },
  averageLabel: {
    position: "absolute",
    left: 0,
    fontFamily: fonts.medium,
    fontSize: 11,
    lineHeight: 15,
    paddingEnd: 4,
  },
  axis: { height: 18, marginTop: 4 },
  axisText: {
    position: "absolute",
    top: 0,
    fontFamily: fonts.medium,
    fontSize: 11,
    lineHeight: 15,
  },
  axisStart: { left: 0 },
  axisMiddle: { left: 0, right: 0, textAlign: "center" },
  axisEnd: { right: 0 },
  heatAxis: { flexDirection: "row", gap: 3, marginBottom: 5 },
  heatHour: { flex: 3, fontFamily: fonts.medium, fontSize: 10, lineHeight: 13 },
  heatRow: { flexDirection: "row", alignItems: "center", gap: 3, marginBottom: 3 },
  heatDay: { width: 34, fontFamily: fonts.medium, fontSize: 11, lineHeight: 14 },
  heatCell: { flex: 1, height: 22, borderRadius: 4, borderWidth: 2 },
  heatLegend: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    marginTop: 8,
  },
  heatLegendText: { fontFamily: fonts.body, fontSize: 11, lineHeight: 14 },
  heatSwatch: { width: 12, height: 12, borderRadius: 3 },
});
