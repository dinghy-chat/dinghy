// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { dayName } from "../../apps/operator/src/format.ts";
import { Change } from "../../apps/operator/src/stat.tsx";
import { t } from "../../apps/operator/src/text.ts";
import { PLAN_IDS, type Plan } from "../plans.ts";
import type { RevenueChange } from "../server/admin-report.ts";
import { NumberTable, usd, words } from "./cloud-parts.tsx";
import { type RevenueDay, scaleTop, totalUsd } from "./cloud-revenue.ts";

const FULL_DAY: Intl.DateTimeFormatOptions = { weekday: "long", month: "short", day: "numeric" };
/** Shorter, so the card fits beside its day on a phone. */
const CARD_DAY: Intl.DateTimeFormatOptions = { ...FULL_DAY, weekday: "short" };

/** "+$9" or "−$9". */
const signed = (amount: number) => `${amount < 0 ? "−" : "+"}${usd(Math.abs(amount))}`;

/** The names of the customers' workspaces, by Stripe customer. */
type Names = ReadonlyMap<string, string>;

const nameOf = (names: Names, { customer }: RevenueChange) =>
  names.get(customer) ?? t("cloudDeletedTeam");

/** A customer's change over the plans shown, in dollars a month. */
interface Named {
  name: string;
  usd: number;
}

/** What some changes gained and what they lost, over some plans or all of them. */
function sides(changes: RevenueChange[], names: Names, plans?: readonly Plan[]) {
  const named = changes.map(
    (change): Named => ({
      name: nameOf(names, change),
      usd: totalUsd(change.plans, plans),
    }),
  );
  return {
    gained: named.filter(({ usd }) => usd > 0),
    lost: named.filter(({ usd }) => usd < 0),
  };
}

const sumOf = (changes: Named[]) => changes.reduce((total, change) => total + change.usd, 0);

const NAMED_CUSTOMERS = 2;

/** The customers behind an amount, by name while they fit in a card. */
const who = (changes: Named[]) =>
  changes.length > NAMED_CUSTOMERS
    ? t("cloudCustomerCount", { count: changes.length })
    : changes.map((change) => change.name).join(", ");

export function PlanDot({ plan }: { plan: Plan }) {
  return <i className="plan-dot" data-plan={plan} aria-hidden="true" />;
}

/**
 * The monthly revenue of each day, one band per plan on top of the other. The pointer, a finger or
 * the arrow keys move a line along the days, and a card shows that day. A plan's button leaves
 * that plan alone in the chart.
 */
export function RevenueChart({ days, names }: { days: RevenueDay[]; names: Names }) {
  const [shown, setShown] = useState<number | null>(null);
  const [only, setOnly] = useState<Plan | null>(null);
  const last = days.length - 1;
  const sold = PLAN_IDS.filter((id) => days.some((day) => day.plans[id] > 0));
  const plans = only !== null && sold.includes(only) ? [only] : sold;
  const totalOf = (day: RevenueDay) => totalUsd(day.plans, plans);
  const top = scaleTop(Math.max(...days.map(totalOf)));
  const [first] = days;
  const today = days[last];
  if (first === undefined || today === undefined) return null;

  // Each band sits on the plans before it, and has no line on the days its plan earns nothing.
  const bands = plans.map((plan, index) => {
    const below = plans.slice(0, index);
    const floor = days.map((day) => below.reduce((total, id) => total + day.plans[id], 0));
    const edge = days.map((day, at) => top - (floor[at] ?? 0) - day.plans[plan]);
    const back = floor.map((value, at) => `V${top - value}H${at}`).reverse();
    const isBlank = (at: number) => (days[at]?.plans[plan] ?? 0) === 0;
    return {
      plan,
      area: `M0,${top}${edge.map((y, at) => `V${y}H${at + 1}`).join("")}${back.join("")}Z`,
      line: `M0,${edge[0]}${edge
        .map((y, at) =>
          isBlank(at) && (at === 0 || isBlank(at - 1)) ? `M${at + 1},${y}` : `V${y}H${at + 1}`,
        )
        .join("")}`,
    };
  });

  const active = shown === null ? undefined : days[Math.min(shown, last)];
  const readout = (day: RevenueDay) =>
    [
      `${dayName(day.day, FULL_DAY)}: ${usd(totalOf(day))}`,
      ...plans.map((id) => `${words(id)} ${usd(day.plans[id])}`),
    ].join(", ");
  const follow = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = Math.floor(((event.clientX - box.left) / box.width) * days.length);
    setShown(Math.min(last, Math.max(0, at)));
  };
  const step = (event: KeyboardEvent) => {
    const from = shown ?? last;
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key];
    if (event.key === "Escape") setShown(null);
    if (to === undefined) return;
    event.preventDefault();
    setShown(Math.min(last, Math.max(0, to)));
  };
  const change = totalOf(today) - totalOf(first);
  const position = `${((Math.min(shown ?? last, last) + 0.5) / days.length) * 100}%`;
  return (
    <div className="revenue">
      <div className="revenue-head">
        <div>
          <p className="stat-value">{usd(totalOf(today))}</p>
          <Change
            words={
              change === 0
                ? t("changeSame")
                : t(change > 0 ? "changeUp" : "changeDown", { change: usd(Math.abs(change)) })
            }
            direction={change === 0 ? "neutral" : change > 0 ? "better" : "worse"}
            compared={t("cloudSince", { day: dayName(first.day) })}
          />
        </div>
        {sold.length > 1 && (
          <fieldset className="plan-filter">
            <legend className="visually-hidden">{t("cloudOnePlan")}</legend>
            {sold.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={only === id}
                onClick={() => setOnly(only === id ? null : id)}
              >
                <PlanDot plan={id} />
                {words(id)} <b>{usd(today.plans[id])}</b>
              </button>
            ))}
          </fieldset>
        )}
      </div>
      <div className="plot">
        {[top, top / 2, 0].map((value, index) => (
          <span key={value} className="plot-scale" style={{ top: `${index * 50}%` }}>
            {usd(value)}
          </span>
        ))}
        <div
          className="plot-area"
          role="slider"
          tabIndex={0}
          aria-label={t("cloudMonthly")}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={Math.min(shown ?? last, last)}
          aria-valuetext={readout(active ?? today)}
          onPointerMove={follow}
          onPointerDown={follow}
          // A finger lifts off the chart to read the card.
          onPointerLeave={(event) => event.pointerType === "mouse" && setShown(null)}
          onKeyDown={step}
          onBlur={() => setShown(null)}
        >
          <svg viewBox={`0 0 ${days.length} ${top}`} preserveAspectRatio="none" aria-hidden="true">
            {bands.map(({ plan, line, area }) => (
              <g key={plan} data-plan={plan}>
                <path className="band" d={area} />
                <path className="band-line" d={line} />
              </g>
            ))}
          </svg>
          {active !== undefined && (
            <>
              <span className="plot-cursor" style={{ left: position }} aria-hidden="true">
                {plans.map((id, index) =>
                  active.plans[id] === 0 ? null : (
                    <i
                      key={id}
                      data-plan={id}
                      style={{
                        bottom: `${(plans.slice(0, index + 1).reduce((total, one) => total + active.plans[one], 0) / top) * 100}%`,
                      }}
                    />
                  ),
                )}
              </span>
              <DayCard
                day={active}
                names={names}
                plans={plans}
                total={totalOf(active)}
                isLate={(shown ?? 0) > last / 2}
                left={position}
              />
            </>
          )}
        </div>
      </div>
      <Axis days={days} />
    </div>
  );
}

function DayCard({
  day,
  names,
  plans,
  total,
  isLate,
  left,
}: {
  day: RevenueDay;
  names: Names;
  plans: Plan[];
  total: number;
  /** In the right half, where the card opens to the left of its day. */
  isLate: boolean;
  left: string;
}) {
  const { gained, lost } = sides(day.changes, names, plans);
  return (
    <span className={isLate ? "day-card late" : "day-card"} style={{ left }} aria-hidden="true">
      <span>{dayName(day.day, CARD_DAY)}</span>
      <b className="day-total">{usd(total)}</b>
      {plans.length > 1 &&
        [...plans].reverse().map((id) => (
          <span key={id} className="day-card-row">
            <PlanDot plan={id} />
            {words(id)}
            <b>{usd(day.plans[id])}</b>
          </span>
        ))}
      {[gained, lost].map(
        (group) =>
          group.length > 0 && (
            <span key={group === gained ? "gained" : "lost"} className="day-card-change">
              {signed(sumOf(group))} {who(group)}
            </span>
          ),
      )}
    </span>
  );
}

function Axis({ days }: { days: RevenueDay[] }) {
  return (
    <div className="plot-axis" aria-hidden="true">
      {[0, Math.floor((days.length - 1) / 2), days.length - 1].map((at) => (
        <span key={at}>{dayName(days[at]?.day ?? "")}</span>
      ))}
    </div>
  );
}

const WEEK = 7;

/**
 * The monthly revenue gained above the line, and lost below it. One bar a day, or one a week in a
 * period longer than a month.
 */
export function ChangesChart({ days, names }: { days: RevenueDay[]; names: Names }) {
  const size = days.length > 31 ? WEEK : 1;
  // Whole weeks end today, so only the first bar can be shorter.
  const extra = days.length % size;
  const bars = Array.from({ length: Math.ceil(days.length / size) }, (_, index) => {
    const end = extra === 0 ? (index + 1) * size : extra + index * size;
    return days.slice(Math.max(0, end - size), end);
  }).map((span) => {
    const from = span[0]?.day ?? "";
    const to = span.at(-1)?.day ?? "";
    return {
      from,
      name:
        from === to
          ? dayName(from, FULL_DAY)
          : t("cloudDays", { from: dayName(from), to: dayName(to) }),
      ...sides(
        span.flatMap((day) => day.changes),
        names,
      ),
    };
  });
  const changes = days.flatMap((day) => day.changes);
  if (changes.length === 0) return <p className="note">{t("cloudNoChanges")}</p>;
  const most = (value: (bar: (typeof bars)[number]) => number) => Math.max(...bars.map(value));
  const mostLost = most((bar) => -sumOf(bar.lost));
  const up = scaleTop(most((bar) => sumOf(bar.gained)));
  const down = mostLost === 0 ? 0 : scaleTop(mostLost);
  const height = (amount: number) => `${(Math.abs(amount) / (up + down)) * 100}%`;
  const zero = height(up);
  return (
    <>
      <div className="plot changes" aria-hidden="true">
        <span className="plot-scale" style={{ top: 0 }}>
          {signed(up)}
        </span>
        <span className="plot-scale" style={{ top: zero }}>
          {usd(0)}
        </span>
        {down > 0 && (
          <span className="plot-scale" style={{ top: "100%" }}>
            {signed(-down)}
          </span>
        )}
        <div className="plot-area">
          <span className="plot-zero" style={{ top: zero }} />
          {bars.map(({ from, name, gained, lost }) => (
            <span key={from} className="change-bar">
              <span
                style={{ height: zero }}
                data-value={gained.length > 0 ? `${signed(sumOf(gained))} ${who(gained)}` : "$0"}
                data-label={name}
              >
                <i
                  className="gained"
                  data-tip-anchor=""
                  style={{ height: barHeight(gained, up) }}
                />
              </span>
              {down > 0 && (
                <span
                  style={{ height: height(down) }}
                  data-value={lost.length > 0 ? `${signed(sumOf(lost))} ${who(lost)}` : "$0"}
                  data-label={name}
                >
                  <i
                    className="lost"
                    data-tip-anchor=""
                    style={{ height: barHeight(lost, down) }}
                  />
                </span>
              )}
            </span>
          ))}
        </div>
      </div>
      <Axis days={days} />
      <details className="report-table">
        <summary>{t("cloudShowChanges")}</summary>
        <NumberTable
          label={t("cloudChanges")}
          head={[t("cloudCustomer"), t("resultDay"), t("cloudPlanName"), t("cloudChange")]}
          rows={changes
            .map((change, index) => ({
              key: String(index),
              cells: [
                nameOf(names, change),
                dayName(change.day),
                words(change.plan),
                signed(totalUsd(change.plans)),
              ],
            }))
            .reverse()}
        />
      </details>
    </>
  );
}

/** A bar's part of its own side of the line. */
const barHeight = (changes: Named[], top: number) => `${(Math.abs(sumOf(changes)) / top) * 100}%`;
