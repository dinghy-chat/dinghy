import { describe, expect, test } from "vitest";
import {
  type Analytics,
  averageText,
  barLayout,
  dailySummary,
  dayAt,
  fastChange,
  heatLevel,
  medianChange,
  metricCell,
  metricDetail,
  outcomeRows,
  peakSlot,
  replyTime,
  siteMetrics,
  startedChange,
  twoHourSlots,
  visitDays,
  zoneName,
} from "./src/analytics-logic.ts";

const numbers = (overrides: Partial<Analytics> = {}): Analytics => ({
  days: 30,
  timeZone: "Europe/Paris",
  started: 20,
  asOf: "2026-11-17T12:00:00Z",
  withVisitor: 20,
  noReplyClosed: 0,
  automated: 0,
  ratings: { good: 0, bad: 0 },
  startedByTeam: 2,
  closed: 16,
  answered: 18,
  firstReply: { medianSeconds: 180, p90Seconds: 1680, fast: 12 },
  previous: { started: 10, withVisitor: 10, firstReply: { medianSeconds: 300, fast: 5 } },
  perDay: [],
  repliers: [],
  hours: [],
  labels: [],
  ...overrides,
});

describe("replyTime", () => {
  test("reads seconds, minutes, hours and days without Intl units", () => {
    expect(replyTime(42)).toBe("42 sec");
    expect(replyTime(180)).toBe("3 min");
    expect(replyTime(1680)).toBe("28 min");
    expect(replyTime(3570)).toBe("1 h");
    expect(replyTime(7500)).toBe("2 h 5 min");
    expect(replyTime(86_400)).toBe("1 d");
    expect(replyTime(100_800)).toBe("1 d 4 h");
  });

  test("rounds 59.6 seconds up to a minute", () => {
    expect(replyTime(59.6)).toBe("1 min");
  });
});

test("zoneName keeps the city", () => {
  expect(zoneName("Europe/Paris")).toBe("Paris");
  expect(zoneName("America/New_York")).toBe("New York");
  expect(zoneName("UTC")).toBe("UTC");
});

describe("daily chart", () => {
  const perDay = [
    { date: "2026-11-10", count: 0 },
    { date: "2026-11-11", count: 5 },
    { date: "2026-11-12", count: 5 },
    { date: "2026-11-13", count: 2 },
  ];

  test("counts every day, zero days too, and keeps the first busiest day", () => {
    const summary = dailySummary(perDay);
    expect(summary.total).toBe(12);
    expect(summary.average).toBe(3);
    expect(summary.busiest).toBe(1);
    expect(summary.most).toBe(5);
    expect(summary.axis).toEqual([0, 1, 3]);
  });

  test("an empty period has a scale of one and no repeated axis label", () => {
    const summary = dailySummary([{ date: "2026-11-10", count: 0 }]);
    expect(summary.most).toBe(1);
    expect(summary.axis).toEqual([0]);
  });

  test("the average label stays short", () => {
    expect(averageText(0.8333)).toBe((0.8).toLocaleString());
    expect(averageText(3)).toBe("3");
    expect(averageText(14.4)).toBe("14");
  });

  test("bars stay narrow on 7 days and fit 90 days", () => {
    const week = barLayout(7, 343);
    expect(week.bar).toBe(26);
    expect(week.x(0)).toBeCloseTo((49 - 26) / 2);
    const quarter = barLayout(90, 343);
    expect(quarter.bar).toBeLessThan(quarter.slot);
    expect(quarter.x(89) + quarter.bar).toBeLessThanOrEqual(343);
  });

  test("a finger outside the bars picks the nearest end", () => {
    expect(dayAt(-20, 300, 30)).toBe(0);
    expect(dayAt(155, 300, 30)).toBe(15);
    expect(dayAt(400, 300, 30)).toBe(29);
  });
});

describe("busiest hours", () => {
  const counts: Record<string, number> = { "2:20": 3, "2:21": 1, "0:9": 2 };
  const hours = Array.from({ length: 7 }, (_, day) =>
    Array.from({ length: 24 }, (_, hour) => counts[`${day}:${hour}`] ?? 0),
  );

  test("pairs the hours into twelve two-hour slots", () => {
    const slots = twoHourSlots(hours);
    expect(slots).toHaveLength(7);
    expect(slots[0]).toHaveLength(12);
    expect(slots[2]?.[10]).toBe(4);
    expect(slots[0]?.[4]).toBe(2);
  });

  test("finds the busiest slot, or none", () => {
    expect(peakSlot(twoHourSlots(hours))).toEqual({ day: 2, slot: 10, count: 4 });
    expect(peakSlot([[0, 0]])).toBeNull();
  });

  test("uses the four heat levels", () => {
    expect(heatLevel(0, 4)).toBe(0);
    expect(heatLevel(1, 4)).toBe(1);
    expect(heatLevel(3, 4)).toBe(3);
    expect(heatLevel(4, 4)).toBe(4);
  });
});

describe("changes against the previous period", () => {
  test("use only the numbers the API gives", () => {
    expect(startedChange(numbers(), 30)?.text).toBe("↑ 100% vs previous 30 days");
    expect(medianChange(numbers(), 30)).toEqual({
      text: "↓ 2 min faster vs previous 30 days",
      kind: "better",
    });
    expect(fastChange(numbers(), 30)).toEqual({
      text: "↑ 10 pts vs previous 30 days",
      kind: "better",
    });
  });

  test("older servers without visitor counts still show reply rates", () => {
    const legacy = numbers();
    Reflect.deleteProperty(legacy, "withVisitor");
    Reflect.deleteProperty(legacy.previous, "withVisitor");
    expect(fastChange(legacy, 30)?.text).toBe("↑ 10 pts vs previous 30 days");
    expect(metricCell("fast", legacy, 30)).toMatchObject({
      value: "60%",
      detail: "12 of 20 chats",
    });
    expect(metricCell("median", legacy, 30)).toMatchObject({
      value: "3 min",
      detail: "9 in 10 by 28 min",
    });
    expect(metricCell("answered", legacy, 30)).toMatchObject({
      value: "90%",
      detail: "18 of 20 chats",
      change: null,
    });
  });

  test("outreach alone affects neither period's reply rates nor the number waiting", () => {
    const report = numbers({
      started: 10,
      startedByTeam: 6,
      withVisitor: 5,
      answered: 5,
      firstReply: { fast: 5, medianSeconds: 30, p90Seconds: 60 },
      previous: { started: 8, withVisitor: 5, firstReply: { fast: 5, medianSeconds: 45 } },
    });
    for (const metric of ["fast", "answered"] as const) {
      expect(metricCell(metric, report, 30)).toMatchObject({
        value: "100%",
        detail: "5 of 5 chats",
      });
    }
    expect(fastChange(report, 30)?.kind).toBe("neutral");
    expect(metricDetail("fast", report, 30, "UTC").help).toContain("visitor message");
    expect(metricDetail("answered", report, 30, "UTC").help).toContain("visitor message");
    expect(metricDetail("fast", report, 30, "UTC").rows[1]).toEqual([
      "Previous 30 days",
      "100%, 5 of 5 chats",
    ]);
    expect(metricDetail("answered", report, 30, "UTC").rows[1]).toEqual([
      "No reply yet",
      "0 of 5 chats",
    ]);
    expect(metricDetail("median", report, 30, "UTC").rows[2]).toEqual([
      "Answered chats counted",
      "5 of 5 chats",
    ]);
  });

  test("a period with only outreach has no reply rate", () => {
    const report = numbers({
      withVisitor: 0,
      answered: 0,
      startedByTeam: 20,
      firstReply: { fast: 0, medianSeconds: null, p90Seconds: null },
    });
    expect(metricCell("fast", report, 30)).toMatchObject({ value: "—", change: null });
    expect(metricCell("answered", report, 30).value).toBe("—");
    const after = numbers({ previous: report });
    expect(metricDetail("fast", after, 30, "UTC").rows).toHaveLength(1);
    expect(fastChange(after, 30)).toBeNull();
  });

  test("the explanation sheet shows p50, p90 and the previous period", () => {
    expect(metricDetail("median", numbers(), 30, "Europe/Paris").rows).toEqual([
      ["Half of chats by", "3 min"],
      ["9 in 10 chats by", "28 min"],
      ["Answered chats counted", "18 of 20 chats"],
      ["Previous 30 days", "5 min"],
    ]);
    expect(metricDetail("fast", numbers(), 30, "Europe/Paris").rows).toEqual([
      ["Replied within 5 min", "12 of 20 chats"],
      ["Previous 30 days", "50%, 5 of 10 chats"],
    ]);
  });

  test("show nothing without a previous number", () => {
    const empty = numbers({
      previous: { started: 0, withVisitor: 0, firstReply: { medianSeconds: null, fast: 0 } },
    });
    expect(startedChange(empty, 30)).toBeNull();
    expect(medianChange(empty, 30)).toBeNull();
    expect(fastChange(empty, 30)).toBeNull();
  });
});

test("the outcomes separate unanswered visitor chats by status and leave outreach out", () => {
  const report = numbers({
    started: 22,
    withVisitor: 19,
    answered: 12,
    noReplyClosed: 3,
    automated: 2,
  });
  const rows = outcomeRows(report);
  expect(rows.find((row) => row.key === "answered")?.detail).toContain("10 by people · 2 by bots");
  expect(rows.slice(-4).map(({ key, count, total }) => ({ key, count, total }))).toEqual([
    { key: "noReply", count: 7, total: 19 },
    { key: "noReplyOpen", count: 4, total: 7 },
    { key: "noReplyClosed", count: 3, total: 7 },
    { key: "outreach", count: 3, total: undefined },
  ]);
  Reflect.deleteProperty(report, "withVisitor");
  expect(outcomeRows(report).map((row) => row.key)).toEqual([
    "started",
    "answered",
    "fast",
    "closed",
  ]);
});

test("site visits use local calendar days and include days without visits", () => {
  expect(visitDays([7, 0, 10], new Date(2028, 2, 1, 1))).toEqual([
    { date: "2028-02-28", count: 7 },
    { date: "2028-02-29", count: 0 },
    { date: "2028-03-01", count: 10 },
  ]);
});
test("site rates use visits, including more than one chat per visit, and handle an empty period", () => {
  const site = {
    visits: 4,
    chats: 6,
    pageViews: 10,
    peak: null,
    pages: [],
    referrers: [],
    series: [],
    previous: { visits: 2, chats: 1, pageViews: 8 },
  };
  const metrics = siteMetrics(site, 7);
  expect(metrics.map((cell) => cell.value)).toEqual(["4", "10", "150%", "None yet"]);
  expect(metrics[2]?.change?.text).toBe("↑ 100 pts vs previous 7 days");
  expect(siteMetrics({ ...site, visits: 0, previous: null }, 7)[2]).toMatchObject({
    value: "None yet",
    change: null,
  });
});
