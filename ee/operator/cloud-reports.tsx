// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { Card } from "../../apps/operator/src/analytics.tsx";
import { duration } from "../../apps/operator/src/format.ts";
import { percent, Ring, Stat, shareOf } from "../../apps/operator/src/stat.tsx";
import { plural, type TextId, t } from "../../apps/operator/src/text.ts";
import { PLAN_IDS, PLANS } from "../plans.ts";
import { ChangesChart, PlanDot, RevenueChart } from "./cloud-charts.tsx";
import { reportedText } from "./cloud-customers.tsx";
import {
  type CloudReport,
  type Customer,
  groups,
  NumberTable,
  Shares,
  usd,
  words,
} from "./cloud-parts.tsx";
import { revenueChanges, revenueDays } from "./cloud-revenue.ts";

const WEEK_MS = 7 * 86_400_000;

function Sources({
  title,
  empty,
  rows,
}: {
  title: TextId;
  empty: TextId;
  rows: [name: string, teams: Customer[]][];
}) {
  return (
    <Card title={title}>
      {rows.length === 0 ? (
        <p className="note">{t(empty)}</p>
      ) : (
        <NumberTable
          label={t(title)}
          head={[t("cloudSource"), t("cloudSignups"), t("cloudPaid")]}
          rows={rows.map(([name, teams]) => ({
            key: name,
            cells: [name, teams.length, teams.filter((team) => team.paidAt !== null).length],
          }))}
        />
      )}
    </Card>
  );
}

export function Growth({ report: { teams, at } }: { report: CloudReport }) {
  /** The time from the first payment to a moment, or null when either did not happen. */
  const sincePaid = (team: Customer, moment: string | null) =>
    team.paidAt === null || moment === null ? null : Date.parse(moment) - Date.parse(team.paidAt);
  const hasPaidFor = (team: Customer, ms: number) => (sincePaid(team, at) ?? -1) >= ms;
  const inWeekOne = (team: Customer, moment: string | null) => {
    const after = sincePaid(team, moment);
    return after !== null && after >= 0 && after < WEEK_MS;
  };
  const paidWeek = teams.filter((team) => hasPaidFor(team, WEEK_MS));
  const total = paidWeek.length;
  const replied = paidWeek.filter((team) => inWeekOne(team, team.firstReply));
  const paidMonth = replied.filter((team) => hasPaidFor(team, 4 * WEEK_MS));
  return (
    <>
      <Card title="cloudFirstWeek" hint={t("cloudFirstWeekHint")}>
        {total === 0 ? (
          <p className="note">{t("cloudFirstWeekNone")}</p>
        ) : (
          <Shares
            rows={[
              {
                label: t("cloudWeekInstalled"),
                count: paidWeek.filter((team) => inWeekOne(team, team.installed)).length,
                total,
              },
              {
                label: t("cloudWeekChat"),
                count: paidWeek.filter((team) => inWeekOne(team, team.firstChat)).length,
                total,
              },
              { label: t("cloudWeekReply"), count: replied.length, total },
              {
                label: t("cloudWeekFour"),
                count: paidMonth.filter((team) => team.returned).length,
                total: paidMonth.length,
              },
            ]}
          />
        )}
      </Card>
      <div className="charts halves">
        <Sources
          title="cloudFoundBy"
          empty="cloudFoundNone"
          rows={groups(teams, reportedText).flatMap(([name, group]) =>
            name === null ? [] : [[name, group]],
          )}
        />
        <Sources
          title="cloudCameFrom"
          empty="cloudNoSignups"
          rows={groups(teams, (team) => team.signupSource).map(([name, group]) => [
            name === null ? t("cloudUnknown") : words(name),
            group,
          ])}
        />
      </div>
    </>
  );
}

export function Revenue({
  report: { teams, now, at },
  period,
}: {
  report: CloudReport;
  /** How many days the charts show. */
  period: number;
}) {
  const paying = teams.filter((team) => team.paying);
  const ended = teams.filter((team) => team.paidAt !== null && !team.paying);
  const leaving = [...paying.filter((team) => team.cancelAtPeriodEnd), ...ended];
  const recovered = teams.filter((team) => team.recovered).length;
  const upgraded = teams.filter((team) => team.upgraded).length;
  const changes = revenueChanges(teams, at);
  const days = revenueDays(changes, now.day, period);
  const byPlan = (
    <Card title="cloudByPlan">
      <NumberTable
        label={t("cloudByPlan")}
        head={[t("cloudPlanName"), t("cloudPrice"), t("cloudPaying"), t("cloudMonthly")]}
        rows={[
          ...PLAN_IDS.map((id) => {
            const count = paying.filter((team) => (team.plan ?? "cloud") === id).length;
            const price = PLANS[id].monthlyUsd;
            return {
              key: id,
              cells: [
                <>
                  <PlanDot plan={id} />
                  {words(id)}
                </>,
                t("planPrice", { price: usd(price) }),
                count,
                usd(count * price),
              ],
            };
          }),
          {
            key: "total",
            cells: [t("cloudTotal"), "", now.subscriptions, usd(now.listUsd)],
          },
        ]}
      />
      {upgraded > 0 && (
        <p className="stat-note">{plural(upgraded, "cloudUpgradedOne", "cloudUpgradedMany")}</p>
      )}
    </Card>
  );
  return (
    <>
      <Card title="cloudMonthly" hint={t("cloudBeforeDiscounts")}>
        {changes.length === 0 ? (
          <p className="note">{t("cloudNobody")}</p>
        ) : (
          <>
            <RevenueChart days={days} />
            <p className="stat-note">{t("cloudHistoryNote")}</p>
          </>
        )}
      </Card>
      <div className="charts halves">
        <Card title="cloudChanges">
          <ChangesChart days={days} />
        </Card>
        {byPlan}
      </div>
      <div className="stats thirds">
        <Stat title="cloudIssuePayment">
          <p className="stat-value">{usd(now.atRiskUsd)}</p>
          <p className="stat-note">{t("cloudPaymentNote")}</p>
          {recovered > 0 && (
            <p className="stat-note">
              {plural(recovered, "cloudRecoveredOne", "cloudRecoveredMany")}
            </p>
          )}
        </Stat>
        <Stat title="cloudIssueEnding">
          <p className="stat-value">{usd(now.endingUsd)}</p>
          <p className="stat-note">{t("cloudEndingNote")}</p>
        </Stat>
        <Stat title="cloudEnded">
          <p className="stat-value">{ended.length}</p>
          <p className="stat-note">{t("cloudEndedNote")}</p>
        </Stat>
      </div>
      {leaving.length > 0 && (
        <Card title="cloudReason">
          <Shares
            rows={groups(leaving, (team) => team.feedback).map(([reason, group]) => ({
              label: reason === null ? t("cloudUnknown") : words(reason),
              count: group.length,
              total: leaving.length,
            }))}
          />
        </Card>
      )}
    </>
  );
}

function RateStat({ title, count, total }: { title: TextId; count: number; total: number }) {
  return (
    <Stat title={title}>
      <div className="stat-ring">
        <Ring share={shareOf(count, total)} />
        <p className="stat-value">{total === 0 ? "—" : percent(shareOf(count, total))}</p>
      </div>
      <p className="stat-note">{t("cloudOfChats", { count, total })}</p>
    </Stat>
  );
}

const FEATURES: [TextId, (team: Customer) => boolean][] = [
  ["cloudUsesTeam", (team) => team.members > 1],
  ["cloudUsesMobile", (team) => team.mobile],
  ["cloudUsesSaved", (team) => team.saved],
  ["cloudUsesArticles", (team) => team.articles],
  ["cloudUsesCampaigns", (team) => team.campaigns],
  ["cloudUsesHooks", (team) => team.hooks],
  ["cloudUsesBots", (team) => team.automated > 0],
  ["cloudUsesImport", (team) => team.source !== null],
];

export function Support({ report: { teams, now } }: { report: CloudReport }) {
  const paying = teams.filter((team) => team.paying);
  const sum = (value: (team: Customer) => number) =>
    paying.reduce((total, team) => total + value(team), 0);
  return (
    <>
      <div className="stats support-stats">
        <Stat title="cloudNewChats">
          <p className="stat-value">{now.chats}</p>
          <p className="stat-note">{plural(now.chatting, "cloudAcrossOne", "cloudAcrossMany")}</p>
        </Stat>
        <RateStat title="cloudAnswered" count={sum((team) => team.answered)} total={now.chats} />
        <RateStat
          title="cloudFast"
          count={sum((team) => team.fast)}
          total={sum((team) => team.eligible)}
        />
        <Stat title="cloudWaiting">
          <p className="stat-value">{now.waiting}</p>
        </Stat>
      </div>
      <Card title="cloudFeatures">
        {paying.length === 0 ? (
          <p className="note">{t("cloudNobody")}</p>
        ) : (
          <Shares
            rows={FEATURES.map(([label, uses]) => ({
              label: t(label),
              count: paying.filter(uses).length,
              total: paying.length,
            })).sort((a, b) => b.count - a.count)}
          />
        )}
      </Card>
    </>
  );
}

const WORKER: Record<CloudReport["worker"], TextId> = {
  ok: "cloudWorkerOk",
  stale: "cloudWorkerStale",
  none: "cloudWorkerNone",
  unknown: "cloudUnknown",
};

export function Service({ report: { worker, alerts } }: { report: CloudReport }) {
  const time = (seconds: number | null | undefined) => (seconds == null ? "—" : duration(seconds));
  return (
    <div className="stats">
      <Stat title="cloudWorker" help="cloudWorkerHelp">
        <p className="stat-value none">{t(WORKER[worker])}</p>
      </Stat>
      <Stat title="cloudFailedAlerts">
        <p className="stat-value">{alerts?.failures_5m ?? "—"}</p>
        <p className="stat-note">{t("cloudFiveMinutes")}</p>
      </Stat>
      <Stat title="cloudLateAlert">
        <p className="stat-value">{time(alerts?.oldest_due_seconds)}</p>
        <p className="stat-note">{t("cloudRetries", { count: alerts?.retries_waiting ?? "—" })}</p>
      </Stat>
      <Stat title="cloudAlertTime" help="cloudAlertTimeHelp">
        <p className="stat-value">{time(alerts?.first_sent_p95_seconds)}</p>
        <p className="stat-note">{t("cloudFiveMinutes")}</p>
      </Stat>
    </div>
  );
}
