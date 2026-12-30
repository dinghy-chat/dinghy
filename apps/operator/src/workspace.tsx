/** @jsxImportSource react */
import { useState } from "react";
import {
  getMeta,
  type UpdateCheck,
  type Usage,
  type WorkspaceApi,
  type WorkspaceSettings,
} from "./api.ts";
import { Icon } from "./icons.tsx";
import { CodeBlock } from "./install.tsx";
import { useAction, useLoad } from "./load.ts";
import { Confirm } from "./popup.tsx";
import { SenderAddressRow } from "./sender-row.tsx";
import { BlockedRow, type Team } from "./team.tsx";
import { plural, type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  AppLink,
  CopyField,
  ErrorNote,
  failureText,
  ImageUpload,
  NameField,
  Page,
  PageRow,
  StatusNote,
  TypeToConfirm,
  type UploadText,
} from "./ui.tsx";

const LOGO_TEXT: UploadText = {
  upload: "logoUpload",
  replace: "logoReplace",
  remove: "logoRemove",
  preview: "logoPreview",
  tooLarge: "logoTooLarge",
};

function TypingPreviewRow({ api }: { api: WorkspaceApi }) {
  const widget = useLoad(() => api.widget(), [api]);
  const [failure, setFailure] = useState<TextId | null>(null);
  const change = async (enabled: boolean) => {
    setFailure(null);
    try {
      widget.setData(await api.setTypingPreview(enabled));
      toast("saved");
    } catch (error) {
      setFailure(failureText(error, {}, "actionFailed"));
    }
  };
  return (
    <PageRow title={t("typingPreviewTitle")} help={t("typingPreviewHelp")}>
      {widget.data === null ? (
        <ErrorNote text={widget.failure} />
      ) : (
        <label className="check">
          {t("typingPreviewToggle")}
          <input
            type="checkbox"
            checked={widget.data.typingPreview}
            onChange={(event) => void change(event.target.checked)}
          />
        </label>
      )}
      <ErrorNote text={failure} />
    </PageRow>
  );
}

function EmailInboxRow({ api }: { api: WorkspaceApi }) {
  const inbox = useLoad(() => api.emailInbox(), [api]);
  const [turnsOff, setTurnsOff] = useState(false);
  const { busy, failure, run } = useAction();
  const address = inbox.data?.address ?? null;
  return (
    <PageRow
      title={t("emailInboxTitle")}
      help={t("emailInboxHelp")}
      docs={[{ path: "operator-guide#support-email", text: "emailInboxDocsLink" }]}
    >
      {inbox.data === null ? (
        <ErrorNote text={inbox.failure} />
      ) : address !== null ? (
        <>
          <CopyField hint={t("emailInboxHint")} label={t("emailInboxLabel")} value={address} />
          <button type="button" className="pill danger-soft" onClick={() => setTurnsOff(true)}>
            {t("emailInboxOff")}
          </button>
        </>
      ) : inbox.data.isAvailable ? (
        <button
          type="button"
          className="pill"
          disabled={busy}
          onClick={() => void run(async () => inbox.setData(await api.createEmailInbox()))}
        >
          {t("emailInboxOn")}
        </button>
      ) : (
        <p className="note">{t("emailInboxUnavailable")}</p>
      )}
      {turnsOff ? (
        <Confirm
          title={t("emailInboxOffTitle")}
          text={t("emailInboxOffText")}
          confirm={t("emailInboxOff")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              inbox.setData(await api.deleteEmailInbox());
              setTurnsOff(false);
            })
          }
          onCancel={() => setTurnsOff(false)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      ) : (
        <ErrorNote text={failure} />
      )}
    </PageRow>
  );
}

function TelemetryRow({ api }: { api: WorkspaceApi }) {
  const settings = useLoad(() => api.telemetry(), [api]);
  const { busy, failure, run } = useAction();
  const data = settings.data;
  if (!data && !settings.failure) return null;
  return (
    <PageRow
      title={t("telemetryTitle")}
      help={t("telemetryHelp")}
      docs={[{ path: "self-hosting#usage-reports", text: "telemetryDocs" }]}
    >
      {data && (
        <>
          <label className="check">
            {t("telemetryShare")}
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={busy || data.locked}
              onChange={(event) => {
                const enabled = event.target.checked;
                void run(async () => {
                  settings.setData(await api.setTelemetry(enabled));
                  toast("saved");
                });
              }}
            />
          </label>
          {data.locked && <p className="note">{t("telemetryLocked")}</p>}
          {data.preview === null ? (
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => void run(async () => settings.setData(await api.telemetry(true)))}
            >
              {t("telemetryPreview")}
            </button>
          ) : (
            <CodeBlock
              value={JSON.stringify(data.preview, null, 2)}
              language="json"
              title={t("telemetrySnapshot")}
            />
          )}
        </>
      )}
      <ErrorNote text={failure ?? settings.failure} />
    </PageRow>
  );
}

function VersionRow({ api }: { api: WorkspaceApi }) {
  const meta = useLoad(getMeta, []);
  const [found, setFound] = useState<UpdateCheck | null>(null);
  const { busy, failure, run } = useAction();
  // Dinghy Cloud updates itself.
  if (meta.data === null || meta.data.billing || meta.data.signup !== null) return null;
  return (
    <>
      <PageRow
        title={t("versionTitle")}
        help={t("versionHelp")}
        docs={[{ path: "self-hosting#upgrading", text: "versionDocsLink" }]}
      >
        <p>{t("versionNow", { version: meta.data.version })}</p>
        {found === null ? (
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={() => void run(async () => setFound(await api.checkUpdate()))}
          >
            {t("versionCheck")}
          </button>
        ) : found.isNewer ? (
          <p role="status">
            {t("versionNewer", { version: found.latest })}{" "}
            <a className="text-button" href={found.url} target="_blank" rel="noopener noreferrer">
              {t("versionNotes")}
            </a>
          </p>
        ) : (
          <StatusNote text="versionLatest" />
        )}
        <ErrorNote text={failure} />
      </PageRow>
      <TelemetryRow api={api} />
    </>
  );
}

/** Bytes in the decimal units the plan uses, such as 12.3 MB or 1 GB. */
function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${Number((bytes / 1e9).toFixed(2))} GB`;
  return `${Number((bytes / 1e6).toFixed(1))} MB`;
}

function Meter({
  label,
  used,
  limit,
  format = String,
  note,
  full,
}: {
  label: string;
  used: number;
  limit: number;
  format?(value: number): string;
  note: TextId;
  /** What to do once nothing is left, which differs for people and for uploads. */
  full: TextId;
}) {
  const share = limit > 0 ? Math.min(used / limit, 1) : 0;
  const level = share >= 1 ? "full" : share >= 0.8 ? "near" : "ok";
  return (
    <div className={`meter ${level}`}>
      <div className="meter-top">
        <span className="meter-label">{label}</span>
        <span className="meter-value">
          {t("usageOf", { used: format(used), limit: format(limit) })}
        </span>
      </div>
      {/* The words above say the same, for screen readers too. */}
      <div className="meter-bar" aria-hidden="true">
        <span
          className="meter-fill"
          style={{ width: `${Math.max(share * 100, used > 0 ? 1.5 : 0)}%` }}
        />
      </div>
      <p className="meter-note">
        {level === "near" ? `${t("usageNear")} ${t(note)}` : t(level === "ok" ? note : full)}
      </p>
    </div>
  );
}

export function PlanRow({ usage, workspaceId }: { usage: Usage; workspaceId: string }) {
  return (
    <PageRow
      title={t("usageTitle")}
      docs={[{ path: "operator-guide#plan-and-usage", text: "usageDocsLink" }]}
    >
      <div className="meters">
        <Meter
          label={t("usageOperators")}
          used={usage.operators.used}
          limit={usage.operators.limit}
          note="usageOperatorsNote"
          full="usageFullTeam"
        />
        <Meter
          label={t("usageFiles")}
          used={usage.uploadBytes.used}
          limit={usage.uploadBytes.limit}
          format={formatBytes}
          note="usageFilesNote"
          full="usageFullFiles"
        />
      </div>
      <AppLink className="doc-link" href={`/settings/team?workspace=${workspaceId}`}>
        {t("usageTeamLink")}
      </AppLink>
    </PageRow>
  );
}

type Deletion = WorkspaceSettings["deletion"];

function deletionText({ conversations, uploads, members }: Deletion): string {
  return t("deleteWorkspaceCounts", {
    conversations: plural(conversations, "deleteCountConversationsOne", "deleteCountConversations"),
    files: plural(uploads, "deleteCountFilesOne", "deleteCountFiles"),
    members: plural(members, "deleteCountMembersOne", "deleteCountMembers"),
  });
}

function DeleteRow({
  api,
  name,
  endsSubscription,
  deletion,
  onDeleted,
}: {
  api: WorkspaceApi;
  name: string;
  endsSubscription: boolean;
  deletion: Deletion | null;
  onDeleted(): void;
}) {
  const [open, setOpen] = useState(false);
  const help = endsSubscription
    ? `${t("deleteWorkspaceHelp")} ${t("deleteWorkspaceCloud")}`
    : t("deleteWorkspaceHelp");
  return (
    <PageRow
      title={t("deleteWorkspaceTitle")}
      help={help}
      docs={[{ path: "self-hosting#deleting-a-workspace", text: "deleteWorkspaceDocsLink" }]}
      danger
    >
      {/* An outline, as for replacing the secret. The filled red is for the confirm step. */}
      <button type="button" className="pill danger-soft" onClick={() => setOpen(true)}>
        <Icon name="trash" size={17} />
        {t("deleteWorkspaceOpen")}
      </button>
      {open && (
        <DeleteWorkspaceDialog
          api={api}
          name={name}
          endsSubscription={endsSubscription}
          deletion={deletion}
          exportUrl={api.exportUrl}
          onDeleted={onDeleted}
          onCancel={() => setOpen(false)}
        />
      )}
    </PageRow>
  );
}

/**
 * The dialog that deletes a workspace once its name is typed. The settings show it, and so does
 * the payment screen of a workspace that never paid, which has no counts and no export.
 */
export function DeleteWorkspaceDialog({
  api,
  name,
  endsSubscription,
  deletion,
  exportUrl,
  onDeleted,
  onCancel,
}: {
  api: Pick<WorkspaceApi, "deleteWorkspace">;
  name: string;
  endsSubscription: boolean;
  deletion: Deletion | null;
  /** Where to download an export first, when the workspace can export. */
  exportUrl: string | null;
  onDeleted(): void;
  onCancel(): void;
}) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.deleteWorkspace(typed.trim());
      onDeleted();
    } catch (failure) {
      setBusy(false);
      setError(failureText(failure, { 400: "deleteWorkspaceFailed" }, "deleteWorkspaceFailed"));
    }
  };
  const only = deletion?.onlyWorkspace ?? false;
  const goes = deletion === null ? t("deleteWorkspaceConfirm") : deletionText(deletion);
  return (
    <Confirm
      title={t("deleteWorkspaceConfirmTitle", { name })}
      text={
        <>
          <p>{endsSubscription ? `${goes} ${t("deleteWorkspaceCloud")}` : goes}</p>
          {exportUrl !== null && (
            <a className="pill small" href={exportUrl} download>
              {t("deleteWorkspaceExport")}
            </a>
          )}
        </>
      }
      confirm={t("deleteWorkspaceButton")}
      disabled={busy || only || typed.trim() !== name}
      onConfirm={() => void submit()}
      onCancel={onCancel}
    >
      {only ? (
        <p className="note">{t("deleteWorkspaceOnly")}</p>
      ) : (
        <TypeToConfirm text="deleteWorkspaceType" value={name} typed={typed} onChange={setTyped} />
      )}
      <ErrorNote text={error} />
    </Confirm>
  );
}

/**
 * The workspace: its name and logo, the plan's usage, blocked visitors, the export and the delete. Owners
 * and admins see it, and only an owner exports or deletes.
 */
export function WorkspacePage({
  api,
  isOwner,
  name,
  logoUrl,
  endsSubscription,
  deletion,
  usage,
  allowedOrigins,
  team,
  onDeleted,
}: {
  api: WorkspaceApi;
  isOwner: boolean;
  name: string;
  logoUrl: string | null;
  /** A cloud workspace with a subscription, which the delete ends. */
  endsSubscription: boolean;
  /** What the delete removes, once the settings have loaded. */
  deletion: Deletion | null;
  /** On Dinghy Cloud, with pending invites counted. Null with no limits, or on the Billing page. */
  usage: Usage | null;
  /** The team's sites, once the settings have loaded. */
  allowedOrigins: string[];
  team: Team;
  onDeleted(): void;
}) {
  return (
    <Page title={t("pageWorkspace")} context={t("workspaceContext")}>
      {/* The server's workspace.changed event loads the account again, here and in other apps. */}
      <PageRow title={t("workspaceNameLabel")}>
        <NameField
          label={t("workspaceNameLabel")}
          name={name}
          autoComplete="organization"
          onSave={api.rename}
        />
      </PageRow>
      <PageRow title={t("logoTitle")} help={t("logoHelp")}>
        <ImageUpload
          url={logoUrl}
          text={LOGO_TEXT}
          onUpload={api.setLogo}
          onRemove={api.removeLogo}
        />
      </PageRow>
      <TypingPreviewRow api={api} />
      <EmailInboxRow api={api} />
      <SenderAddressRow api={api} workspaceName={name} allowedOrigins={allowedOrigins} />
      {usage !== null && <PlanRow usage={usage} workspaceId={api.workspaceId} />}
      <BlockedRow api={api} team={team} />
      {isOwner && (
        <>
          <VersionRow api={api} />
          <PageRow
            title={t("exportTitle")}
            help={t("exportHelp")}
            docs={[{ path: "self-hosting#moving-a-workspace", text: "exportDocsLink" }]}
          >
            <a className="pill" href={api.exportUrl} download>
              {t("exportDownload")}
            </a>
          </PageRow>
          <h3 className="settings-group">{t("permanentActions")}</h3>
          <DeleteRow
            api={api}
            name={name}
            endsSubscription={endsSubscription}
            deletion={deletion}
            onDeleted={onDeleted}
          />
        </>
      )}
    </Page>
  );
}
