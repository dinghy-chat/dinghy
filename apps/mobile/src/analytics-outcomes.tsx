import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ReportGroup } from "../../operator/src/api.ts";
import { t } from "../../operator/src/text.ts";
import { visitorLabel } from "../../operator/src/visitor.ts";
import { BreakdownRows, Card } from "./analytics-card";
import { type Analytics, outcomeRows, percent, replyTotal } from "./analytics-logic";
import type { DinghyApi } from "./api";
import { Avatar, readableError } from "./common";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";

type Props = {
  api: DinghyApi;
  numbers: Analytics;
  palette: Palette;
  onOpenConversation(id: string): void;
};

type Selection = { key: ReportGroup; name: string; detail: string };
type Page = Awaited<ReturnType<DinghyApi["reportConversations"]>>;

function ReportPage({
  api,
  numbers,
  selection,
  palette,
  onOpenConversation,
}: Props & { selection: Selection }) {
  const [offsets, setOffsets] = useState([0]);
  const offset = offsets.at(-1) ?? 0;
  const [page, setPage] = useState<Page | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const date = new Intl.DateTimeFormat(undefined, {
    timeZone: numbers.timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt retries the current page.
  useEffect(() => {
    let current = true;
    api.reportConversations(numbers, selection.key, offset).then(
      (loaded) => {
        if (current) setPage(loaded);
      },
      (error) => {
        if (current) setFailure(readableError(error));
      },
    );
    return () => {
      current = false;
    };
  }, [api, numbers, selection, offset, attempt]);

  const go = (next: number[]) => {
    setPage(null);
    setFailure(null);
    setOffsets(next);
  };
  return (
    <ScrollView key={offset} contentContainerStyle={styles.list}>
      <Text style={[styles.detail, { color: palette.ink }]}>{selection.detail}</Text>
      <Text style={[styles.detail, { color: palette.sub }]}>
        {t("reportPeriod", {
          days: numbers.days,
          zone: numbers.timeZone,
          at: date.format(new Date(numbers.asOf)),
        })}
      </Text>
      {failure ? (
        <>
          <Text accessibilityRole="alert" style={[styles.detail, { color: palette.amber }]}>
            {failure}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setFailure(null);
              setAttempt(attempt + 1);
            }}
          >
            <Text style={[styles.action, { color: palette.blue }]}>{t("mobileRetry")}</Text>
          </Pressable>
        </>
      ) : !page ? (
        <ActivityIndicator accessibilityLabel={t("loading")} color={palette.blue} />
      ) : page.rows.length === 0 ? (
        <Text style={[styles.detail, { color: palette.sub }]}>{t("reportNone")}</Text>
      ) : (
        page.rows.map((row) => {
          const name = row.name || visitorLabel(row.visitorId);
          return (
            <Pressable
              key={row.id}
              accessibilityRole="button"
              onPress={() => onOpenConversation(row.id)}
              style={({ pressed }) => [
                styles.chat,
                { borderColor: palette.line, opacity: pressed ? 0.65 : 1 },
              ]}
            >
              <Avatar name={name} palette={palette} size={32} />
              <View style={styles.person}>
                <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>
                  {name}
                </Text>
                <Text style={[styles.detail, { color: palette.sub }]}>
                  {date.format(new Date(row.createdAt))}
                </Text>
              </View>
              <Text
                style={[
                  styles.detail,
                  { color: row.status === "closed" ? palette.sub : palette.green },
                ]}
              >
                {t(row.status === "closed" ? "closed" : "open")}
              </Text>
              <Icon name="next" size={14} color={palette.sub} />
            </Pressable>
          );
        })
      )}
      <View style={styles.nav}>
        {offset > 0 && (
          <Pressable accessibilityRole="button" onPress={() => go(offsets.slice(0, -1))}>
            <Text style={[styles.action, { color: palette.blue }]}>{t("reportPrevious")}</Text>
          </Pressable>
        )}
        {page?.more && page.rows.length > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => go([...offsets, offset + page.rows.length])}
          >
            <Text style={[styles.action, { color: palette.blue }]}>{t("reportNext")}</Text>
          </Pressable>
        )}
      </View>
    </ScrollView>
  );
}

export function Outcomes({ api, numbers, palette, onOpenConversation }: Props) {
  // Keep the period and the cut-off fixed while paging, even if the report refreshes underneath.
  const [opened, setOpened] = useState<{ selection: Selection; report: Analytics } | null>(null);
  const total = numbers.started.toLocaleString();
  const visitorChats = replyTotal(numbers).toLocaleString();
  const rows = outcomeRows(numbers).map((row) =>
    row.count > 0 && numbers.asOf
      ? {
          ...row,
          onOpen: () => setOpened({ selection: row, report: numbers }),
        }
      : row,
  );
  const { good, bad } = numbers.ratings ?? { good: 0, bad: 0 };
  return (
    <Card
      title={t("mobileOutcomesTitle")}
      hint={
        numbers.withVisitor === undefined
          ? t("mobileOutcomesOf", { count: total })
          : t("reportService", { count: visitorChats })
      }
      palette={palette}
    >
      <BreakdownRows rows={rows} total={numbers.started} palette={palette} />
      {good + bad > 0 && (
        <View style={[styles.rating, { borderColor: palette.line }]}>
          <Text style={[styles.name, { color: palette.ink }]}>
            {t("outcomeRated")} · {percent(good / (good + bad))}
          </Text>
          <Text style={[styles.detail, { color: palette.sub }]}>
            {t("outcomeRatings", { good, bad })}
          </Text>
        </View>
      )}
      <Sheet
        title={opened?.selection.name ?? ""}
        palette={palette}
        visible={opened !== null}
        onClose={() => setOpened(null)}
      >
        {opened && (
          <ReportPage
            api={api}
            numbers={opened.report}
            selection={opened.selection}
            palette={palette}
            onOpenConversation={(id) => {
              setOpened(null);
              onOpenConversation(id);
            }}
          />
        )}
      </Sheet>
    </Card>
  );
}

const styles = StyleSheet.create({
  rating: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8, paddingTop: 14, gap: 3 },
  list: { paddingHorizontal: 20, paddingBottom: 16, gap: 8 },
  chat: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  person: { flex: 1, gap: 3 },
  name: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20 },
  detail: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18 },
  nav: { flexDirection: "row", justifyContent: "space-around" },
  action: { fontFamily: fonts.semibold, fontSize: 15, paddingVertical: 14, paddingHorizontal: 12 },
});
