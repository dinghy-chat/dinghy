import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { browserTimeZone } from "../../operator/src/format.ts";
import { t } from "../../operator/src/text.ts";
import { Labels, Repliers, SiteBreakdown } from "./analytics-card";
import { BusiestHours, DailyChart } from "./analytics-charts";
import {
  type Analytics,
  type AnalyticsDays,
  type Change,
  type Metric,
  metricCell,
  metricDetail,
  siteMetrics,
  type VisitorStats,
  visitDays,
  zoneName,
} from "./analytics-logic";
import { Outcomes } from "./analytics-outcomes";
import { AnalyticsScene } from "./analytics-scene";
import type { DinghyApi } from "./api";
import { readableError } from "./common";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { usePinnedHeaderLayout } from "./pinned-header";
import { Sheet } from "./sheet";
import { useTabBarInset } from "./tab-bar-inset";
import { useRefreshOnReturn } from "./tab-pane";
import { night, type Palette } from "./theme";

const PERIODS: AnalyticsDays[] = [7, 30, 90];
const METRICS: Metric[] = ["started", "median", "fast", "answered"];
function changeColor(change: Change, palette: Palette): string {
  if (change?.kind === "better") return palette.green;
  if (change?.kind === "worse") return palette.amber;
  return palette.sub;
}

function AnalyticsHeader({
  days,
  hasLargeText,
  zone,
  palette,
}: {
  days: AnalyticsDays;
  hasLargeText: boolean;
  zone: string;
  palette: Palette;
}) {
  const dark = palette === night;
  const sky = palette.analyticsSky;
  return (
    <View style={[styles.header, hasLargeText && styles.largeHeader, { backgroundColor: sky }]}>
      {/* The sky continues above the header when the page bounces. */}
      <View pointerEvents="none" style={[styles.headerBounce, { backgroundColor: sky }]} />
      <AnalyticsScene dark={dark} />
      <Text accessibilityRole="header" style={[styles.title, { color: palette.coverInk }]}>
        {t("analytics")}
      </Text>
      <Text
        style={[styles.subtitle, hasLargeText && styles.wideSubtitle, { color: palette.coverSub }]}
      >
        {t("mobileAnalyticsSubtitle", { days, zone: zoneName(zone) })}
      </Text>
    </View>
  );
}

function PeriodPicker({
  days,
  onChange,
  palette,
}: {
  days: AnalyticsDays;
  onChange(days: AnalyticsDays): void;
  palette: Palette;
}) {
  return (
    <View
      accessibilityLabel={t("period")}
      accessibilityRole="radiogroup"
      style={[styles.periods, { backgroundColor: palette.wash }]}
    >
      {PERIODS.map((period) => {
        const selected = days === period;
        return (
          <Pressable
            key={period}
            accessibilityRole="radio"
            accessibilityLabel={t("mobileAnalyticsPeriod", { days: period })}
            accessibilityState={{ checked: selected }}
            onPress={() => {
              if (!selected) onChange(period);
            }}
            style={({ pressed }) => [
              styles.period,
              {
                backgroundColor: selected ? palette.sheet : "transparent",
                borderColor: selected ? palette.line : "transparent",
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.periodText,
                { color: selected ? palette.ink : palette.sub },
                selected && { fontFamily: fonts.bold },
              ]}
            >
              {t(period === 7 ? "period7" : period === 30 ? "period30" : "period90")}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Metrics({
  cells,
  palette,
}: {
  cells: (ReturnType<typeof metricCell> & { onOpen?: () => void; selected?: boolean })[];
  palette: Palette;
}) {
  return (
    <View
      accessibilityLabel={t("statsTitle")}
      style={[
        styles.card,
        styles.metrics,
        { backgroundColor: palette.sheet, borderColor: palette.line },
      ]}
    >
      {cells.map((cell, index) => {
        const frame = [
          styles.metric,
          {
            borderColor: palette.line,
            borderRightWidth: index % 2 === 0 ? StyleSheet.hairlineWidth : 0,
            borderBottomWidth: index < 2 ? StyleSheet.hairlineWidth : 0,
          },
        ];
        const content = (
          <>
            <View style={styles.metricTop}>
              <Text style={[styles.metricTitle, { color: palette.sub }]}>{cell.title}</Text>
              {cell.onOpen && <Icon name="next" size={13} color={palette.sub} />}
            </View>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.metricValue, { color: palette.ink }]}
            >
              {cell.value}
            </Text>
            <Text style={[styles.metricDetail, { color: palette.sub }]}>{cell.detail}</Text>
            {cell.change && (
              <Text style={[styles.metricChange, { color: changeColor(cell.change, palette) }]}>
                {cell.change.text}
              </Text>
            )}
          </>
        );
        return cell.onOpen ? (
          <Pressable
            key={cell.title}
            accessibilityRole="button"
            accessibilityLabel={[cell.title, cell.value, cell.detail, cell.change?.text]
              .filter(Boolean)
              .join(", ")}
            accessibilityHint={t("mobileMetricHint")}
            onPress={cell.onOpen}
            style={({ pressed }) => [
              frame,
              { backgroundColor: pressed || cell.selected ? palette.wash : "transparent" },
            ]}
          >
            {content}
          </Pressable>
        ) : (
          <View accessible key={cell.title} style={frame}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

function MetricSheet({
  metric,
  numbers,
  days,
  zone,
  onClose,
  palette,
}: {
  metric: Metric | null;
  numbers: Analytics;
  days: AnalyticsDays;
  zone: string;
  onClose(): void;
  palette: Palette;
}) {
  // Keep the last number while the sheet slides away.
  const [shown, setShown] = useState<Metric>(metric ?? "started");
  if (metric !== null && metric !== shown) setShown(metric);
  const cell = metricCell(shown, numbers, days);
  const detail = metricDetail(shown, numbers, days, zone);
  return (
    <Sheet visible={metric !== null} onClose={onClose} palette={palette} title={cell.title}>
      <View style={styles.sheetBody}>
        <Text style={[styles.sheetValue, { color: palette.ink }]}>{cell.value}</Text>
        {cell.change !== null && (
          <Text style={[styles.sheetChange, { color: changeColor(cell.change, palette) }]}>
            {cell.change.text}
          </Text>
        )}
        <Text style={[styles.sheetHelp, { color: palette.sub }]}>{detail.help}</Text>
        <View style={[styles.sheetRows, { borderColor: palette.line }]}>
          {detail.rows.map(([label, value]) => (
            <View
              key={label}
              accessible
              accessibilityLabel={`${label}, ${value}`}
              style={[styles.sheetRow, { borderColor: palette.line }]}
            >
              <Text style={[styles.sheetRowLabel, { color: palette.sub }]}>{label}</Text>
              <Text style={[styles.sheetRowValue, { color: palette.ink }]}>{value}</Text>
            </View>
          ))}
        </View>
      </View>
    </Sheet>
  );
}

function Site({
  site,
  today,
  days,
  palette,
}: {
  site: VisitorStats;
  today: Date;
  days: AnalyticsDays;
  palette: Palette;
}) {
  const perDay = visitDays(site.series ?? [], today);
  return (
    <>
      <Metrics cells={siteMetrics(site, days)} palette={palette} />
      {perDay.length > 0 && site.visits > 0 && (
        <DailyChart key={perDay[0]?.date} perDay={perDay} unit="visits" palette={palette} />
      )}
      <SiteBreakdown site={site} palette={palette} />
    </>
  );
}

function LoadingState({ palette }: { palette: Palette }) {
  return (
    <View accessibilityLabel={t("loading")} style={styles.centerState}>
      <ActivityIndicator color={palette.blue} size="large" />
      <Text style={[styles.stateBody, { color: palette.sub }]}>{t("loading")}</Text>
    </View>
  );
}

function ErrorState({
  error,
  onRetry,
  palette,
}: {
  error: string;
  onRetry(): void;
  palette: Palette;
}) {
  return (
    <View style={styles.centerState}>
      <View style={[styles.stateIcon, { backgroundColor: palette.wash }]}>
        <Icon name="chart" color={palette.amber} size={26} />
      </View>
      <Text style={[styles.stateTitle, { color: palette.ink }]}>{error}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        style={({ pressed }) => [
          styles.retry,
          { backgroundColor: palette.ink, opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <Text style={[styles.retryText, { color: palette.paper }]}>{t("mobileRetry")}</Text>
      </Pressable>
    </View>
  );
}

function EmptyState({ days, palette }: { days: AnalyticsDays; palette: Palette }) {
  return (
    <View style={styles.centerState}>
      <View style={[styles.stateIcon, { backgroundColor: palette.tint }]}>
        <Icon name="inbox" color={palette.blue} size={27} />
      </View>
      <Text style={[styles.stateTitle, { color: palette.ink }]}>
        {t("analyticsEmpty", { days })}
      </Text>
      <Text style={[styles.stateBody, { color: palette.sub }]}>{t("analyticsEmptyHint")}</Text>
    </View>
  );
}

type Report =
  { tab: "support"; numbers: Analytics } | { tab: "site"; site: VisitorStats; today: Date };

export function AnalyticsScreen({
  api,
  palette,
  onOpenConversation,
}: {
  api: DinghyApi;
  palette: Palette;
  onOpenConversation(id: string): void;
}) {
  const { hasLargeText, hideScene } = usePinnedHeaderLayout();
  const dockInset = useTabBarInset();
  const [days, setDays] = useState<AnalyticsDays>(30);
  const [tab, setTab] = useState<Report["tab"]>("support");
  const [report, setReport] = useState<Report | null>(null);
  const numbers = report?.tab === "support" ? report.numbers : null;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [metric, setMetric] = useState<Metric | null>(null);
  const request = useRef(0);
  const zone = useMemo(browserTimeZone, []);

  const load = useCallback(
    async (reset: boolean) => {
      const current = ++request.current;
      if (reset) setReport(null);
      setError(null);
      setLoading(true);
      try {
        const next: Report =
          tab === "support"
            ? { tab, numbers: await api.analytics(days, zone) }
            : { tab, site: await api.visitorStats(days, zone), today: new Date() };
        if (request.current === current) setReport(next);
      } catch (reason) {
        if (request.current === current) setError(readableError(reason));
      } finally {
        if (request.current === current) setLoading(false);
      }
    },
    [api, days, zone, tab],
  );

  useEffect(() => {
    void load(true);
    return () => {
      request.current += 1;
    };
  }, [load]);

  useRefreshOnReturn(() => void load(false));

  const changeDays = useCallback((next: AnalyticsDays) => {
    setLoading(true);
    setReport(null);
    setError(null);
    setMetric(null);
    setDays(next);
  }, []);

  return (
    <View style={[styles.screen, { backgroundColor: palette.paper }]}>
      <View>
        {!hideScene && (
          <AnalyticsHeader
            days={days}
            hasLargeText={hasLargeText}
            zone={numbers?.timeZone ?? zone}
            palette={palette}
          />
        )}
      </View>
      <View style={styles.controls}>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {(["support", "site"] as const).map((value) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === value }}
              style={[
                styles.tab,
                { borderBottomColor: tab === value ? palette.blue : palette.line },
              ]}
              onPress={() => {
                if (tab === value) return;
                setLoading(true);
                setReport(null);
                setError(null);
                setMetric(null);
                setTab(value);
              }}
            >
              <Text
                style={[styles.tabTitle, { color: tab === value ? palette.blue : palette.sub }]}
              >
                {t(value === "support" ? "analyticsSupportTab" : "siteTitle")}
              </Text>
            </Pressable>
          ))}
        </View>
        <PeriodPicker days={days} onChange={changeDays} palette={palette} />
      </View>
      <ScrollView
        key={tab}
        alwaysBounceVertical
        contentContainerStyle={[styles.content, { paddingBottom: dockInset }]}
        refreshControl={
          report !== null ? (
            <RefreshControl
              refreshing={loading}
              onRefresh={() => void load(false)}
              tintColor={palette === night ? palette.ink : palette.blue}
            />
          ) : undefined
        }
        style={styles.list}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.body}>
          {report === null && (loading || error === null) ? (
            <LoadingState palette={palette} />
          ) : (report === null || numbers?.started === 0 || tab === "site") && error !== null ? (
            <ErrorState error={error} onRetry={() => void load(true)} palette={palette} />
          ) : report?.tab === "site" ? (
            <Site site={report.site} today={report.today} days={days} palette={palette} />
          ) : numbers === null || numbers.started === 0 ? (
            <EmptyState days={days} palette={palette} />
          ) : (
            <>
              {error !== null && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void load(false)}
                  style={[styles.inlineError, { backgroundColor: palette.warm }]}
                >
                  <Text style={[styles.inlineErrorText, { color: palette.amber }]}>{error}</Text>
                  <Text style={[styles.inlineRetry, { color: palette.amber }]}>
                    {t("mobileRetry")}
                  </Text>
                </Pressable>
              )}
              <Metrics
                cells={METRICS.map((key) => ({
                  ...metricCell(key, numbers, days),
                  onOpen: () => setMetric(key),
                  selected: metric === key,
                }))}
                palette={palette}
              />
              {numbers.perDay.length > 0 && (
                <DailyChart
                  key={`${days}:${numbers.perDay[0]?.date}`}
                  perDay={numbers.perDay.map(({ date, conversations }) => ({
                    date,
                    count: conversations,
                  }))}
                  unit="chats"
                  palette={palette}
                />
              )}
              <Outcomes
                numbers={numbers}
                palette={palette}
                api={api}
                onOpenConversation={onOpenConversation}
              />
              {numbers.hours.length > 0 && (
                <BusiestHours key={days} hours={numbers.hours} palette={palette} />
              )}
              <Repliers numbers={numbers} palette={palette} />
              <Labels numbers={numbers} palette={palette} />
              <MetricSheet
                metric={metric}
                numbers={numbers}
                days={days}
                zone={numbers.timeZone}
                onClose={() => setMetric(null)}
                palette={palette}
              />
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { flex: 1 },
  content: { flexGrow: 1 },
  header: { height: 150, overflow: "visible", paddingStart: 20, paddingTop: 20 },
  largeHeader: { height: "auto", paddingEnd: 20, paddingBottom: 150 },
  headerBounce: { position: "absolute", left: 0, right: 0, top: -600, height: 600 },
  title: { fontFamily: fonts.displayBold, fontSize: 34, lineHeight: 38, letterSpacing: -0.6 },
  subtitle: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 19, marginTop: 2, maxWidth: 190 },
  wideSubtitle: { maxWidth: "100%" },
  controls: { paddingHorizontal: 16, gap: 10 },
  tabs: { flexDirection: "row" },
  tab: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    borderBottomWidth: 2,
  },
  tabTitle: { fontFamily: fonts.semibold, fontSize: 15 },
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 12 },
  periods: { flexDirection: "row", height: 40, borderRadius: 12, padding: 3 },
  period: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  periodText: { fontFamily: fonts.semibold, fontSize: 14 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, overflow: "hidden" },
  metrics: { flexDirection: "row", flexWrap: "wrap" },
  metric: { width: "50%", minHeight: 104, paddingHorizontal: 14, paddingVertical: 12 },
  metricTop: { flexDirection: "row", alignItems: "center", gap: 4 },
  metricTitle: { flex: 1, fontFamily: fonts.semibold, fontSize: 13, lineHeight: 17 },
  metricValue: {
    fontFamily: fonts.displayBold,
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.4,
    marginTop: 2,
  },
  metricDetail: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  metricChange: { fontFamily: fonts.medium, fontSize: 11.5, lineHeight: 15, marginTop: 3 },
  sheetBody: { paddingHorizontal: 20, paddingBottom: 12, gap: 6 },
  sheetValue: { fontFamily: fonts.displayBold, fontSize: 40, lineHeight: 46, letterSpacing: -0.6 },
  sheetChange: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 18 },
  sheetHelp: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21, marginTop: 6 },
  sheetRows: { marginTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  sheetRow: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetRowLabel: { flex: 1, fontFamily: fonts.body, fontSize: 15, lineHeight: 20 },
  sheetRowValue: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, textAlign: "right" },
  centerState: {
    flex: 1,
    minHeight: 300,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 26,
    paddingVertical: 34,
  },
  stateIcon: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  stateTitle: { fontFamily: fonts.display, fontSize: 20, lineHeight: 25, textAlign: "center" },
  stateBody: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, textAlign: "center" },
  retry: { minHeight: 42, justifyContent: "center", borderRadius: 21, paddingHorizontal: 20 },
  retryText: { fontFamily: fonts.semibold, fontSize: 14 },
  inlineError: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  inlineErrorText: { flex: 1, fontFamily: fonts.body, fontSize: 13, lineHeight: 18 },
  inlineRetry: { fontFamily: fonts.bold, fontSize: 13 },
});
