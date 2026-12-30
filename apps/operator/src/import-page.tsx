/** @jsxImportSource react */
import { type FormEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import type { ImportJob, ImportKind, ImportPreview, Member, Role, WorkspaceApi } from "./api.ts";
import { toolAt } from "./help-parts.tsx";
import { Icon } from "./icons.tsx";
import { ConnectionField, FailureNote, FileField } from "./import-fields.tsx";
import { countText, ImportJobView, importFailure, KIND_TEXT, PastImports } from "./import-job.tsx";
import { IMPORT_TOOLS, type ImportTool, importTool, offeredKinds } from "./import-tools.ts";
import { useLoad, usePolling } from "./load.ts";
import { InviteDialog } from "./team.tsx";
import { oneOrMany, t } from "./text.ts";
import { Choices, Loading, Page, PageRow } from "./ui.tsx";

type Credential = Record<string, string>;

type Step = { at: "pick" } | { at: "setup"; tool: ImportTool } | { at: "job"; job: ImportJob };

function ToolIcon({ tool }: { tool: ImportTool }) {
  return (
    <svg width="32" height="32" aria-hidden="true">
      <use href={`/assets/import-tools.svg#${tool.id}`} />
    </svg>
  );
}

function ToolGrid({ onPick }: { onPick(tool: ImportTool): void }) {
  return (
    <ul className="import-tools">
      {IMPORT_TOOLS.map((tool) => (
        <li key={tool.id}>
          <button
            type="button"
            className="import-tool"
            aria-label={t("importChooseLabel", { tool: t(tool.name) })}
            onClick={() => onPick(tool)}
          >
            <ToolIcon tool={tool} />
            {t(tool.name)}
            <Icon name="chevronRight" size={15} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A file's bytes in base64, without the data URL's prefix. */
const base64Of = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

function ImportDetail({
  tool,
  stage,
  onHome,
  children,
}: {
  tool: ImportTool | undefined;
  stage: "connect" | "review" | "import";
  onHome(): void;
  children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const files = tool?.fields.some((field) => field.kind === "file");
  const stages = [
    { id: "connect", label: t(files ? "importUpload" : "importConnect") },
    { id: "review", label: t("importReview") },
    { id: "import", label: t("pageImport") },
  ];
  const current = stages.findIndex(({ id }) => id === stage);
  // Start each step at the heading, even when the previous form was scrolled to its last field.
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="page" aria-labelledby={titleId}>
      <div className="import-detail">
        <button type="button" className="text-button" onClick={onHome}>
          <Icon name="back" size={15} />
          {t("importBack")}
        </button>
        <header className="import-head">
          <h2 id={titleId} ref={title} tabIndex={-1}>
            {tool && <ToolIcon tool={tool} />}
            {tool ? t("importTitle", { tool: t(tool.inSentence) }) : t("pageImport")}
          </h2>
          <ol className="import-stages" aria-label={t("importStages")}>
            {stages.map(({ id, label }, index) => (
              <li
                key={id}
                aria-current={index === current ? "step" : undefined}
                data-complete={index < current}
              >
                <span aria-hidden="true">
                  {index < current ? <Icon name="check" size={15} /> : index + 1}
                </span>
                {label}
              </li>
            ))}
          </ol>
        </header>
        {children}
      </div>
    </section>
  );
}

function SetupGuide({ tool }: { tool: ImportTool }) {
  return (
    <div className="import-guide">
      <div>
        <h3>{t("importPrepare")}</h3>
        <ol className="import-steps">
          {tool.steps.map((step) => (
            <li key={step}>{t(step)}</li>
          ))}
        </ol>
      </div>
      <div className="import-notes">
        <h3>
          <Icon name="check" size={19} />
          {t("importIncluded")}
        </h3>
        <p>{t(tool.brings)}</p>
        <h3>
          <Icon name="info" size={18} />
          {t("importLimitations")}
        </h3>
        <p>{t(tool.cannot)}</p>
      </div>
    </div>
  );
}

// The server limits each credential value, including any base64-encoded archives.
const MAX_IMPORT_CHARS = 5_000_000;
// Four base64 characters per three bytes, with a newline between archives.
const encodedLength = (files: File[]) =>
  files.reduce((total, file) => total + Math.ceil(file.size / 3) * 4, files.length - 1);

function Setup({
  api,
  tool,
  role,
  members,
  emailAvailable,
  onHome,
  onStarted,
}: ImportPageProps & {
  tool: ImportTool;
  onHome(): void;
  onStarted(job: ImportJob): void;
}) {
  const [values, setValues] = useState<Credential>({});
  const [uploads, setUploads] = useState<Record<string, File[]>>({});
  const [review, setReview] = useState<{ credential: Credential; preview: ImportPreview } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const fileFields = tool.fields.filter((field) => field.kind === "file");
  const hasFiles = fileFields.length > 0;
  const complete =
    tool.fields.every((field) => field.kind === "file" || values[field.key]?.trim()) &&
    (!hasFiles || fileFields.some((field) => uploads[field.key]?.length));

  const check = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !complete) return;
    setFailure(null);
    setBusy(true);
    const credential = { ...values };
    try {
      for (const field of fileFields) {
        const files = uploads[field.key];
        const first = files?.[0];
        if (!files || !first) continue;
        const archives = field.reads === "archives";
        // Reject oversized selections before allocating the file contents.
        if (
          archives ? encodedLength(files) > MAX_IMPORT_CHARS : first.size > MAX_IMPORT_CHARS * 4
        ) {
          setFailure(t(archives ? "importArchiveLimit" : "importTextLimit"));
          return;
        }
        const text = archives
          ? (await Promise.all(files.map(base64Of))).join("\n")
          : await first.text();
        if (text.length > MAX_IMPORT_CHARS || !text.trim()) {
          setFailure(t(text.length > MAX_IMPORT_CHARS ? "importTextLimit" : "importEmptyFile"));
          return;
        }
        credential[field.key] = text;
      }
      try {
        setReview({ credential, preview: await api.checkImport(tool.id, credential) });
      } catch (error) {
        setFailure(importFailure(error));
      }
    } catch {
      setFailure(t("importReadError"));
    } finally {
      setBusy(false);
    }
  };

  if (review) {
    return (
      <ImportDetail key="review" tool={tool} stage="review" onHome={onHome}>
        <div className="import-panel">
          <ImportOptions
            api={api}
            role={role}
            members={members}
            emailAvailable={emailAvailable}
            tool={tool}
            {...review}
            onStarted={onStarted}
            onBack={() => setReview(null)}
          />
        </div>
      </ImportDetail>
    );
  }
  return (
    <ImportDetail key="connect" tool={tool} stage="connect" onHome={onHome}>
      <div className="import-setup">
        <SetupGuide tool={tool} />
        <form className="import-panel" onSubmit={(event) => void check(event)}>
          <h3>{t(hasFiles ? "importUploadTitle" : "importConnectionTitle")}</h3>
          <fieldset disabled={busy}>
            {tool.fields.map((field) =>
              field.kind === "text" ? (
                <ConnectionField
                  key={field.key}
                  field={field}
                  value={values[field.key] ?? ""}
                  onChange={(value) => {
                    setFailure(null);
                    setValues({ ...values, [field.key]: value });
                  }}
                />
              ) : (
                <FileField
                  key={field.key}
                  field={field}
                  files={uploads[field.key] ?? []}
                  disabled={busy}
                  onChange={(files) => {
                    setFailure(null);
                    setUploads({ ...uploads, [field.key]: files });
                  }}
                />
              ),
            )}
          </fieldset>
          {hasFiles && (
            <p className="hint">
              {t(tool.id === "tawkto" ? "importArchiveLimit" : "importTextLimit")}
            </p>
          )}
          <FailureNote text={failure} />
          <div className="actions">
            <button type="submit" className="pill dark" disabled={busy || !complete}>
              {busy ? t("importChecking") : t(hasFiles ? "importCheckFiles" : "importCheck")}
              <Icon name="arrowRight" size={16} />
            </button>
          </div>
        </form>
      </div>
    </ImportDetail>
  );
}

const AND_LIST = new Intl.ListFormat(undefined, { type: "conjunction" });

/** What Check found, such as "Found 100 contacts and 1 teammate. Dinghy counts conversations as it imports them." */
function estimates(offered: ImportKind[], preview: ImportPreview) {
  const unknown = offered.filter((kind) => preview.counts[kind] == null);
  const counts = offered.flatMap((kind) => {
    const count = preview.counts[kind];
    return count == null ? [] : [countText(kind, count)];
  });
  const teammates = preview.teammates.length;
  if (teammates > 0) {
    counts.push(
      t(oneOrMany(teammates, "importTeammatesOne", "importTeammatesMany"), {
        count: teammates.toLocaleString(),
      }),
    );
  }
  const found = counts.length > 0 ? t("importFound", { list: AND_LIST.format(counts) }) : "";
  const later =
    unknown.length > 0
      ? t("importCountedLater", {
          kinds: AND_LIST.format(unknown.map((kind) => t(KIND_TEXT[kind]).toLowerCase())),
        })
      : "";
  return [found, later].filter(Boolean).join(" ");
}

function KindPicker({
  offered,
  bring,
  onChange,
}: {
  offered: ImportKind[];
  bring: ImportKind[];
  onChange(bring: ImportKind[]): void;
}) {
  return (
    <fieldset className="events">
      <legend>{t("importBring")}</legend>
      {offered.map((kind) => (
        <label className="event-option" key={kind}>
          <input
            type="checkbox"
            checked={bring.includes(kind)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? offered.filter((one) => one === kind || bring.includes(one))
                  : bring.filter((one) => one !== kind),
              )
            }
          />
          <span className="event-text">{t(KIND_TEXT[kind])}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** What happens to the help center's addresses, before the team brings it. */
function HelpCenterNote({
  helpCenter: { url, isToolAddress, isRestricted },
}: {
  helpCenter: NonNullable<ImportPreview["helpCenter"]>;
}) {
  const { host, name: tool, isInFolder } = toolAt(url);
  return (
    <div className={isToolAddress ? "import-help warn" : "import-help"}>
      <h4>
        <Icon name={isToolAddress ? "warning" : "check"} size={18} />
        {isToolAddress ? t("importHelpToolTitle", { tool }) : t("importHelpOwnTitle")}
      </h4>
      <p>
        {isToolAddress
          ? t("importHelpToolText", { host, tool })
          : t(isInFolder ? "importHelpFolderText" : "importHelpOwnText", { host })}
      </p>
      {isRestricted && <p>{t("importHelpRestricted")}</p>}
    </div>
  );
}

function UserIdQuestion({
  ids,
  isConfirmed,
  onChange,
}: {
  ids: string[];
  isConfirmed: boolean;
  onChange(isConfirmed: boolean): void;
}) {
  const hintId = useId();
  return (
    <div className="stack">
      <p>{t("importIdsQuestion")}</p>
      <ul className="import-ids">
        {ids.map((id) => (
          <li key={id}>
            <code>{id}</code>
          </li>
        ))}
      </ul>
      <small className="hint" id={hintId}>
        {t("importIdsHint")}
      </small>
      <Choices<"yes" | "no">
        label={t("importIdsQuestion")}
        variant="outlined"
        describedBy={hintId}
        value={isConfirmed ? "yes" : "no"}
        options={[
          { value: "yes", label: "importIdsYes" },
          { value: "no", label: "importIdsNo" },
        ]}
        onChange={(value) => onChange(value === "yes")}
      />
    </div>
  );
}

function TeammateList({
  teammates,
  members,
  onInvite,
}: {
  teammates: ImportPreview["teammates"];
  members: Member[];
  onInvite(email: string): void;
}) {
  return (
    <ul className="items">
      {teammates.map((one) => {
        const member = members.find((each) => each.id === one.operatorId);
        return (
          <li key={one.sourceId} className="item-row tool-row">
            <div className="item-text">
              <span className="item-name">{one.name}</span>
              <span className="item-line">
                {member !== undefined
                  ? t("importTeammateMatched", { name: member.name })
                  : one.email === null
                    ? t("importTeammateNoEmail")
                    : t("importTeammateNotMember", { email: one.email })}
              </span>
            </div>
            {member === undefined && one.email !== null && (
              <div className="item-tools">
                <button
                  type="button"
                  className="pill small"
                  aria-label={t("importInviteLabel", { name: one.name })}
                  onClick={() => onInvite(one.email ?? "")}
                >
                  {t("importInvite")}
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ImportOptions({
  api,
  role,
  members,
  emailAvailable,
  tool,
  credential,
  preview,
  onStarted,
  onBack,
}: {
  api: WorkspaceApi;
  role: Role;
  members: Member[];
  emailAvailable: boolean;
  tool: ImportTool;
  credential: Credential;
  preview: ImportPreview;
  onStarted(job: ImportJob): void;
  onBack(): void;
}) {
  // Not every account has a help center, or a key that can read it.
  const offered = offeredKinds(tool, credential).filter(
    (kind) => kind !== "helpCenter" || preview.helpCenter !== undefined,
  );
  const [bring, setBring] = useState(offered);
  const [isConfirmed, setConfirmed] = useState(false);
  const [inviting, setInviting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async () => {
    setFailure(null);
    setBusy(true);
    try {
      const job = await api.startImport({
        source: tool.id,
        credential,
        bring,
        appUserIdsConfirmed: isConfirmed,
      });
      onStarted(job);
    } catch (error) {
      setFailure(importFailure(error));
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <h3>{t("importReviewTitle")}</h3>
      <p>{estimates(offered, preview)}</p>
      <KindPicker offered={offered} bring={bring} onChange={setBring} />
      {preview.helpCenter !== undefined && bring.includes("helpCenter") && (
        <HelpCenterNote helpCenter={preview.helpCenter} />
      )}
      {preview.sampleAppUserIds.length > 0 && (
        <UserIdQuestion
          ids={preview.sampleAppUserIds}
          isConfirmed={isConfirmed}
          onChange={setConfirmed}
        />
      )}
      {preview.teammates.length > 0 && (
        <>
          <p>{t("importTeammatesHelp")}</p>
          <TeammateList teammates={preview.teammates} members={members} onInvite={setInviting} />
        </>
      )}
      <FailureNote text={failure} />
      <div className="actions">
        <button
          type="button"
          className="pill dark"
          disabled={busy || bring.length === 0}
          onClick={() => void start()}
        >
          {t("importStart")}
        </button>
        <button type="button" className="pill" disabled={busy} onClick={onBack}>
          {t("importEdit")}
        </button>
      </div>
      {inviting !== null && (
        <InviteDialog
          api={api}
          role={role}
          emailAvailable={emailAvailable}
          email={inviting}
          onClose={() => setInviting(null)}
        />
      )}
    </div>
  );
}

interface ImportPageProps {
  api: WorkspaceApi;
  role: Role;
  members: Member[];
  emailAvailable: boolean;
}

const IMPORT_LIST_REFRESH_MS = 5000;

export function ImportPage(props: ImportPageProps) {
  const { api } = props;
  const jobs = useLoad(() => api.imports(), [api]);
  const [step, setStep] = useState<Step>({ at: "pick" });
  const running = jobs.data?.imports.some((job) => job.status === "running") ?? false;
  usePolling(jobs.reload, IMPORT_LIST_REFRESH_MS, step.at === "pick" && running);
  const toPick = () => setStep({ at: "pick" });

  if (step.at === "setup") {
    return (
      <Setup
        {...props}
        tool={step.tool}
        onHome={toPick}
        onStarted={(job) => {
          // A late response must not reopen an import after the operator has left it.
          setStep((current) => (current === step ? { at: "job", job } : current));
          jobs.reload();
        }}
      />
    );
  }
  if (step.at === "job") {
    return (
      <ImportDetail tool={importTool(step.job.source)} stage="import" onHome={toPick}>
        <div className="import-panel">
          <ImportJobView
            api={api}
            jobId={step.job.id}
            onAgain={(tool) => setStep({ at: "setup", tool })}
            onDone={toPick}
            onEnded={jobs.reload}
          />
        </div>
      </ImportDetail>
    );
  }

  const past = jobs.data !== null && (
    <PageRow title={t("importPast")}>
      <PastImports jobs={jobs.data.imports} onOpen={(job) => setStep({ at: "job", job })} />
    </PageRow>
  );
  return (
    <Page title={t("pageImport")} context={t("importContext")}>
      {jobs.data === null ? (
        <Loading failure={jobs.failure} />
      ) : (
        <>
          {running && past}
          <PageRow title={t("importSourceTitle")} help={t("importBringHelp")}>
            <ToolGrid onPick={(tool) => setStep({ at: "setup", tool })} />
          </PageRow>
          {!running && past}
        </>
      )}
    </Page>
  );
}
