// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { useState } from "react";
import { Card } from "../../apps/operator/src/analytics.tsx";
import { getCloudReport, type Me } from "../../apps/operator/src/api.ts";
import { clockTime, dayName } from "../../apps/operator/src/format.ts";
import { useLoad } from "../../apps/operator/src/load.ts";
import { AnalyticsSkeleton } from "../../apps/operator/src/skeleton.tsx";
import { Change, Sparkline, Stat, Tipped } from "../../apps/operator/src/stat.tsx";
import { plural, type TextId, t } from "../../apps/operator/src/text.ts";
import { Choices, Loading, type Option, Page } from "../../apps/operator/src/ui.tsx";
import { type CustomerFilter, CustomerRows, Customers, isPersonId } from "./cloud-customers.tsx";
import { type CloudDay, type CloudReport, NumberTable, usd } from "./cloud-parts.tsx";
import { FreeNote, Growth, Revenue, Service, Support } from "./cloud-reports.tsx";
import { type RevenueDay, revenueDays, totalUsd } from "./cloud-revenue.ts";

const DAY_MS = 86_400_000;

type Period = "7" | "30" | "90";
const PERIODS: readonly Option<Period>[] = [
  { value: "7", label: "period7" },
  { value: "30", label: "period30" },
  { value: "90", label: "period90" },
];

type Tab = "overview" | "customers" | "growth" | "revenue" | "support" | "service";
const TABS: readonly Option<Tab>[] = [
  { value: "overview", label: "cloudOverview" },
  { value: "customers", label: "cloudCustomers" },
  { value: "growth", label: "cloudGrowth" },
  { value: "revenue", label: "cloudRevenue" },
  { value: "support", label: "cloudSupport" },
  { value: "service", label: "cloudService" },
];

const count = (value: number) => value.toLocaleString();

/** The change since the period's first day, and the days as a line. Nothing until there are 2 days. */
function Trend<Day extends { day: string }>({
  days,
  now,
  value,
  show = count,
  isMoreBetter = true,
}: {
  days: Day[];
  now: Day;
  value(day: Day): number;
  show?(value: number): string;
  isMoreBetter?: boolean;
}) {
  const [first] = days;
  if (first === undefined || days.length < 2) return null;
  const difference = value(now) - value(first);
  const change = show(Math.abs(difference));
  const compared = t("cloudSince", { day: dayName(first.day) });
  return (
    <>
      {difference === 0 ? (
        <Change words={t("changeSame")} direction="neutral" compared={compared} />
      ) : (
        <Change
          words={t(difference > 0 ? "changeUp" : "changeDown", { change })}
          direction={difference > 0 === isMoreBetter ? "better" : "worse"}
          compared={compared}
        />
      )}
      <Sparkline
        values={days.map(value)}
        tips={days.map((day) => ({ value: show(value(day)), label: dayName(day.day) }))}
      />
    </>
  );
}

const DAILY: [TextId, (day: CloudDay) => number][] = [
  ["cloudPaying", (day) => day.subscriptions],
  ["cloudInstalled", (day) => day.installed],
  ["cloudChatting", (day) => day.chatting],
  ["cloudAnswering", (day) => day.replying],
  ["cloudNewChats", (day) => day.chats],
  ["cloudWaiting", (day) => day.waiting],
  ["cloudIssueQuiet", (day) => day.lostWidgets],
];

function Overview({
  report: { teams, days: allDays, now },
  revenue,
  me,
  period,
  onCustomers,
}: {
  report: CloudReport;
  /** The period's days, or null when Stripe did not answer. */
  revenue: RevenueDay[] | null;
  me: Me;
  period: Period;
  onCustomers(filter: CustomerFilter): void;
}) {
  const from = Date.parse(now.day) - Number(period) * DAY_MS;
  const days = allDays.filter((day) => Date.parse(day.day) > from);
  const trend = { days, now };
  const today = revenue?.at(-1);
  const monthlyOn = new Map(revenue?.map(({ day, plans }) => [day, usd(totalUsd(plans))]));
  const unpaid = teams.filter((team) => team.activatedAt === null).length;
  const trials = teams.filter((team) => team.trialing).length;
  const link = (filter: CustomerFilter, text: string) => (
    <p className="stat-note">
      <button type="button" className="text-button" onClick={() => onCustomers(filter)}>
        {text}
      </button>
    </p>
  );
  return (
    <>
      <div className="stats">
        <Stat title="cloudMonthly">
          <p className="stat-value">{today === undefined ? "—" : usd(totalUsd(today.plans))}</p>
          <p className="stat-note">{t(revenue === null ? "cloudNoStripe" : "cloudFromStripe")}</p>
          {revenue !== null && today !== undefined && (
            <Trend days={revenue} now={today} value={(day) => totalUsd(day.plans)} show={usd} />
          )}
          {now.atRiskUsd > 0 && link("failed", t("cloudAtRisk", { amount: usd(now.atRiskUsd) }))}
          {now.endingUsd > 0 &&
            link("ending", t("cloudEndingSoon", { amount: usd(now.endingUsd) }))}
        </Stat>
        <Stat title="cloudPaying">
          <p className="stat-value">{count(now.subscriptions)}</p>
          <FreeNote teams={teams} />
          <Trend {...trend} value={(day) => day.subscriptions} />
          {trials > 0 && link("trial", plural(trials, "cloudTrialOne", "cloudTrialMany"))}
          {unpaid > 0 && link("unpaid", plural(unpaid, "cloudUnpaidOne", "cloudUnpaidMany"))}
        </Stat>
        <Stat title="cloudAnswering">
          <p className="stat-value">
            {now.chatting === 0 ? "—" : t("cloudOf", { count: now.replying, total: now.chatting })}
          </p>
          <p className="stat-note">{t("cloudAnsweringNote")}</p>
          <Trend {...trend} value={(day) => day.replying} />
        </Stat>
        <Stat title="cloudWaiting">
          <p className="stat-value">{count(now.waiting)}</p>
          <Trend {...trend} value={(day) => day.waiting} isMoreBetter={false} />
        </Stat>
      </div>
      <Card title="cloudAttention">
        <CustomerRows
          teams={teams.filter((team) => team.issues.length > 0)}
          me={me}
          empty={teams.length === 0 ? "cloudNoSignups" : "cloudAttentionNone"}
        />
      </Card>
      {days.length > 0 && (
        <details className="report-table">
          <summary>{t("reportDaily")}</summary>
          <NumberTable
            label={t("cloudDaily")}
            head={[t("resultDay"), t("cloudMonthly"), ...DAILY.map(([label]) => t(label))]}
            rows={[...days].reverse().map((day) => ({
              key: day.day,
              cells: [
                dayName(day.day),
                monthlyOn.get(day.day) ?? "—",
                ...DAILY.map(([, value]) => value(day)),
              ],
            }))}
          />
        </details>
      )}
    </>
  );
}

/** The most urgent problem first, as the server lists each team's own, then the teams that pay. */
const URGENCY: CloudReport["teams"][number]["issues"] = [
  "payment_failed",
  "waiting",
  "quiet",
  "setup",
  "suspended",
  "ending",
  "limit",
];
const urgency = ({ issues: [issue], paying }: CloudReport["teams"][number]) =>
  issue === undefined ? URGENCY.length + (paying ? 0 : 1) : URGENCY.indexOf(issue);

async function loadReport(): Promise<CloudReport> {
  const report = await getCloudReport();
  return { ...report, teams: [...report.teams].sort((a, b) => urgency(a) - urgency(b)) };
}

/**
 * Every Dinghy Cloud customer, for the one operator the server names. The page names customers, so
 * session replay leaves it out whole, as every `private` element.
 */
export function CloudPage({
  me,
  tab: asked,
  onTab,
}: {
  me: Me;
  /** The tab or the person's ID in the address, or null for the first tab. */
  tab: string | null;
  onTab(tab: string | null): void;
}) {
  // The link in PostHog has a person's ID in place of a tab.
  const personId = asked !== null && isPersonId(asked) ? asked : null;
  const tab =
    personId === null
      ? (TABS.find(({ value }) => value === asked)?.value ?? "overview")
      : "customers";
  const [period, setPeriod] = useState<Period>("90");
  const [filter, setFilter] = useState<CustomerFilter>("all");
  const { data: report, failure, setData, reload } = useLoad(loadReport, []);
  const revenue =
    report === null || report.revenue === null
      ? null
      : revenueDays(report.revenue.changes, report.now.day, Number(period));
  const open = (next: Tab) => onTab(next === "overview" ? null : next);
  return (
    <div className="cloud-page private">
      <Page
        title={t("cloud")}
        context={report === null ? undefined : t("cloudUpdated", { time: clockTime(report.at) })}
        actions={
          <>
            {(tab === "overview" || tab === "revenue") && (
              <Choices<Period>
                label={t("period")}
                variant="outlined"
                value={period}
                options={PERIODS}
                onChange={setPeriod}
              />
            )}
            <button
              type="button"
              className="btn outline small"
              disabled={report === null && failure === null}
              onClick={() => {
                setData(null);
                reload();
              }}
            >
              {t("cloudRefresh")}
            </button>
          </>
        }
      >
        <Choices<Tab>
          label={t("cloud")}
          variant="tabs"
          value={tab}
          options={TABS}
          onChange={open}
        />
        {report === null ? (
          <Loading failure={failure}>
            <AnalyticsSkeleton />
          </Loading>
        ) : (
          <Tipped className="analytics">
            {tab === "overview" && (
              <Overview
                report={report}
                revenue={revenue}
                me={me}
                period={period}
                onCustomers={(next) => {
                  setFilter(next);
                  open("customers");
                }}
              />
            )}
            {tab === "customers" && (
              <Customers
                teams={report.teams}
                me={me}
                personId={personId}
                filter={filter}
                onFilter={setFilter}
              />
            )}
            {tab === "growth" && <Growth report={report} />}
            {tab === "revenue" && <Revenue report={report} days={revenue} />}
            {tab === "support" && <Support report={report} />}
            {tab === "service" && <Service report={report} />}
          </Tipped>
        )}
      </Page>
    </div>
  );
}
