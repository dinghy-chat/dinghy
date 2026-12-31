import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import { sourceName } from "../../operator/src/visitor.ts";
import { type Analytics, percent, shareOf, type VisitorStats } from "./analytics-logic";
import { Avatar } from "./common";
import { pageName } from "./contact-logic";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import type { Palette } from "./theme";

export function Card({
  title,
  hint,
  palette,
  children,
}: {
  title: string;
  hint?: string | undefined;
  palette: Palette;
  children: ReactNode;
}) {
  return (
    <View
      style={[
        styles.card,
        styles.cardPad,
        { backgroundColor: palette.sheet, borderColor: palette.line },
      ]}
    >
      <View style={styles.cardHeader}>
        <Text accessibilityRole="header" style={[styles.cardTitle, { color: palette.ink }]}>
          {title}
        </Text>
        {hint !== undefined && (
          <Text style={[styles.cardHint, { color: palette.sub }]}>{hint}</Text>
        )}
      </View>
      {children}
    </View>
  );
}

type Row = {
  key: string;
  name: string;
  count: number;
  detail: string;
  total?: number;
  leading?: ReactNode;
  onOpen?(): void;
};

export function BreakdownRows({
  rows,
  total,
  palette,
}: {
  rows: Row[];
  total: number;
  palette: Palette;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={styles.rows}>
      {rows.map((row) => {
        const denominator = row.total ?? total;
        const share = shareOf(row.count, denominator);
        const rate = denominator === 0 ? "—" : percent(share);
        const expanded = open === row.key;
        const amount = (
          <Text style={[styles.rowCount, { color: palette.ink }]}>
            {row.count.toLocaleString()}
            <Text style={{ color: palette.sub }}> · {rate}</Text>
          </Text>
        );
        const track = (
          <View style={[styles.track, { backgroundColor: palette.wash }]}>
            <View
              style={[
                styles.trackFill,
                { backgroundColor: palette.blue, width: `${Math.min(1, share) * 100}%` },
              ]}
            />
          </View>
        );
        return (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={`${row.name}, ${row.count.toLocaleString()}, ${rate}`}
            accessibilityHint={t(row.onOpen ? "mobileReportHint" : "mobileRowHint")}
            accessibilityState={row.onOpen ? {} : { expanded }}
            onPress={row.onOpen ?? (() => setOpen(expanded ? null : row.key))}
            style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
          >
            <View style={styles.rowLine}>
              {row.leading}
              <View style={styles.rowStack}>
                <View style={styles.rowLine}>
                  <Text
                    numberOfLines={row.onOpen ? undefined : 2}
                    style={[styles.rowName, { color: row.onOpen ? palette.blue : palette.ink }]}
                  >
                    {row.name}
                  </Text>
                  {amount}
                  {row.onOpen && <Icon name="next" size={14} color={palette.blue} />}
                </View>
                {track}
              </View>
            </View>
            {expanded && !row.onOpen && (
              <Text
                style={[styles.rowDetail, { color: palette.sub, backgroundColor: palette.wash }]}
              >
                {row.detail}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const LABEL_COLORS: Record<Analytics["labels"][number]["color"], string> = {
  gray: "#77858c",
  red: "#d94841",
  orange: "#d66a1f",
  yellow: "#b9830d",
  green: "#27825f",
  teal: "#16817c",
  blue: "#3574c8",
  purple: "#7d58b3",
};

export function Repliers({ numbers, palette }: { numbers: Analytics; palette: Palette }) {
  const total = numbers.answered;
  const rows = numbers.repliers.map((replier): Row => {
    const name =
      replier.kind === "operator"
        ? replier.name
        : replier.kind === "api_key"
          ? t("apiKeyAuthor", { name: replier.name })
          : t("formerOperator");
    return {
      key:
        replier.kind === "operator"
          ? `operator:${replier.operatorId}`
          : replier.kind === "api_key"
            ? `api:${replier.apiKeyId}`
            : "former",
      name,
      count: replier.conversations,
      leading: (
        <Avatar
          name={replier.kind === "former" ? name : replier.name}
          size={28}
          palette={palette}
        />
      ),
      detail: t("mobileReplierDetail", {
        name,
        count: replier.conversations.toLocaleString(),
        total: total.toLocaleString(),
      }),
    };
  });
  return (
    <Card
      title={t("mobileRepliersTitle")}
      hint={
        rows.length === 0 ? undefined : t("mobileRepliersOf", { count: total.toLocaleString() })
      }
      palette={palette}
    >
      {rows.length === 0 ? (
        <Text style={[styles.cardEmpty, { color: palette.sub }]}>{t("noReplies")}</Text>
      ) : (
        <BreakdownRows rows={rows} total={total} palette={palette} />
      )}
    </Card>
  );
}

export function Labels({ numbers, palette }: { numbers: Analytics; palette: Palette }) {
  const total = numbers.started;
  const rows = numbers.labels.map(
    (label): Row => ({
      key: label.labelId,
      name: label.name,
      count: label.conversations,
      leading: <View style={[styles.labelDot, { backgroundColor: LABEL_COLORS[label.color] }]} />,
      detail: t("mobileLabelDetail", {
        count: label.conversations.toLocaleString(),
        total: total.toLocaleString(),
        name: label.name,
      }),
    }),
  );
  return (
    <Card
      title={t("mobileLabelsTitle")}
      hint={rows.length === 0 ? undefined : t("mobileLabelsOf", { count: total.toLocaleString() })}
      palette={palette}
    >
      {rows.length === 0 ? (
        <Text style={[styles.cardEmpty, { color: palette.sub }]}>{t("mobileLabelsEmpty")}</Text>
      ) : (
        <BreakdownRows rows={rows} total={total} palette={palette} />
      )}
    </Card>
  );
}

export function SiteBreakdown({ site, palette }: { site: VisitorStats; palette: Palette }) {
  const pages = site.pages.map(({ page, title, count }) => ({
    key: page,
    name: pageName(title, page),
    count,
    detail: page,
  }));
  const sources = site.referrers.map(({ referrer, count }) => ({
    key: referrer ?? "",
    name: sourceName(referrer),
    count,
    detail: referrer ?? t("visitorsNoReferrer"),
  }));
  return (
    <>
      {[
        { title: t("siteTopPages"), rows: pages, total: site.pageViews },
        { title: t("siteTopSources"), rows: sources, total: site.visits },
      ].map(({ title, rows, total }) => (
        <Card key={title} title={title} palette={palette}>
          {rows.length ? (
            <BreakdownRows rows={rows} total={total} palette={palette} />
          ) : (
            <Text style={[styles.cardEmpty, { color: palette.sub }]}>{t("siteNothing")}</Text>
          )}
        </Card>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, overflow: "hidden" },
  cardPad: { padding: 16 },
  cardHeader: { gap: 2, marginBottom: 12 },
  cardTitle: { fontFamily: fonts.display, fontSize: 19, lineHeight: 24 },
  cardHint: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  cardEmpty: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20 },
  rows: { gap: 4 },
  row: { paddingVertical: 6, minHeight: 44, justifyContent: "center", gap: 8 },
  rowLine: { flexDirection: "row", alignItems: "center", gap: 10 },
  rowStack: { flex: 1, gap: 6 },
  rowName: { flex: 1, fontFamily: fonts.medium, fontSize: 14, lineHeight: 19 },
  rowCount: { fontFamily: fonts.semibold, fontSize: 13, lineHeight: 18 },
  rowDetail: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 18,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    overflow: "hidden",
  },
  track: { height: 8, borderRadius: 4, overflow: "hidden" },
  trackFill: { height: "100%", borderRadius: 4 },
  labelDot: { width: 10, height: 10, borderRadius: 5 },
});
