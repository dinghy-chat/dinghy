import type { components } from "../../../packages/sdk/src/openapi.ts";
import type { ReportGroup } from "../../operator/src/api.ts";
import { dayAndTime } from "../../operator/src/format.ts";
import { plural, t } from "../../operator/src/text.ts";

export type Analytics = components["schemas"]["Analytics"];
export type VisitorStats = components["schemas"]["VisitorStats"];
export type AnalyticsDays = 7 | 30 | 90;
export type Change = { text: string; kind: "better" | "worse" | "neutral" } | null;

export const shareOf = (count: number, total: number) => (total === 0 ? 0 : count / total);

/** "45 sec", "3 min", "2 h 5 min", "1 d 4 h". Hermes has no Intl unit style, so the units are copy. */
export function replyTime(seconds: number): string {
  if (seconds < 59.5) return t("mobileUnitSeconds", { count: Math.max(0, Math.round(seconds)) });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("mobileUnitMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) {
    return restMinutes === 0
      ? t("mobileUnitHours", { count: hours })
      : t("mobileUnitHoursMinutes", { hours, minutes: restMinutes });
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0
    ? t("mobileUnitDays", { count: days })
    : t("mobileUnitDaysHours", { days, hours: restHours });
}

export const chats = (count: number) =>
  count === 1 ? t("mobileChatOne") : t("mobileChatMany", { count: count.toLocaleString() });

/** "Europe/Paris" reads "Paris", "America/New_York" reads "New York". */
export function zoneName(zone: string): string {
  return (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
}

/** A "YYYY-MM-DD" day from the API, read as a local calendar day. */
export function calendarDay(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

/** The daily chart's numbers. Every day in the period is in `perDay`, zero days too. */
export function dailySummary(perDay: { date: string; count: number }[]) {
  const total = perDay.reduce((sum, day) => sum + day.count, 0);
  let busiest = 0;
  perDay.forEach((day, index) => {
    if (day.count > (perDay[busiest]?.count ?? 0)) busiest = index;
  });
  const average = perDay.length === 0 ? 0 : total / perDay.length;
  const last = Math.max(0, perDay.length - 1);
  return {
    total,
    average,
    most: Math.max(1, perDay[busiest]?.count ?? 0),
    busiest,
    axis: [...new Set([0, Math.floor(last / 2), last])],
  };
}

/** "0.8" under ten a day, "14" above, so the label stays short. */
export function averageText(average: number): string {
  return average < 10
    ? (Math.round(average * 10) / 10).toLocaleString([], { maximumFractionDigits: 1 })
    : Math.round(average).toLocaleString();
}

const MAX_BAR = 26;

/** Bars share the width evenly, and stay at most 26 pt wide so 7 days do not read as blocks. */
export function barLayout(count: number, width: number) {
  const slot = count === 0 ? 0 : width / count;
  const bar = Math.min(MAX_BAR, Math.max(1.5, slot * (count > 45 ? 0.72 : 0.62)));
  return { slot, bar, x: (index: number) => index * slot + (slot - bar) / 2 };
}

/** The day under a finger at `x`, kept inside the chart. */
export function dayAt(x: number, width: number, count: number): number {
  if (count === 0 || width <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor((x / width) * count)));
}

/** The API's 7 × 24 hours, Monday first, as 7 × 12 two-hour slots. */
export function twoHourSlots(hours: Analytics["hours"]): number[][] {
  return hours.map((row) =>
    Array.from({ length: 12 }, (_, slot) => (row[slot * 2] ?? 0) + (row[slot * 2 + 1] ?? 0)),
  );
}

/** The busiest slot, the first one on a tie, or null when no chat started. */
export function peakSlot(slots: number[][]): { day: number; slot: number; count: number } | null {
  let peak: { day: number; slot: number; count: number } | null = null;
  slots.forEach((row, day) => {
    row.forEach((count, slot) => {
      if (count > (peak?.count ?? 0)) peak = { day, slot, count };
    });
  });
  return peak;
}

/** The web's heat ramp: level 1 to 4 against the busiest slot, 0 for no chat. */
export function heatLevel(count: number, most: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || most <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / most) * 4))) as 1 | 2 | 3 | 4;
}

export function startedChange(numbers: Analytics, days: AnalyticsDays): Change {
  return countChange(numbers.started, numbers.previous.started, days);
}

function countChange(count: number, before: number, days: AnalyticsDays): Change {
  if (before === 0) return null;
  const change = count / before - 1;
  const formatted = percent(Math.abs(change));
  const text =
    formatted === percent(0)
      ? t("changeSame")
      : t(change > 0 ? "changeUp" : "changeDown", { change: formatted });
  return { text: `${text} ${t("vsPrevious", { days })}`, kind: "neutral" };
}

export function medianChange(numbers: Analytics, days: AnalyticsDays): Change {
  const now = numbers.firstReply.medianSeconds;
  const before = numbers.previous.firstReply.medianSeconds;
  if (now === null || before === null) return null;
  const difference = replyTime(Math.abs(before - now));
  if (Math.abs(before - now) < 30) {
    return { text: `${t("changeSame")} ${t("vsPrevious", { days })}`, kind: "neutral" };
  }
  const faster = now < before;
  return {
    text: `${t(faster ? "replyFaster" : "replySlower", { time: difference })} ${t("vsPrevious", { days })}`,
    kind: faster ? "better" : "worse",
  };
}

// Older self-hosted servers only returned the number of chats started.
export const replyTotal = (period: Pick<Analytics, "withVisitor" | "started">) =>
  period.withVisitor ?? period.started;

export function fastChange(numbers: Analytics, days: AnalyticsDays): Change {
  const total = replyTotal(numbers);
  const previousTotal = replyTotal(numbers.previous);
  if (total === 0 || previousTotal === 0) return null;
  const now = shareOf(numbers.firstReply.fast, total);
  const before = shareOf(numbers.previous.firstReply.fast, previousTotal);
  return shareChange(now, before, days);
}

function shareChange(now: number, before: number, days: AnalyticsDays): Change {
  const points = Math.round((now - before) * 100);
  if (points === 0) {
    return { text: `${t("changeSame")} ${t("vsPrevious", { days })}`, kind: "neutral" };
  }
  return {
    text: `${t(points > 0 ? "pointsUp" : "pointsDown", { points: Math.abs(points) })} ${t("vsPrevious", { days })}`,
    kind: points > 0 ? "better" : "worse",
  };
}

export const percent = (share: number) => `${Math.round(share * 100)}%`;

export type Metric = "started" | "median" | "fast" | "answered";

const countOf = (count: number, total: number) =>
  t("mobileStatOf", { count: count.toLocaleString(), total: total.toLocaleString() });

/** One number in the grid: its value, the line under it, and its change when the API has one. */
export function metricCell(metric: Metric, numbers: Analytics, days: AnalyticsDays) {
  const { started, answered, firstReply } = numbers;
  if (metric === "started") {
    return {
      title: t("statStarted"),
      value: started.toLocaleString(),
      detail:
        numbers.startedByTeam > 0
          ? t("mobileStatByTeam", { count: numbers.startedByTeam.toLocaleString() })
          : t("mobileStatByVisitors"),
      change: startedChange(numbers, days),
    };
  }
  const total = replyTotal(numbers);
  if (metric === "median") {
    return {
      title: t("statMedian"),
      value:
        firstReply.medianSeconds === null
          ? t("mobileMetricNone")
          : replyTime(firstReply.medianSeconds),
      detail:
        firstReply.p90Seconds === null
          ? countOf(answered, total)
          : t("mobileStatP90", { time: replyTime(firstReply.p90Seconds) }),
      change: medianChange(numbers, days),
    };
  }
  if (metric === "fast") {
    return {
      title: t("statFast"),
      value: total === 0 ? "—" : percent(shareOf(firstReply.fast, total)),
      detail: countOf(firstReply.fast, total),
      change: fastChange(numbers, days),
    };
  }
  return {
    title: t("statAnswered"),
    value: total === 0 ? "—" : percent(shareOf(answered, total)),
    detail: countOf(answered, total),
    change: null,
  };
}

/** The sheet that explains a number. Each row names its count and what it is counted against. */
export function metricDetail(
  metric: Metric,
  numbers: Analytics,
  days: AnalyticsDays,
  zone: string,
): { help: string; rows: [string, string][] } {
  const { started, answered, firstReply, previous } = numbers;
  const before = t("mobileMetricPrevious", { days });
  if (metric === "started") {
    return {
      help: t("mobileMetricStartedHelp", { days, zone: zoneName(zone) }),
      rows: [
        [t("mobileMetricByVisitors"), (started - numbers.startedByTeam).toLocaleString()],
        [t("mobileMetricByTeam"), numbers.startedByTeam.toLocaleString()],
        [before, previous.started.toLocaleString()],
      ],
    };
  }
  const total = replyTotal(numbers);
  if (metric === "median") {
    const time = (seconds: number | null) =>
      seconds === null ? t("mobileMetricNone") : replyTime(seconds);
    return {
      help: t("mobileMetricMedianHelp"),
      rows: [
        [t("mobileMetricMedian"), time(firstReply.medianSeconds)],
        [t("mobileMetricP90"), time(firstReply.p90Seconds)],
        [t("mobileMetricAnsweredCount"), countOf(answered, total)],
        [before, time(previous.firstReply.medianSeconds)],
      ],
    };
  }
  if (metric === "fast") {
    const rows: [string, string][] = [[t("mobileMetricFast"), countOf(firstReply.fast, total)]];
    const previousTotal = replyTotal(previous);
    if (previousTotal > 0) {
      rows.push([
        before,
        `${percent(shareOf(previous.firstReply.fast, previousTotal))}, ${countOf(previous.firstReply.fast, previousTotal)}`,
      ]);
    }
    return {
      help: t(numbers.withVisitor === undefined ? "mobileMetricFastHelp" : "statFastHelp"),
      rows,
    };
  }
  return {
    help: t(
      numbers.withVisitor === undefined
        ? "mobileMetricAllAnsweredHelp"
        : "mobileMetricAnsweredHelp",
    ),
    rows: [
      [t("mobileMetricGotReply"), countOf(answered, total)],
      [t("mobileMetricNoReply"), countOf(total - answered, total)],
    ],
  };
}

export function siteMetrics(site: VisitorStats, days: AnalyticsDays) {
  const { visits, chats, peak, previous, pageViews } = site;
  return [
    {
      title: t("statsVisits"),
      value: visits.toLocaleString(),
      detail: t("reportVisits"),
      change: countChange(visits, previous?.visits ?? 0, days),
    },
    {
      title: t("statsPageViews"),
      value: pageViews.toLocaleString(),
      detail: t("reportViews"),
      change: countChange(pageViews, previous?.pageViews ?? 0, days),
    },
    {
      title: t("statsChatRate"),
      value: visits === 0 ? t("statsNoneYet") : percent(chats / visits),
      detail:
        visits === 0
          ? t("statsChatRateHelp")
          : t("statsChatsFrom", {
              chats: plural(chats, "statsChatsOne", "statsChats"),
              visits: plural(visits, "statsVisitsOne", "statsVisitsMany"),
            }),
      change:
        visits && previous?.visits
          ? shareChange(chats / visits, previous.chats / previous.visits, days)
          : null,
    },
    {
      title: t("statsPeak"),
      value: peak ? peak.count.toLocaleString() : t("statsNoneYet"),
      detail: peak ? `${t("reportTabs")} · ${dayAndTime(peak.at)}` : t("statsPeakHelp"),
      change: null,
    },
  ];
}

/** The site report ends today in the phone's time zone. Use calendar days across clock changes. */
export function visitDays(series: number[], today: Date) {
  const day = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  day.setUTCDate(day.getUTCDate() - series.length);
  return series.map((visits) => {
    day.setUTCDate(day.getUTCDate() + 1);
    return { date: day.toISOString().slice(0, 10), count: visits };
  });
}

export function outcomeRows(numbers: Analytics) {
  const { started, answered, closed, startedByTeam } = numbers;
  const fast = numbers.firstReply.fast;
  const total = started.toLocaleString();
  const eligible = replyTotal(numbers);
  const visitorChats = eligible.toLocaleString();
  const rows: { key: ReportGroup; name: string; count: number; total?: number; detail: string }[] =
    [
      {
        key: "started",
        name: t("outcomeStarted"),
        count: started,
        detail:
          startedByTeam > 0
            ? t("mobileOutcomeStartedTeam", { count: startedByTeam.toLocaleString(), total })
            : t("mobileOutcomeStartedVisitors", { total }),
      },
      {
        key: "answered",
        name: t("outcomeAnswered"),
        count: answered,
        total: eligible,
        detail:
          eligible === 0
            ? t("mobileNoVisitorMessages")
            : answered < eligible
              ? t("mobileOutcomeAnsweredSome", {
                  count: answered.toLocaleString(),
                  total: visitorChats,
                  rest: (eligible - answered).toLocaleString(),
                })
              : t("mobileOutcomeAnsweredAll", { total: visitorChats }),
      },
      {
        key: "fast",
        name: t("outcomeFast"),
        count: fast,
        total: eligible,
        detail:
          eligible === 0
            ? t("mobileNoVisitorMessages")
            : t("mobileOutcomeFastDetail", { count: fast.toLocaleString(), total: visitorChats }),
      },
      {
        key: "closed",
        name: t("outcomeClosed"),
        count: closed,
        detail:
          closed < started
            ? t("mobileOutcomeClosedSome", {
                count: closed.toLocaleString(),
                total,
                rest: (started - closed).toLocaleString(),
              })
            : t("mobileOutcomeClosedAll", { total }),
      },
    ];

  if (numbers.withVisitor !== undefined) {
    const missing = eligible - answered;
    const closed = numbers.noReplyClosed ?? 0;
    const open = missing - closed;
    if (numbers.automated !== undefined) {
      const firstReplies = rows.find((row) => row.key === "answered");
      if (firstReplies && answered > 0)
        firstReplies.detail +=
          " " +
          t("reportAuthors", { people: answered - numbers.automated, bots: numbers.automated });
    }
    const detail = `${t("reportOpen", { count: open })} · ${t("reportClosed", { count: closed })}`;
    rows.push({
      key: "noReply",
      name: t("outcomeWaiting"),
      count: missing,
      total: eligible,
      detail,
    });
    if (open > 0)
      rows.push({
        key: "noReplyOpen",
        name: t("mobileNoReplyOpen"),
        count: open,
        total: missing,
        detail,
      });
    if (closed > 0)
      rows.push({
        key: "noReplyClosed",
        name: t("mobileNoReplyClosed"),
        count: closed,
        total: missing,
        detail,
      });
    rows.push({
      key: "outreach",
      name: t("mobileOutreach"),
      count: started - eligible,
      detail: t("reportOutreach"),
    });
  }
  return rows;
}
