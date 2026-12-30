/** @jsxImportSource react */
import {
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  CAMPAIGN_KEY_PATTERN,
  CAMPAIGN_NAME_MAX,
  type TeamFace,
} from "../../../packages/widget/src/shared.ts";
import type {
  Campaign,
  CampaignDefinition,
  Me,
  Member,
  OutboundStatusReason,
  WorkspaceApi,
} from "./api.ts";
import { LeaveGuard } from "./appearance.tsx";
import {
  campaignFailure,
  type Ending,
  EndingConfirm,
  endedText,
  endingItem,
  stopCampaign,
} from "./campaign-actions.tsx";
import { CodeDialog, GoLiveDialog, TestDialog } from "./campaign-dialogs.tsx";
import { copyOf, keyFromName, newDefinition } from "./campaign-draft.ts";
import { CampaignSteps } from "./campaign-form.tsx";
import type { Language } from "./campaign-message.tsx";
import { CampaignOverview } from "./campaign-overview.tsx";
import { CampaignPreview } from "./campaign-preview.tsx";
import { CampaignResultsView } from "./campaign-results.tsx";
import { freeKey } from "./campaign-templates.ts";
import { StatusChip } from "./campaign-tile.tsx";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { leave } from "./nav.ts";
import { Menu, type MenuItem } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { Choices, ErrorNote, Loading, type Option } from "./ui.tsx";
import { ago } from "./visitor.ts";

type Action = "save" | "live" | "pause" | "resume" | "duplicate" | Ending;

function EditorActions({
  campaign,
  canEdit,
  unsaved,
  busy,
  onAction,
  onGoLive,
  onTest,
  onCode,
}: {
  campaign: Campaign | null;
  canEdit: boolean;
  unsaved: boolean;
  busy: boolean;
  onAction(action: Action): void;
  onGoLive(): void;
  onTest(): void;
  onCode(): void;
}) {
  const status = campaign?.status ?? "draft";
  // Save is the form's first submit button, so Enter in a field saves. With nothing to save it is
  // disabled, which stops Enter there, so Enter never reaches Resume. A saved draft saves itself,
  // so it has no Save, and Go live is no submit.
  const submit = (
    action: Action,
    label: TextId,
    { isDark = false, isIdle = false }: { isDark?: boolean; isIdle?: boolean } = {},
  ): ReactNode => (
    <button
      type="submit"
      value={action}
      className={isDark ? "pill dark" : "pill"}
      disabled={busy || isIdle}
    >
      {t(label)}
    </button>
  );
  const editable = canEdit && status !== "ended";
  const canDuplicate = canEdit && campaign !== null;
  const items: MenuItem[] = [];
  if (campaign !== null && status !== "ended" && !(editable && status === "draft")) {
    items.push({
      label: t("campaignTest"),
      lead: <Icon name="flask" size={18} />,
      ...(unsaved && { unavailable: t("campaignTestSaveFirst") }),
      onSelect: onTest,
    });
  }
  if (canDuplicate && status !== "ended") {
    items.push({
      label: t("campaignDuplicate"),
      lead: <Icon name="copy" size={18} />,
      ...(unsaved && { unavailable: t("campaignDuplicateSaveFirst") }),
      onSelect: () => onAction("duplicate"),
    });
  }
  items.push({ label: t("campaignCode"), lead: <Icon name="code" size={18} />, onSelect: onCode });
  const ending = canEdit && campaign !== null ? endingItem(campaign, onAction) : null;
  if (ending !== null)
    items.push({
      ...ending,
      divider: true,
      ...(unsaved && campaign?.totals.sent !== 0 && { unavailable: t("campaignEndSaveFirst") }),
    });
  return (
    <>
      {editable &&
        (campaign === null || status !== "draft") &&
        submit(
          "save",
          campaign === null ? "campaignSaveDraft" : status === "live" ? "campaignApply" : "save",
          { isIdle: !unsaved },
        )}
      {editable && status === "draft" && (
        <>
          <button
            type="button"
            className="pill"
            disabled={busy || (campaign !== null && unsaved)}
            title={campaign !== null && unsaved ? t("campaignTestSaveFirst") : undefined}
            onClick={onTest}
          >
            <Icon name="flask" size={18} />
            {t("campaignTest")}
          </button>
          <button type="button" className="pill dark" disabled={busy} onClick={onGoLive}>
            {t("campaignGoLive")}
          </button>
        </>
      )}
      {editable && status === "paused" && submit("resume", "campaignResume", { isDark: true })}
      {editable && status === "live" && (
        <button
          type="button"
          className="pill dark"
          disabled={busy}
          onClick={() => onAction("pause")}
        >
          <Icon name="pause" size={18} />
          {t("campaignPause")}
        </button>
      )}
      {canDuplicate && status === "ended" && (
        <button
          type="button"
          className="pill dark"
          disabled={busy}
          onClick={() => onAction("duplicate")}
        >
          {t("campaignDuplicate")}
        </button>
      )}
      <Menu label={t("moreActions")} buttonClass="round" items={items}>
        <Icon name="dots" />
      </Menu>
    </>
  );
}

export function CampaignEditor({
  api,
  me,
  members,
  workspace,
  campaignId,
  canEdit,
  onBack,
  version,
  onOpen,
  onOpenConversation,
}: {
  api: WorkspaceApi;
  me: Me;
  members: Member[];
  workspace: TeamFace;
  /** Null for a new campaign. */
  campaignId: string | null;
  canEdit: boolean;
  onBack(): void;
  version: number;
  onOpen(id: string): void;
  onOpenConversation(id: string): void;
}) {
  const loaded = useLoad(
    () => (campaignId === null ? null : api.campaign(campaignId)),
    [api, campaignId],
  );
  const appearance = useLoad(() => api.widget(), [api]);
  // A campaign saved here for the first time stays on screen while the address takes its ID.
  const [createdId, setCreatedId] = useState<string | null>(null);
  // The load keeps the last campaign while the next one loads, as after a duplicate opens.
  const current = loaded.data?.campaign.id === campaignId ? loaded.data.campaign : null;
  if (campaignId !== null && campaignId !== createdId && current === null) {
    return (
      <section className="page">
        <div className="page-body">
          <Loading failure={loaded.failure} />
        </div>
      </section>
    );
  }
  return (
    <CampaignPage
      // A new page for each campaign, but not for a new one as it takes its ID.
      key={campaignId === createdId ? "new" : (campaignId ?? "new")}
      api={api}
      me={me}
      members={members}
      workspace={workspace}
      initial={current}
      version={version}
      appearance={appearance.data}
      canEdit={canEdit}
      onBack={onBack}
      onSaved={(id) => {
        setCreatedId(id);
        onOpen(id);
      }}
      onOpen={onOpen}
      onOpenConversation={onOpenConversation}
    />
  );
}

type Dialog =
  | { kind: "code" | "live" | Ending }
  | { kind: "test"; blockedBy: OutboundStatusReason | null; conversationId: string | null };

/** An explicit action waits for the current draft write, then uses its returned version. */
function useCampaignActions({
  api,
  campaign,
  definition,
  members,
  unsaved,
  form,
  canWrite,
  setCampaign,
  setEdited,
  setDialog,
  onSaved,
  onOpen,
  onDeleted,
}: {
  api: WorkspaceApi;
  campaign: Campaign | null;
  definition: CampaignDefinition;
  members: Member[];
  unsaved: boolean;
  form: RefObject<HTMLFormElement | null>;
  canWrite: boolean;
  setCampaign(campaign: Campaign): void;
  setEdited: Dispatch<SetStateAction<CampaignDefinition | null>>;
  setDialog(dialog: Dialog | null): void;
  onSaved(id: string): void;
  onOpen(id: string): void;
  onDeleted(): void;
}) {
  const [operation, setOperation] = useState<"write" | "close" | null>(null);
  const busy = operation !== null;
  const [pending, setPending] = useState<{
    draft: CampaignDefinition;
    write: Promise<Campaign>;
  } | null>(null);
  const [failure, setFailure] = useState<TextId | null>(null);
  const [failedDraft, setFailedDraft] = useState<{
    draft: CampaignDefinition;
    error: TextId;
  } | null>(null);
  const autosaveFailure =
    campaign?.status === "draft" && unsaved && failedDraft?.draft === definition
      ? failedDraft.error
      : null;

  // After a write finishes the effect schedules only the latest edit, if one is still waiting.
  useEffect(() => {
    if (!canWrite || busy || pending || autosaveFailure || campaign?.status !== "draft" || !unsaved)
      return;
    const timer = setTimeout(() => {
      if (!form.current?.checkValidity()) return;
      const write = api.saveCampaign(campaign, definition).then(({ campaign }) => campaign);
      setPending({ draft: definition, write });
      void write
        .then(
          (saved) => {
            setCampaign(saved);
            setEdited((current) => (current === definition ? null : current));
            setFailedDraft(null);
          },
          (error: unknown) => setFailedDraft({ draft: definition, error: campaignFailure(error) }),
        )
        .finally(() => setPending(null));
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    api,
    campaign,
    definition,
    unsaved,
    canWrite,
    busy,
    pending,
    autosaveFailure,
    form,
    setCampaign,
    setEdited,
  ]);

  const busyWhile = async (
    work: (saved: Campaign | null) => Promise<void>,
    operation: "write" | "close" = "write",
  ) => {
    if (busy) return;
    setOperation(operation);
    setFailure(null);
    try {
      await work(pending === null ? campaign : await pending.write);
    } catch (error) {
      setFailure(campaignFailure(error));
    } finally {
      setOperation(null);
    }
  };
  const save = async (current: Campaign | null) => {
    if (current && (pending ? pending.draft === definition : !unsaved)) return current;
    const { campaign: saved } =
      current === null
        ? await api.createCampaign(definition)
        : await api.saveCampaign(current, definition);
    // Keep the new ID even when a subsequent launch or test fails.
    setCampaign(saved);
    setEdited((latest) => (latest === definition ? null : latest));
    if (current === null) onSaved(saved.id);
    return saved;
  };
  /** Saves a copy of the saved campaign as a new draft with a free key, and opens it. */
  const duplicate = () =>
    void busyWhile(async () => {
      if (campaign === null) return;
      const saved = campaign.definition;
      const { campaigns } = await api.campaigns();
      const copy = copyOf(saved, {
        name: t("campaignCopyName", { name: saved.name }).slice(0, CAMPAIGN_NAME_MAX),
        key: freeKey(saved.key, new Set(campaigns.map((one) => one.definition.key))),
        members,
        now: new Date(),
      });
      onOpen((await api.createCampaign(copy)).campaign.id);
    }, "close");
  const act = (action: Action) => {
    if (!canWrite || busy || (action === "end" && unsaved)) return;
    if (action === "end" || action === "delete") return setDialog({ kind: action });
    if (action === "duplicate") return duplicate();
    void busyWhile(async (current) => {
      if (action === "pause") {
        if (!current) return;
        setCampaign((await api.setCampaignStatus(current.id, "pause")).campaign);
        toast("campaignPausedToast");
        return;
      }
      const saved = await save(current);
      if (action === "save") return toast("campaignSaved");
      setCampaign((await api.setCampaignStatus(saved.id, "resume")).campaign);
      toast("campaignLiveToast");
    });
  };
  /** Ends or deletes it, once the operator confirmed. A delete leaves the page. */
  const finish = (kind: Ending) => {
    setDialog(null);
    if (!canWrite || (kind === "end" && unsaved)) return;
    void busyWhile(async (current) => {
      if (current === null) return;
      const after = await stopCampaign(api, current, kind, setCampaign);
      toast(endedText(kind));
      if (after !== null) {
        setEdited(null);
        return setCampaign(after);
      }
      // Its changes not saved go with it, so leaving the page asks nothing.
      flushSync(() => setEdited(null));
      onDeleted();
    }, "close");
  };
  const test = () =>
    void busyWhile(async (saved) => {
      const current = saved ?? (await save(null));
      const sent = await api.testCampaign(current.id);
      setDialog({
        kind: "test",
        blockedBy: sent.blockedBy,
        conversationId: sent.outboundMessage.conversationId,
      });
    });
  return {
    busy,
    closing: operation === "close",
    saving: pending !== null,
    failure: failure ?? autosaveFailure,
    act,
    finish,
    test,
  };
}

/** The page's tabs. An ended campaign changes no more, so its results come first. */
const TABS: Option<"edit" | "results">[] = [
  { value: "edit", label: "campaignTabEdit" },
  { value: "results", label: "campaignTabResults" },
];

/** How long a draft waits after the last change before it saves itself. */
const AUTOSAVE_DELAY_MS = 800;

/** "Saved 2 minutes ago", "Ended 3 days ago", or that the changes wait for a save. */
function savedText(campaign: Campaign | null, unsaved: boolean): string {
  if (campaign === null) return t("campaignNotSaved");
  if (campaign.endedAt !== null) return t("campaignEndedAgo", { ago: ago(campaign.endedAt) });
  if (unsaved) return t("campaignUnsaved");
  return t("campaignSavedAgo", { ago: ago(campaign.updatedAt) });
}

/**
 * The campaign's name as the page's title, its status, when it was saved and its key. The name
 * changes in place while the campaign can change. A new campaign's key follows its name until
 * someone types one, and a saved one's never changes.
 */
function CampaignHead({
  definition,
  campaign,
  editable,
  creating,
  unsaved,
  actions,
  onChange,
}: {
  definition: CampaignDefinition;
  campaign: Campaign | null;
  editable: boolean;
  creating: boolean;
  unsaved: boolean;
  actions: ReactNode;
  onChange(definition: CampaignDefinition): void;
}) {
  const [isKeyTyped, setKeyTyped] = useState(false);
  return (
    <header className="page-head campaign-head">
      <div className="page-title">
        <div className="campaign-title">
          {editable ? (
            <label className="title-edit">
              <input
                className="title-input"
                aria-label={t("campaignName")}
                title={t("campaignRenameHint")}
                placeholder={t("campaignNew")}
                required
                maxLength={CAMPAIGN_NAME_MAX}
                value={definition.name}
                onChange={(event) => {
                  const name = event.target.value;
                  const followsName = campaign === null && !creating && !isKeyTyped;
                  onChange({ ...definition, name, ...(followsName && { key: keyFromName(name) }) });
                }}
              />
              <Icon name="pencil" size={18} />
            </label>
          ) : (
            <h2>{definition.name}</h2>
          )}
          <StatusChip status={campaign?.status ?? "draft"} />
        </div>
        <p>
          {savedText(campaign, unsaved)} · {t("campaignKeyWord")}{" "}
          {campaign === null ? (
            <input
              className="key-input mono"
              aria-label={t("campaignKey")}
              title={t("campaignKeyHelp")}
              required
              disabled={!editable || creating}
              pattern={CAMPAIGN_KEY_PATTERN}
              spellCheck={false}
              autoCapitalize="none"
              value={definition.key}
              onChange={(event) => {
                setKeyTyped(true);
                onChange({ ...definition, key: event.target.value });
              }}
            />
          ) : (
            <code title={t("campaignKeyFixed")}>{definition.key}</code>
          )}
        </p>
      </div>
      <div className="page-actions">{actions}</div>
    </header>
  );
}

function CampaignPage({
  api,
  me,
  members,
  workspace,
  initial,
  version,
  appearance,
  canEdit,
  onBack,
  onSaved,
  onOpen,
  onOpenConversation,
}: Omit<Parameters<typeof CampaignEditor>[0], "campaignId"> & {
  initial: Campaign | null;
  onSaved(id: string): void;
  appearance: Awaited<ReturnType<WorkspaceApi["widget"]>> | null;
}) {
  const [campaign, setCampaign] = useState(initial);
  const [edited, setEdited] = useState<CampaignDefinition | null>(null);
  const [language, setLanguage] = useState<Language>("default");
  const [tab, setTab] = useState<"edit" | "results">(
    initial?.status === "ended" ? "results" : "edit",
  );
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // One object for a new campaign, so the preview's memo holds until the first change.
  const [blank] = useState(newDefinition);
  const form = useRef<HTMLFormElement>(null);
  const saved = campaign?.definition ?? null;
  const definition = edited ?? saved ?? blank;
  const unsaved = edited !== null && JSON.stringify(edited) !== JSON.stringify(saved);
  const editable = canEdit && campaign?.status !== "ended";
  const [refreshFailure, setRefreshFailure] = useState<TextId | null>(null);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const canWrite = canEdit && refreshFailure === null;
  const { busy, closing, saving, failure, act, finish, test } = useCampaignActions({
    form,
    canWrite,
    api,
    campaign,
    definition,
    members,
    unsaved,
    setCampaign,
    setEdited,
    setDialog,
    onSaved,
    onOpen,
    onDeleted: onBack,
  });
  // A workspace change can be our own save. Check only after its response has arrived.
  const checked = useRef(version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry repeats a failed refresh.
  useEffect(() => {
    if (!campaign || checked.current === version || busy || saving) return;
    let active = true;
    void api.campaign(campaign.id).then(
      ({ campaign: latest }) => {
        if (!active) return;
        const changed = latest.version !== campaign.version || latest.status !== campaign.status;
        if (changed && unsaved) {
          setRefreshFailure("campaignConflict");
          return;
        }
        checked.current = version;
        setRefreshFailure(null);
        if (changed) {
          setCampaign(latest);
          setEdited(null);
          setDialog(null);
          // The condition builders take their initial values only once.
          setRevision((value) => value + 1);
        }
      },
      (error: unknown) => {
        if (active) setRefreshFailure(campaignFailure(error));
      },
    );
    return () => {
      active = false;
    };
  }, [api, version, busy, saving, campaign, unsaved, retry]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canWrite || busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const action = submitter instanceof HTMLButtonElement ? (submitter.value as Action) : "save";
    if (action === "save" && campaign?.status === "live") {
      if (unsaved) setDialog({ kind: "live" });
      return;
    }
    act(action);
  };
  const title = definition.name.trim() === "" ? t("campaignNew") : definition.name;
  const ending = dialog?.kind === "end" || dialog?.kind === "delete" ? dialog.kind : null;
  return (
    <section className="page campaign-page" aria-label={title}>
      <LeaveGuard unsaved={unsaved || saving} busy={busy} />
      <form ref={form} inert={closing} className="campaign-form" onSubmit={submit}>
        <button
          type="button"
          className="text-button back-link"
          disabled={busy}
          onClick={() => leave(onBack)}
        >
          <Icon name="back" size={14} />
          {t("campaigns")}
        </button>
        <CampaignHead
          definition={definition}
          campaign={campaign}
          editable={editable}
          creating={campaign === null && busy}
          unsaved={unsaved}
          onChange={setEdited}
          actions={
            <EditorActions
              campaign={campaign}
              canEdit={canWrite}
              unsaved={unsaved || saving}
              busy={busy || refreshFailure !== null}
              onAction={act}
              onGoLive={() => {
                if (form.current?.reportValidity()) setDialog({ kind: "live" });
              }}
              onTest={() => {
                if (campaign !== null || form.current?.reportValidity()) test();
              }}
              onCode={() => setDialog({ kind: "code" })}
            />
          }
        />
        <div className="page-body">
          <ErrorNote text={refreshFailure ?? failure} />
          {refreshFailure !== null && refreshFailure !== "campaignConflict" && (
            <button type="button" className="pill" onClick={() => setRetry((count) => count + 1)}>
              {t("reload")}
            </button>
          )}
          {campaign !== null && (
            <Choices<"edit" | "results">
              label={t("campaignTabs")}
              variant="pills"
              value={tab}
              options={campaign.status === "ended" ? [...TABS].reverse() : TABS}
              onChange={setTab}
            />
          )}
          {tab === "results" && campaign !== null ? (
            <CampaignResultsView api={api} campaign={campaign} />
          ) : (
            <div className="appearance campaign-editor">
              {appearance !== null && (
                <CampaignPreview
                  definition={definition}
                  appearance={appearance}
                  me={me}
                  savedByName={unsaved ? null : (campaign?.savedByName ?? null)}
                  members={members}
                  workspace={workspace}
                  language={language}
                  onLanguage={setLanguage}
                />
              )}
              <div className="widget-form">
                {campaign?.status === "ended" ? (
                  <p className="note">
                    {t(canEdit ? "campaignEndedNoteCopy" : "campaignEndedNote")}
                  </p>
                ) : (
                  !canEdit && <p className="note">{t("campaignMemberNote")}</p>
                )}
                {campaign?.status === "live" && canEdit && (
                  <p className="note">{t("campaignLiveNote")}</p>
                )}
                {editable ? (
                  <CampaignSteps
                    key={revision}
                    api={api}
                    definition={definition}
                    members={members}
                    isTrial={me.workspaces.some(
                      (one) => one.workspaceId === workspace.id && one.trial,
                    )}
                    language={language}
                    onLanguage={setLanguage}
                    onChange={setEdited}
                  />
                ) : (
                  <CampaignOverview definition={definition} members={members} language={language} />
                )}
              </div>
            </div>
          )}
        </div>
      </form>
      {dialog?.kind === "code" && (
        <CodeDialog definition={definition} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "test" && (
        <TestDialog
          blockedBy={dialog.blockedBy}
          conversationId={dialog.conversationId}
          onOpenConversation={(id) => leave(() => onOpenConversation(id))}
          onClose={() => setDialog(null)}
        />
      )}
      {ending !== null && (
        <EndingConfirm
          kind={ending}
          name={title}
          onConfirm={() => finish(ending)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "live" && (
        <GoLiveDialog
          definition={definition}
          before={campaign?.status === "live" ? campaign.definition : null}
          saver={
            unsaved || campaign === null
              ? me.name
              : (campaign.savedByName ?? t("overviewSenderGone"))
          }
          members={members}
          onConfirm={() => {
            setDialog(null);
            act(campaign?.status === "live" ? "save" : "live");
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
