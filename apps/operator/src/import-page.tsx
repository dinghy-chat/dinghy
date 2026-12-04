/** @jsxImportSource react */
import { type FormEvent, useId, useState } from "react";
import type { ImportKind, ImportPreview, Member, Role, WorkspaceApi } from "./api.ts";
import { countText, ImportJobView, importFailure, KIND_TEXT, PastImports } from "./import-job.tsx";
import { IMPORT_TOOLS, type ImportTool, importTool, offeredKinds } from "./import-tools.ts";
import { useLoad } from "./load.ts";
import { InviteDialog } from "./team.tsx";
import { oneOrMany, t } from "./text.ts";
import { Choices, Field, Loading, Page, PageRow } from "./ui.tsx";

type Credential = Record<string, string>;

type Step =
  | { at: "pick" }
  | { at: "key"; tool: ImportTool }
  | { at: "options"; tool: ImportTool; credential: Credential; preview: ImportPreview }
  | { at: "job"; jobId: string };

function FailureNote({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="bad" role="alert">
      {text}
    </p>
  );
}

function ToolList({ onPick }: { onPick(tool: ImportTool): void }) {
  return (
    <ul className="items">
      {IMPORT_TOOLS.map((tool) => (
        <li key={tool.id} className="item-row tool-row">
          <div className="item-text">
            <span className="item-name">{t(tool.name)}</span>
            <span className="item-line">{t(tool.brings)}</span>
            <span className="item-line">{t(tool.cannot)}</span>
          </div>
          <div className="item-tools">
            <button
              type="button"
              className="pill small"
              aria-label={t("importChooseLabel", { tool: t(tool.name) })}
              onClick={() => onPick(tool)}
            >
              {t("importChoose")}
            </button>
          </div>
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

async function readFiles(files: File[], reads: "text" | "archives") {
  if (files.length === 0) return null;
  if (reads === "text") return (files[0] as File).text();
  return (await Promise.all(files.map(base64Of))).join("\n");
}

function FileField({
  label,
  hint,
  accept,
  reads,
  onRead,
}: {
  label: string;
  hint: string;
  accept: string;
  reads: "text" | "archives";
  onRead(text: string | null): void;
}) {
  const hintId = useId();
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="file"
        accept={accept}
        multiple={reads === "archives"}
        aria-describedby={hintId}
        onChange={(event) => void readFiles([...(event.target.files ?? [])], reads).then(onRead)}
      />
      <small className="hint" id={hintId}>
        {hint}
      </small>
    </label>
  );
}

const isFilled = (credential: Credential, key: string) => (credential[key] ?? "").trim() !== "";

function isComplete(tool: ImportTool, credential: Credential) {
  const files = tool.fields.filter((field) => field.kind === "file");
  return (
    tool.fields.every((field) => field.kind === "file" || isFilled(credential, field.key)) &&
    (files.length === 0 || files.some((field) => isFilled(credential, field.key)))
  );
}

function KeyForm({
  api,
  tool,
  onChecked,
  onBack,
}: {
  api: WorkspaceApi;
  tool: ImportTool;
  onChecked(credential: Credential, preview: ImportPreview): void;
  onBack(): void;
}) {
  const [credential, setCredential] = useState<Credential>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const set = (key: string, value: string | null) => {
    const { [key]: _old, ...rest } = credential;
    setCredential(value === null ? rest : { ...rest, [key]: value });
  };
  const check = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    setBusy(true);
    try {
      onChecked(credential, await api.checkImport(tool.id, credential));
    } catch (error) {
      setFailure(importFailure(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={(event) => void check(event)}>
      <h3>{t(tool.name)}</h3>
      <ol className="import-steps">
        {tool.steps.map((step) => (
          <li key={step}>{t(step)}</li>
        ))}
      </ol>
      {tool.fields.map((field) =>
        field.kind === "text" ? (
          <Field
            key={field.key}
            label={t(field.label)}
            type={field.isSecret ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            value={credential[field.key] ?? ""}
            onChange={(value) => set(field.key, value)}
          />
        ) : (
          <FileField
            key={field.key}
            label={t(field.label)}
            hint={t(field.hint)}
            accept={field.accept}
            reads={field.reads}
            onRead={(text) => set(field.key, text)}
          />
        ),
      )}
      <FailureNote text={failure} />
      <div className="actions">
        <button
          type="submit"
          className="pill dark"
          disabled={busy || !isComplete(tool, credential)}
        >
          {t(busy ? "importChecking" : "importCheck")}
        </button>
        <button type="button" className="pill" onClick={onBack}>
          {t("back")}
        </button>
      </div>
    </form>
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
  onStarted(jobId: string): void;
  onBack(): void;
}) {
  const offered = offeredKinds(tool, credential);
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
      onStarted(job.id);
    } catch (error) {
      setFailure(importFailure(error));
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <h3>{t(tool.name)}</h3>
      <p>{estimates(offered, preview)}</p>
      <KindPicker offered={offered} bring={bring} onChange={setBring} />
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
        <button type="button" className="pill" onClick={onBack}>
          {t("back")}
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

/**
 * Settings > Import, for owners and admins: pick a tool, give its key, check what it holds, choose
 * what to bring, and follow the import to its summary.
 */
export function ImportPage({
  api,
  role,
  members,
  emailAvailable,
}: {
  api: WorkspaceApi;
  role: Role;
  members: Member[];
  emailAvailable: boolean;
}) {
  const jobs = useLoad(() => api.imports(), [api]);
  const [step, setStep] = useState<Step | null>(null);
  const running = jobs.data?.imports.find((job) => job.status === "running");
  const shown: Step =
    step ?? (running === undefined ? { at: "pick" } : { at: "job", jobId: running.id });
  const toPick = () => setStep({ at: "pick" });

  const flow = () => {
    switch (shown.at) {
      case "pick":
        return <ToolList onPick={(tool) => setStep({ at: "key", tool })} />;
      case "key":
        return (
          <KeyForm
            api={api}
            tool={shown.tool}
            onChecked={(credential, preview) =>
              setStep({ at: "options", tool: shown.tool, credential, preview })
            }
            onBack={toPick}
          />
        );
      case "options":
        return (
          <ImportOptions
            api={api}
            role={role}
            members={members}
            emailAvailable={emailAvailable}
            tool={shown.tool}
            credential={shown.credential}
            preview={shown.preview}
            onStarted={(jobId) => {
              setStep({ at: "job", jobId });
              jobs.reload();
            }}
            onBack={() => setStep({ at: "key", tool: shown.tool })}
          />
        );
      case "job":
        return (
          <ImportJobView
            key={shown.jobId}
            api={api}
            jobId={shown.jobId}
            onAgain={(source) => {
              const tool = importTool(source);
              setStep(tool === undefined ? { at: "pick" } : { at: "key", tool });
            }}
            onDone={toPick}
            onEnded={() => {
              setStep(shown);
              jobs.reload();
            }}
          />
        );
    }
  };

  return (
    <Page title={t("pageImport")} context={t("importContext")}>
      {jobs.data === null ? (
        <Loading failure={jobs.failure} />
      ) : (
        <>
          <PageRow title={t("importBringTitle")} help={t("importBringHelp")}>
            {flow()}
          </PageRow>
          <PageRow title={t("importPast")}>
            <PastImports
              jobs={jobs.data.imports}
              onOpen={(jobId) => setStep({ at: "job", jobId })}
            />
          </PageRow>
        </>
      )}
    </Page>
  );
}
