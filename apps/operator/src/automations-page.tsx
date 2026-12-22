/** @jsxImportSource react */
import { useState } from "react";
import {
  PAGE_LABELS_MAX,
  URL_PATTERN_MAX,
  WAIT_ALERT_MINUTES,
  type WaitAlertMinutes,
} from "../../../packages/widget/src/shared.ts";
import type { Automations, Label, WorkspaceApi } from "./api.ts";
import { LeaveGuard, SettingsSave } from "./appearance.tsx";
import { duration } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useAction, useLoad } from "./load.ts";
import { Select } from "./popup.tsx";
import { t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  AppLink,
  DeleteButton,
  DocLink,
  Loading,
  Page,
  SettingRow,
  StatusNote,
  Switch,
} from "./ui.tsx";

const NO_ALERT = "off";

/** The page labels: each names a page and the label its new chats get. */
function PageLabels({
  api,
  labels,
  value,
  onChange,
}: {
  api: WorkspaceApi;
  labels: Label[];
  value: Automations["pageLabels"];
  onChange(value: Automations["pageLabels"]): void;
}) {
  const [first] = labels;
  const set = (index: number, next: Partial<Automations["pageLabels"][number]>) =>
    onChange(value.map((one, at) => (at === index ? { ...one, ...next } : one)));
  return (
    <section className="widget-section page-labels">
      <div>
        <h3>{t("autoLabels")}</h3>
        <p className="hint">{t("autoLabelsHelp")}</p>
      </div>
      {value.map((one, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a row has no ID, and its place is its name.
        <div className="page-label" key={index}>
          <input
            aria-label={t("autoLabelPage")}
            placeholder={t("autoLabelPagePlaceholder")}
            // A page's path, or a full address with its site.
            pattern="(/|https?://).*"
            title={t("autoLabelPageInvalid")}
            maxLength={URL_PATTERN_MAX}
            required
            spellCheck={false}
            autoComplete="off"
            value={one.page}
            onChange={(event) => set(index, { page: event.target.value })}
          />
          <Select
            label={t("autoLabelLabel")}
            value={one.labelId}
            choices={labels.map((label) => ({ value: label.id, label: label.name }))}
            onChange={(labelId) => set(index, { labelId })}
          />
          <DeleteButton
            label={t("autoLabelRemove", { page: one.page })}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
          />
        </div>
      ))}
      {first === undefined ? (
        <p className="hint">
          {t("autoLabelsNone")}{" "}
          <AppLink className="text-button" href={`/settings/labels?workspace=${api.workspaceId}`}>
            {t("pageLabels")}
          </AppLink>
        </p>
      ) : value.length >= PAGE_LABELS_MAX ? (
        <StatusNote text="autoLabelsFull" />
      ) : (
        <button
          type="button"
          className="pill small"
          onClick={() => onChange([...value, { page: "", labelId: first.id }])}
        >
          <Icon name="plusBold" size={14} />
          {t("autoLabelAdd")}
        </button>
      )}
    </section>
  );
}

/** Settings > Automations: what the workspace does with a new chat by itself. All start off. */
export function AutomationsPage({ api }: { api: WorkspaceApi }) {
  const loaded = useLoad(async () => {
    const [saved, { labels }] = await Promise.all([api.automations(), api.labels()]);
    // A label that someone deleted since does nothing, and the next save drops its page.
    const pageLabels = saved.pageLabels.filter((one) =>
      labels.some((label) => label.id === one.labelId),
    );
    return { labels, saved: { ...saved, pageLabels } };
  }, [api]);
  // Null until the first change, so the page shows what is saved until then.
  const [edited, setEdited] = useState<Automations | null>(null);
  const { busy, failure, setFailure, run } = useAction(() => toast("saved"));
  if (loaded.data === null) {
    return (
      <Page title={t("pageAutomations")}>
        <Loading failure={loaded.failure} />
      </Page>
    );
  }
  const { labels, saved } = loaded.data;
  const draft = edited ?? saved;
  const unsaved = edited !== null && JSON.stringify(edited) !== JSON.stringify(saved);
  const change = (next: Partial<Automations>) => {
    setEdited({ ...draft, ...next });
    setFailure(null);
  };
  const save = () =>
    run(async () => {
      loaded.setData({ labels, saved: await api.setAutomations(draft) });
      setEdited(null);
    });
  return (
    <Page title={t("pageAutomations")} context={t("automationsContext")}>
      <LeaveGuard unsaved={unsaved} busy={busy} />
      <form
        className="widget-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="widget-sections" disabled={busy}>
          <div className="setting-rows">
            <div className="setting-row setting-switch">
              <Switch
                label={t("autoAssign")}
                hint={t("autoAssignHelp")}
                checked={draft.assignInTurn}
                onChange={(assignInTurn) => change({ assignInTurn })}
              />
            </div>
            <SettingRow label={t("autoWait")} hint={t("autoWaitHelp")}>
              {() => (
                <Select
                  label={t("autoWait")}
                  side="end"
                  value={draft.waitAlertMinutes === null ? NO_ALERT : `${draft.waitAlertMinutes}`}
                  choices={[
                    { value: NO_ALERT, label: t("autoWaitOff") },
                    ...WAIT_ALERT_MINUTES.map((minutes) => ({
                      value: `${minutes}`,
                      label: t("autoWaitAfter", { time: duration(minutes * 60) }),
                    })),
                  ]}
                  onChange={(value) =>
                    change({
                      waitAlertMinutes:
                        value === NO_ALERT ? null : (Number(value) as WaitAlertMinutes),
                    })
                  }
                />
              )}
            </SettingRow>
          </div>
          <PageLabels
            api={api}
            labels={labels}
            value={draft.pageLabels}
            onChange={(pageLabels) => change({ pageLabels })}
          />
          <DocLink path="operator-guide#automations" text="autoDocsLink" />
        </fieldset>
        <SettingsSave
          unsaved={unsaved}
          busy={busy}
          error={failure}
          discard={() => {
            setEdited(null);
            setFailure(null);
          }}
        />
      </form>
    </Page>
  );
}
