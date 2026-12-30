/** @jsxImportSource react */
import type { ReactNode } from "react";
import type { HelpCenterSettings, HelpOldPages, HelpPageProblem, WorkspaceApi } from "./api.ts";
import { DomainRecord, toolAt, useDomainCheck } from "./help-parts.tsx";
import { Icon } from "./icons.tsx";
import { useAction, useLoad, usePolling } from "./load.ts";
import { oneOrMany, type TextId, t } from "./text.ts";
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

function Report({
  report,
  busy,
  onCheck,
}: {
  report: HelpOldPages;
  busy: boolean;
  onCheck(): void;
}) {
  const { total, checked, withProblems, withoutAddress, pages } = report;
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
      {withoutAddress > 0 && (
        <p>
          {t(oneOrMany(withoutAddress, "helpNoAddressOne", "helpNoAddressMany"), {
            count: count(withoutAddress),
          })}
        </p>
      )}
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
 * Help center > Move from your old tool: how to switch with every address kept, and how the old pages
 * compare with the ones here. A help center on the tool's own address first moves to the team's
 * domain, because only then can its links outlive the tool. One in a folder of the team's site
 * switches with the site's own rule, and not with a DNS record.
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
  const status = useDomainCheck(api, onReload);
  const again = useAction(report.reload);
  const isChecking = report.data !== null && report.data.checked < report.data.total;
  usePolling(report.reload, POLL_MS, isChecking);
  if (report.data === null) return <Loading failure={report.failure} />;

  const { formerOrigin, domain, folderUrl, isPublic, defaultUrl } = center;
  const former = formerOrigin === null ? null : toolAt(formerOrigin);
  const tool = former?.name ?? t("helpOldTool");
  const hostname = domain?.hostname ?? t("helpDomainPlaceholder");
  const { checked, total, withProblems, forwarded } = report.data;
  const isChecked = total > 0 && checked === total;
  const settingsButton = (
    <div className="actions">
      <button type="button" className="pill small" onClick={onSettings}>
        {t("helpOpenSettings")}
      </button>
    </div>
  );
  const later = <p className="hint">{t("helpStepLater")}</p>;
  const compareStep = (
    <Step isDone={isChecked && withProblems === 0} title={t("helpStepCheck")}>
      <p>{t("helpStepCheckText")}</p>
    </Step>
  );
  const domainStep = (
    <Step isDone={domain !== null} title={t("helpStepDomain")}>
      <p>{t("helpStepDomainText")}</p>
      {domain === null && settingsButton}
    </Step>
  );
  const publishStep = (
    <Step isDone={isPublic} title={t("helpStepPublish")}>
      <p>{t("helpStepPublishText")}</p>
      {isPublic ? (
        <p>
          <a href={defaultUrl} target="_blank" rel="noopener noreferrer">
            {defaultUrl}
          </a>
        </p>
      ) : (
        settingsButton
      )}
    </Step>
  );
  const isForwarding = former === null || (isChecked && forwarded > 0);
  const switchSteps = domain !== null && (
    <>
      {publishStep}
      <Step isDone={domain.isVerified} title={t("helpStepProve", { domain: hostname })}>
        <p>{t("helpStepProveText")}</p>
        {!domain.isVerified &&
          (isPublic ? <DomainRecord type="TXT" domain={domain} status={status} /> : later)}
      </Step>
      <Step isDone={status.found?.isLive === true} title={t("helpStepPoint", { domain: hostname })}>
        <p>{t("helpStepPointText", { domain: hostname })}</p>
        {isPublic && domain.isVerified && isForwarding ? (
          <>
            {former !== null && forwarded < total && (
              <p className="help-warning">
                <Icon name="warning" size={18} />
                <span>
                  {t("helpStepNotForwarded", {
                    count: (total - forwarded).toLocaleString(),
                    total: total.toLocaleString(),
                    domain: hostname,
                    tool,
                  })}
                </span>
              </p>
            )}
            <DomainRecord type="CNAME" domain={domain} status={status} />
          </>
        ) : (
          later
        )}
        <p>{t(former === null ? "helpStepKeepOld" : "helpStepKeepForwards", { tool })}</p>
      </Step>
    </>
  );
  return (
    <>
      {former === null ? (
        <PageRow title={t("helpMoveOwnTitle")} help={t("helpMoveOwnText", { domain: hostname })}>
          <ol className="import-steps">
            {compareStep}
            {switchSteps || domainStep}
          </ol>
        </PageRow>
      ) : former.isToolAddress ? (
        <PageRow title={t("helpMoveToolTitle", { tool })}>
          <p className="help-warning">
            <Icon name="warning" size={18} />
            <span>{t("helpMoveToolText", { host: former.host, tool })}</span>
          </p>
          <ol className="import-steps">
            {domainStep}
            <Step
              isDone={domain !== null && isChecked && forwarded === total}
              title={t("helpStepConnect", { domain: hostname, tool })}
            >
              <p>{t("helpStepConnectText", { host: former.host, domain: hostname, tool })}</p>
              {domain !== null && isChecked && (
                <p>
                  {t("helpStepForwarded", {
                    count: forwarded.toLocaleString(),
                    total: total.toLocaleString(),
                    domain: hostname,
                  })}
                </p>
              )}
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
      ) : (
        <PageRow
          title={t("helpMoveOwnTitle")}
          help={t("helpMoveFolderText", { url: formerOrigin ?? "" })}
          docs={[{ path: "help-center#a-folder-of-your-site", text: "helpFolderDocs" }]}
        >
          <ol className="import-steps">
            {compareStep}
            {publishStep}
            <Step isDone={folderUrl === formerOrigin} title={t("helpStepFolder")}>
              <p>{t("helpStepFolderText", { url: formerOrigin ?? "" })}</p>
              {folderUrl !== formerOrigin && (isPublic ? settingsButton : later)}
            </Step>
            <Step title={t("helpStepProxy")}>
              <p>{t("helpStepProxyText", { from: formerOrigin ?? "", to: defaultUrl })}</p>
              <p>{t("helpStepKeepOld")}</p>
            </Step>
          </ol>
        </PageRow>
      )}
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
