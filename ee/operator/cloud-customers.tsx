// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import { useState } from "react";
import { getCloudPerson, type Me } from "../../apps/operator/src/api.ts";
import { mailtoHref, shortDate } from "../../apps/operator/src/format.ts";
import { Icon } from "../../apps/operator/src/icons.tsx";
import { useLoad } from "../../apps/operator/src/load.ts";
import { type TextId, t } from "../../apps/operator/src/text.ts";
import {
  AppLink,
  Avatar,
  Choices,
  CopyIcon,
  Loading,
  StatusNote,
} from "../../apps/operator/src/ui.tsx";
import { SOURCE_NAMES } from "../discovery.ts";
import { PLANS, TRIAL_STORAGE_GB } from "../plans.ts";
import { type Customer, usd, words } from "./cloud-parts.tsx";

const ISSUES: Record<Customer["issues"][number], { label: TextId; tone: "bad" | "warn" }> = {
  payment_failed: { label: "cloudIssuePayment", tone: "bad" },
  waiting: { label: "cloudIssueWaiting", tone: "warn" },
  quiet: { label: "cloudIssueQuiet", tone: "warn" },
  setup: { label: "cloudIssueSetup", tone: "warn" },
  suspended: { label: "cloudIssueSuspended", tone: "bad" },
  ending: { label: "cloudIssueEnding", tone: "warn" },
  limit: { label: "cloudIssueLimit", tone: "warn" },
};

const FILTERS = [
  { value: "all", label: "cloudAll", holds: () => true },
  { value: "attention", label: "cloudAttention", holds: (team) => team.issues.length > 0 },
  { value: "paying", label: "cloudPaying", holds: (team) => team.paying },
  { value: "trial", label: "cloudTrial", holds: (team) => team.trialing },
  { value: "unpaid", label: "cloudUnpaid", holds: (team) => team.activatedAt === null },
  {
    value: "ended",
    label: "cloudEnded",
    holds: (team) => team.activatedAt !== null && !team.paying && !team.trialing,
  },
  {
    value: "failed",
    label: "cloudIssuePayment",
    holds: (team) => team.issues.includes("payment_failed"),
  },
  { value: "ending", label: "cloudIssueEnding", holds: (team) => team.issues.includes("ending") },
] as const satisfies readonly {
  value: string;
  label: TextId;
  holds(team: Customer): boolean;
}[];
export type CustomerFilter = (typeof FILTERS)[number]["value"];

/** Where a team without a problem is. */
function statusText(team: Customer): TextId {
  if (team.trialing) return "cloudTrial";
  if (!team.paying) return team.activatedAt === null ? "cloudUnpaid" : "cloudEnded";
  if (team.installed === null) return "cloudNew";
  if (team.chats === 0) return "cloudNoChats";
  return team.answered > 0 ? "cloudAnswersChats" : "cloudNoReply";
}

function widgetText(team: Customer): string {
  if (team.lastLoad !== null) return t("cloudLastSeen", { day: shortDate(team.lastLoad) });
  if (team.installed !== null) return t("cloudFirstSeen", { day: shortDate(team.installed) });
  if (!team.hasSite) return t("cloudNoSite");
  return t(team.refused ? "cloudRefused" : "cloudNeverSeen");
}

const BILLING_DATES: Partial<Record<Customer["billing"]["state"], TextId>> = {
  trial: "cloudTrialEnds",
  active: "cloudRenews",
  ending: "cloudEnds",
  payment_failed: "cloudGraceEnds",
  read_only: "cloudDeletes",
};

function billingText(team: Customer): string | null {
  const id = BILLING_DATES[team.billing.state];
  if (id === undefined || team.billing.date === null) return null;
  return t(id, { day: shortDate(team.billing.date) });
}

const limitsOf = (team: Customer) => PLANS[team.plan ?? "cloud"];
const seatsText = (team: Customer) =>
  t("cloudSeats", { count: team.members + team.invites, limit: limitsOf(team).operators });
const storageText = (team: Customer) =>
  t("cloudStorage", {
    used: team.storage.toFixed(1),
    limit: team.trialing ? TRIAL_STORAGE_GB : limitsOf(team).storageGB,
  });

/** The fact that says what to do about the team's first problem, or how its widget is. */
function hint(team: Customer): string | null {
  switch (team.issues[0]) {
    case "payment_failed":
    case "ending":
      return billingText(team);
    case "waiting":
      return team.oldest === null
        ? null
        : t("cloudOldest", { count: team.waiting, day: shortDate(team.oldest) });
    case "limit":
      return `${seatsText(team)} · ${storageText(team)}`;
    default:
      return widgetText(team);
  }
}

const day = (iso: string | null) => (iso === null ? null : shortDate(iso));
const known = (value: string | null) => (value === null ? null : words(value));

/** A group of facts. One that is not known yet is left out. */
function Facts({ title, facts }: { title: TextId; facts: [TextId, string | number | null][] }) {
  return (
    <div>
      <h4>{t(title)}</h4>
      <dl>
        {facts.map(
          ([label, value]) =>
            value !== null && (
              <div key={label}>
                <dt>{t(label)}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </div>
  );
}

function IssueChip({ issue }: { issue: Customer["issues"][number] }) {
  const { label, tone } = ISSUES[issue];
  return <span className={`chip ${tone}`}>{t(label)}</span>;
}

/** Where the owner says they heard of Dinghy, such as "AI assistant, Claude". */
export function reportedText({ reportedSource, sourceDetail }: Customer): string | null {
  if (reportedSource === null) return null;
  const name = SOURCE_NAMES[reportedSource];
  return sourceDetail === null ? name : `${name}, ${sourceDetail}`;
}

function CustomerRow({ team, me }: { team: Customer; me: Me }) {
  const [issue, ...others] = team.issues;
  // The welcome chat is in Dinghy's own workspace, which this operator may not be in.
  const opensChat =
    team.conversation !== null && me.workspaces.some((one) => one.workspaceId === team.founder);
  return (
    <details className="customer">
      <summary>
        <Avatar name={team.name} />
        <span className="who-lines">
          <strong>{team.name}</strong>
          <small>
            {!team.paying || team.plan === null
              ? ((team.billing.state === "trial" ? billingText(team) : null) ??
                t("cloudJoined", { day: shortDate(team.created) }))
              : team.price === null
                ? words(team.plan)
                : t("cloudPlan", { plan: words(team.plan), price: usd(team.price) })}
          </small>
        </span>
        <span className="customer-state">
          {issue === undefined ? (
            <span className="chip">{t(statusText(team))}</span>
          ) : (
            <IssueChip issue={issue} />
          )}
          <small>{hint(team)}</small>
        </span>
        <Icon name="chevron" size={12} />
      </summary>
      <div className="customer-facts">
        {others.length > 0 && (
          <p className="customer-wide">
            {others.map((one) => (
              <IssueChip key={one} issue={one} />
            ))}
          </p>
        )}
        <Facts
          title="cloudBilling"
          facts={[
            ["cloudSignedUp", shortDate(team.created)],
            ["cloudFirstPayment", day(team.firstPaidAt)],
            ["cloudNextDate", billingText(team)],
            ["cloudReason", known(team.feedback)],
            ["cloudFoundBy", reportedText(team)],
            ["cloudCameFrom", known(team.signupSource)],
          ]}
        />
        <Facts
          title="cloudUsage"
          facts={[
            ["cloudWidget", widgetText(team)],
            ["cloudNewChats", team.chats],
            ["cloudAnswered", team.answered],
            ["cloudByBots", team.automated],
            ["cloudLastReply", day(team.lastReply)],
            ["cloudWaiting", team.waiting],
          ]}
        />
        <Facts
          title="cloudAccount"
          facts={[
            ["cloudTeam", seatsText(team)],
            ["cloudFiles", storageText(team)],
            ["cloudImport", known(team.source)],
            ["cloudLastEmail", known(team.lastMail)],
            ["cloudEmailed", day(team.mailed)],
          ]}
        />
        <p className="customer-wide">
          {team.stripe !== null && (
            <a
              className="btn outline small"
              href={`https://dashboard.stripe.com/customers/${encodeURIComponent(team.stripe)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("cloudOpenStripe")}
              <Icon name="arrowUpRight" size={14} />
            </a>
          )}
          {opensChat && (
            <AppLink
              className="btn outline small"
              href={`/?workspace=${team.founder}&conversation=${team.conversation}`}
            >
              {t("cloudOpenChat")}
            </AppLink>
          )}
        </p>
      </div>
    </details>
  );
}

/** The teams as rows that open to their facts, or the `empty` words with none. */
export function CustomerRows({ teams, me, empty }: { teams: Customer[]; me: Me; empty: TextId }) {
  if (teams.length === 0) return <p className="note">{t(empty)}</p>;
  return (
    <div className="customer-list">
      {teams.map((team) => (
        <CustomerRow key={team.id} team={team} me={me} />
      ))}
    </div>
  );
}

const PERSON_ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const isPersonId = (text: string) => PERSON_ID.test(text);

/** The person behind an ID from PostHog, with their email and their teams. */
function PersonFound({ id, teams, me }: { id: string; teams: Customer[]; me: Me }) {
  const { data, failure } = useLoad(() => getCloudPerson(id), [id]);
  if (data === null) {
    return (
      <Loading failure={failure}>
        <StatusNote text="loading" />
      </Loading>
    );
  }
  const { person } = data;
  if (person === null) return <p className="note">{t("cloudNoPerson")}</p>;
  return (
    <>
      <section className="cloud-person" aria-label={person.name}>
        <Avatar name={person.name} />
        <span className="who-lines">
          <strong>{person.name}</strong>
          <a href={mailtoHref(person.email)}>{person.email}</a>
        </span>
        <CopyIcon value={person.email} label={t("copyValue", { name: t("emailLabel") })} />
      </section>
      <CustomerRows
        teams={teams.filter((team) => person.workspaceIds.includes(team.id))}
        me={me}
        empty="cloudPersonNoTeam"
      />
    </>
  );
}

export function Customers({
  teams,
  me,
  personId,
  filter,
  onFilter,
}: {
  teams: Customer[];
  me: Me;
  /** The person the address asks for, or null. */
  personId: string | null;
  filter: CustomerFilter;
  onFilter(filter: CustomerFilter): void;
}) {
  const [query, setQuery] = useState(personId ?? "");
  const wanted = query.trim().toLowerCase();
  const options = FILTERS.map(({ value, label, holds }) => ({
    value,
    label,
    count: teams.filter(holds).length,
  })).filter(({ value, count }) => count > 0 || value === "all" || value === filter);
  const holds = FILTERS.find(({ value }) => value === filter)?.holds ?? (() => true);
  return (
    <>
      <div className="search">
        <Icon name="search" size={18} />
        <input
          type="search"
          aria-label={t("cloudFind")}
          placeholder={t("cloudFindHint")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {isPersonId(wanted) ? (
        <PersonFound key={wanted} id={wanted} teams={teams} me={me} />
      ) : (
        <>
          <Choices<CustomerFilter>
            label={t("cloudFilter")}
            variant="pills"
            value={filter}
            options={options}
            onChange={onFilter}
          />
          <CustomerRows
            teams={teams.filter((team) => holds(team) && team.name.toLowerCase().includes(wanted))}
            me={me}
            empty={teams.length === 0 ? "cloudNoSignups" : "cloudNoMatch"}
          />
        </>
      )}
    </>
  );
}
