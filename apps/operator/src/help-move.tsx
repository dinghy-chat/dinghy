/** @jsxImportSource react */
import { type ReactNode, useState } from "react";
import type { HelpCenterSettings, HelpOldPages, HelpPageProblem, WorkspaceApi } from "./api.ts";
import { DnsRecordCard, type FoundRecords, toolAt } from "./help-parts.tsx";
import { Icon } from "./icons.tsx";
import { type Action, useAction, useLoad, usePolling } from "./load.ts";
import { type TextId, t } from "./text.ts";
import { ErrorNote, Loading, PageRow } from "./ui.tsx";

const POLL_MS = 4000;

const PROBLEM_TEXT: Record<HelpPageProblem, TextId> = {
  missing: "helpProblemMissing",
  unreachable: "helpProblemUnreachable",
  address: "helpProblemAddress",
  title: "helpProblemTitle",
  language: "helpProblemLanguage",
  headings: "helpProblemHeadings",
  text: "helpProblemText",
  images: "helpProblemImages",
  links: "helpProblemLinks",
  not_forwarded: "helpProblemNotForwarded",
};

function Step({
  isDone = false,
  title,
  children,
}: {
  isDone?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <li data-complete={isDone}>
      <div className="help-step">
        <b>
          {title}
          {isDone && <span className="chip open">{t("helpStepDone")}</span>}
        </b>
        {children}
      </div>
    </li>
  );
}

/** The DNS records of the switch, and a button that looks for them. */
function Records({
  type,
  center,
  found,
  check,
  onCheck,
}: {
  type: "TXT" | "CNAME";
  center: HelpCenterSettings;
  found: FoundRecords;
  check: Action;
  onCheck(): void;
}) {
  const record = center.domain?.records.find((one) => one.type === type);
  if (record === undefined) return null;
  return (
    <>
      <DnsRecordCard
        record={record}
        isFound={found === null ? null : found[type === "TXT" ? "txt" : "cname"]}
      />
      <div className="actions">
        <button type="button" className="pill small" disabled={check.busy} onClick={onCheck}>
          {t(check.busy ? "helpDnsChecking" : "helpDnsCheck")}
        </button>
      </div>
    </>
  );
}

function Report({
  report,
  busy,
  onCheck,
}: {
  report: HelpOldPages;
  busy: boolean;
  onCheck(): void;
}) {
  const { total, checked, withProblems, pages } = report;
  const isChecking = checked < total;
  const count = (value: number) => value.toLocaleString();
  return (
    <>
      <p role="status">
        {isChecking
          ? t("helpCheckRunning", { checked: count(checked), total: count(total) })
          : withProblems === 0
            ? t("helpCheckClean", { total: count(total) })
            : t("helpCheckProblems", { count: count(withProblems), total: count(total) })}
      </p>
      {pages.length > 0 && (
        <ul className="items help-report">
          {pages.map((page) => (
            <li key={page.path} className="item-row tool-row">
              <div className="item-text">
                <strong className="item-name">{page.title}</strong>
                <code>{page.path}</code>
                <ul className="help-problems">
                  {page.problems.map((problem) => (
                    <li key={problem}>{t(PROBLEM_TEXT[problem])}</li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages.length < withProblems && (
        <p className="hint">{t("helpCheckMore", { count: count(pages.length) })}</p>
      )}
      <div className="actions">
        <button
          type="button"
          className="pill small"
          disabled={busy || isChecking}
          onClick={onCheck}
        >
          {t("helpCheckAgain")}
        </button>
      </div>
    </>
  );
}

/**
 * Help center > Old addresses: how to switch from the old tool with every address kept, and how its
 * pages compare with the ones here. A help center on the tool's own address first moves to the
 * team's domain, because only then can its links outlive the tool.
 */
export function MoveTab({
  api,
  center,
  onSettings,
  onReload,
}: {
  api: WorkspaceApi;
  center: HelpCenterSettings;
  onSettings(): void;
  onReload(): void;
}) {
  const report = useLoad(() => api.helpOldPages(), [api]);
  const [found, setFound] = useState<FoundRecords>(null);
  const check = useAction(onReload);
  const again = useAction(report.reload);
  const isChecking = report.data !== null && report.data.checked < report.data.total;
  usePolling(report.reload, POLL_MS, isChecking);
  if (report.data === null) return <Loading failure={report.failure} />;

  const { formerOrigin, domain, isPublic } = center;
  const former = formerOrigin === null ? null : toolAt(formerOrigin);
  const tool = former?.name ?? t("helpOldTool");
  const hostname = domain?.hostname ?? t("helpDomainPlaceholder");
  const { checked, total, withProblems, pages } = report.data;
  const isChecked = total > 0 && checked === total;
  const isForwarded =
    domain !== null &&
    isChecked &&
    !pages.some((page) => page.problems.some((one) => one === "not_forwarded"));
  const onCheck = () => void check.run(async () => setFound(await api.checkHelpDomain()));
  const settingsButton = (
    <div className="actions">
      <button type="button" className="pill small" onClick={onSettings}>
        {t("helpOpenSettings")}
      </button>
    </div>
  );
  const records = { center, found, check, onCheck };
  const switchSteps = domain !== null && (
    <>
      <Step isDone={isPublic} title={t("helpStepPublish")}>
        <p>{t("helpStepPublishText")}</p>
        <p>
          <a href={center.defaultUrl} target="_blank" rel="noopener noreferrer">
            {center.defaultUrl}
          </a>
        </p>
        {!isPublic && settingsButton}
      </Step>
      <Step isDone={domain.isVerified} title={t("helpStepProve", { domain: hostname })}>
        <p>{t("helpStepProveText")}</p>
        {!domain.isVerified && <Records type="TXT" {...records} />}
      </Step>
      <Step isDone={found?.cname === true} title={t("helpStepPoint", { domain: hostname })}>
        <p>{t("helpStepPointText", { domain: hostname })}</p>
        <Records type="CNAME" {...records} />
        <p>{t(former === null ? "helpStepKeepOld" : "helpStepKeepForwards", { tool })}</p>
      </Step>
    </>
  );
  return (
    <>
      {former === null ? (
        <PageRow title={t("helpMoveOwnTitle")} help={t("helpMoveOwnText", { domain: hostname })}>
          <ol className="import-steps">
            <Step isDone={isChecked && withProblems === 0} title={t("helpStepCheck")}>
              <p>{t("helpStepCheckText")}</p>
            </Step>
            {switchSteps || (
              <Step title={t("helpStepDomain")}>
                <p>{t("helpStepDomainText")}</p>
                {settingsButton}
              </Step>
            )}
          </ol>
        </PageRow>
      ) : (
        <PageRow title={t("helpMoveToolTitle", { tool })}>
          <p className="help-warning">
            <Icon name="warning" size={18} />
            <span>{t("helpMoveToolText", { host: former.host, tool })}</span>
          </p>
          <ol className="import-steps">
            <Step isDone={domain !== null} title={t("helpStepDomain")}>
              <p>{t("helpStepDomainText")}</p>
              {domain === null && settingsButton}
            </Step>
            <Step isDone={isForwarded} title={t("helpStepConnect", { domain: hostname, tool })}>
              <p>{t("helpStepConnectText", { host: former.host, domain: hostname, tool })}</p>
              {former.ownDomainHelp !== null && (
                <a
                  className="doc-link"
                  href={former.ownDomainHelp}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="book" size={15} />
                  {t("helpStepConnectLink", { tool })}
                </a>
              )}
            </Step>
            <Step title={t("helpStepWait")}>
              <p>{t("helpStepWaitText", { domain: hostname })}</p>
            </Step>
            {switchSteps}
          </ol>
        </PageRow>
      )}
      <ErrorNote text={check.failure} />
      <PageRow title={t("helpReportTitle")} help={t("helpReportHelp")}>
        <Report
          report={report.data}
          busy={again.busy}
          onCheck={() => void again.run(() => api.checkHelpOldPages())}
        />
        <ErrorNote text={again.failure} />
      </PageRow>
    </>
  );
}
