/** @jsxImportSource react */
import { useEffect, useState } from "react";
import {
  ApiError,
  type CountKind,
  type ImportJob,
  type ImportKind,
  type SkipReason,
  type WorkspaceApi,
} from "./api.ts";
import { clockTime, shortDate } from "./format.ts";
import { FailureNote } from "./import-fields.tsx";
import { type ImportTool, importTool } from "./import-tools.ts";
import { toolInSentence } from "./imported.tsx";
import { useLoad, usePolling } from "./load.ts";
import { settingsAddress } from "./nav.ts";
import { oneOrMany, type TextId, t } from "./text.ts";
import { AppLink, failureText, Loading } from "./ui.tsx";

const POLL_MS = 2000;

export const KIND_TEXT: Record<ImportKind, TextId> = {
  contacts: "importKindContacts",
  conversations: "importKindConversations",
  savedReplies: "importKindSavedReplies",
  labels: "importKindLabels",
  businessHours: "importKindBusinessHours",
  helpCenter: "importKindHelpCenter",
};

const COUNT_TEXT: Record<CountKind, [TextId, TextId]> = {
  contacts: ["importContactsOne", "importContactsMany"],
  conversations: ["importConversationsOne", "importConversationsMany"],
  savedReplies: ["importSavedRepliesOne", "importSavedRepliesMany"],
  labels: ["importLabelsOne", "importLabelsMany"],
  businessHours: ["importBusinessHoursOne", "importBusinessHoursMany"],
  helpCenter: ["importHelpArticlesOne", "importHelpArticlesMany"],
  messages: ["importMessagesOne", "importMessagesMany"],
  files: ["importFilesOne", "importFilesMany"],
};

const SKIP_TEXT: Record<SkipReason, TextId> = {
  shortcut_taken: "importSkipShortcutTaken",
  shortcut_invalid: "importSkipShortcutInvalid",
  saved_reply_limit: "importSkipSavedReplyLimit",
  label_limit: "importSkipLabelLimit",
  hours_set: "importSkipHoursSet",
  no_identity: "importSkipNoIdentity",
  file_unavailable: "importSkipFileUnavailable",
  file_not_allowed: "importSkipFileNotAllowed",
  storage_full: "importSkipStorageFull",
  too_many_files: "importSkipTooManyFiles",
  hidden_by_tool: "importSkipHiddenByTool",
  article_limit: "importSkipArticleLimit",
  category_limit: "importSkipCategoryLimit",
  edited_here: "importSkipEditedHere",
  address_taken: "importSkipAddressTaken",
  file_stays: "importSkipFileStays",
  too_long: "importSkipTooLong",
  empty: "importSkipEmpty",
  not_public: "importSkipNotPublic",
  deleted_here: "importSkipDeletedHere",
  stays_public: "importSkipStaysPublic",
  address_unknown: "importSkipAddressUnknown",
};

const ERROR_TEXT: Record<string, TextId> = {
  workspace_closed: "importErrorWorkspaceClosed",
  key_unreadable: "importErrorKeyUnreadable",
  write_failed: "importErrorWriteFailed",
};

const STATUS_TEXT: Record<ImportJob["status"], TextId> = {
  running: "importStatusRunning",
  done: "importStatusDone",
  failed: "importStatusFailed",
  cancelled: "importStatusCancelled",
};

/** "1,240 contacts", with the number as this browser writes it. */
export const countText = (kind: CountKind, count: number) => {
  const [one, many] = COUNT_TEXT[kind];
  return t(oneOrMany(count, one, many), { count: count.toLocaleString() });
};

const countLines = (counts: ImportJob["counts"]) =>
  Object.entries(counts).map(([kind, count]) => countText(kind as CountKind, count));

/** A refusal from the tool, in its own words, or the app's text for any other failure. */
export function importFailure(error: unknown): string {
  if (error instanceof ApiError && error.code === "source_refused" && error.detail !== null) {
    return t("importRefused", { message: error.detail });
  }
  if (error instanceof ApiError && error.code === "import_running") return t("importRunning");
  return t(failureText(error, { 413: "importFileTooBig" }));
}

function errorText(job: ImportJob): string | null {
  if (job.error === null) return null;
  const known = ERROR_TEXT[job.error];
  if (known !== undefined) return t(known);
  return t("importRefused", { message: job.error });
}

function Progress({ job, onCancel }: { job: ImportJob; onCancel(): void }) {
  const lines = countLines(job.counts);
  return (
    <div className="stack" role="status">
      <p className="import-progress">
        <span className="spinner" aria-hidden="true" />
        {t("importRunningFrom", { tool: toolInSentence(job.source) })}
      </p>
      <p className="hint">{t("importLiveChatGoesOn")}</p>
      {lines.length > 0 && <p>{lines.join(" · ")}</p>}
      {job.retryAt !== null && (
        <p className="hint">{t("importWaiting", { time: clockTime(job.retryAt) })}</p>
      )}
      <div className="actions">
        <button type="button" className="pill" onClick={onCancel}>
          {t("importCancel")}
        </button>
      </div>
    </div>
  );
}

function Summary({
  workspaceId,
  job,
  onAgain,
  onDone,
}: {
  workspaceId: string;
  job: ImportJob;
  onAgain(tool: ImportTool): void;
  onDone(): void;
}) {
  const lines = countLines(job.counts);
  const tool = importTool(job.source);
  return (
    <div className="stack">
      <h3>{t(STATUS_TEXT[job.status])}</h3>
      <FailureNote text={errorText(job)} />
      <p>
        {lines.length === 0 ? t("importNothingCame") : t("importCame", { list: lines.join(", ") })}
      </p>
      {job.counts.helpCenter !== undefined && (
        <div className="import-help">
          <p>{t("importHelpNext")}</p>
          <AppLink className="pill small" href={settingsAddress("articles", workspaceId)}>
            {t("importHelpOpen")}
          </AppLink>
        </div>
      )}
      {job.skipped.length > 0 && (
        <>
          <p>{t("importSkipped")}</p>
          <ul className="import-skipped">
            {job.skipped.map((one, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two skipped rows may share a name.
              <li key={index}>
                <b>{one.name}</b> {t(SKIP_TEXT[one.reason])}
              </li>
            ))}
          </ul>
        </>
      )}
      {tool && (
        <p className="hint">
          {t(
            tool.fields.some((field) => field.kind === "file")
              ? "importAgainFiles"
              : "importAgainHint",
          )}
        </p>
      )}
      <div className="actions">
        {tool && (
          <button type="button" className="pill dark" onClick={() => onAgain(tool)}>
            {t("importAgain")}
          </button>
        )}
        <button type="button" className="pill" onClick={onDone}>
          {t("done")}
        </button>
      </div>
    </div>
  );
}

/** One import: its progress every 2 seconds while it runs, then what came in and what did not. */
export function ImportJobView({
  api,
  jobId,
  onAgain,
  onDone,
  onEnded,
}: {
  api: WorkspaceApi;
  jobId: string;
  onAgain(tool: ImportTool): void;
  onDone(): void;
  /** It has ended, so the list of imports may have changed. */
  onEnded(): void;
}) {
  const loaded = useLoad(() => api.importJob(jobId), [api, jobId]);
  const job = loaded.data;
  const status = job?.status;
  const isRunning = status === "running";
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new status changes the list.
  useEffect(() => {
    if (status !== undefined && status !== "running") onEnded();
  }, [status]);
  usePolling(loaded.reload, POLL_MS, isRunning);
  const [failure, setFailure] = useState<string | null>(null);
  if (job === null) return <Loading failure={loaded.failure} />;
  const cancel = async () => {
    setFailure(null);
    try {
      loaded.setData(await api.cancelImport(job.id));
    } catch (error) {
      setFailure(importFailure(error));
    }
  };
  return (
    <>
      {isRunning ? (
        <Progress job={job} onCancel={() => void cancel()} />
      ) : (
        <Summary workspaceId={api.workspaceId} job={job} onAgain={onAgain} onDone={onDone} />
      )}
      <FailureNote text={failure} />
    </>
  );
}

export function PastImports({ jobs, onOpen }: { jobs: ImportJob[]; onOpen(job: ImportJob): void }) {
  if (jobs.length === 0) return <p className="hint">{t("importNoneYet")}</p>;
  return (
    <ul className="items">
      {jobs.map((job) => {
        const tool = importTool(job.source);
        const lines = countLines(job.counts);
        return (
          <li key={job.id} className="item-row tool-row">
            <div className="item-text">
              <span className="item-name">{tool === undefined ? job.source : t(tool.name)}</span>
              <span className="item-line">{[shortDate(job.createdAt), ...lines].join(" · ")}</span>
            </div>
            <div className="item-tools">
              <span className={job.status === "failed" ? "chip bad" : "chip"}>
                {t(STATUS_TEXT[job.status])}
              </span>
              <button
                type="button"
                className="pill small"
                aria-label={t("importViewLabel", { date: shortDate(job.createdAt) })}
                onClick={() => onOpen(job)}
              >
                {t("importView")}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
