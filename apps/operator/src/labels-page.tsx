/** @jsxImportSource react */
import { useState } from "react";
import { LABEL_NAME_MAX, LABELS_MAX } from "../../../packages/widget/src/shared.ts";
import type { Label, LabelColor, LabelUsage, WorkspaceApi } from "./api.ts";
import { Icon } from "./icons.tsx";
import { COLOR_TEXT, LabelDot } from "./labels.tsx";
import { useAction, useLoad } from "./load.ts";
import { MovingList } from "./moving-list.tsx";
import { Confirm } from "./popup.tsx";
import { plural, t } from "./text.ts";
import {
  AppLink,
  DeleteButton,
  ErrorNote,
  Field,
  FormDialog,
  Loading,
  Page,
  StatusNote,
} from "./ui.tsx";

const COLORS = Object.keys(COLOR_TEXT) as LabelColor[];

function LabelDialog({
  api,
  label,
  onSaved,
  onClose,
}: {
  api: WorkspaceApi;
  label: Label | null;
  onSaved(): void;
  onClose(): void;
}) {
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState<LabelColor>(label?.color ?? "gray");
  const { busy, failure, run } = useAction(onSaved);
  const trimmed = name.trim();
  const disabled = busy || !trimmed || (trimmed === label?.name && color === label.color);
  return (
    <FormDialog
      title={label ? t("labelEditLabel", { name: label.name }) : t("labelNew")}
      failure={failure}
      submitLabel={t(label ? "save" : "labelAdd")}
      submitDisabled={disabled}
      onSubmit={(close) => {
        if (disabled) return;
        void run(async () => {
          const input = { name: trimmed, color };
          if (label) await api.changeLabel(label.id, input);
          else await api.addLabel(input);
          close();
        });
      }}
      onClose={onClose}
    >
      <div className="dialog-fields">
        <Field
          data-autofocus
          label={t("labelName")}
          maxLength={LABEL_NAME_MAX}
          required
          autoComplete="off"
          value={name}
          onChange={setName}
        />
        <fieldset className="label-colors">
          <legend className="setting-label">{t("labelColor")}</legend>
          {COLORS.map((choice) => (
            <label className="label-swatch" key={choice} data-color={choice}>
              <input
                className="label-swatch-input"
                type="radio"
                name="label-color"
                value={choice}
                checked={choice === color}
                onChange={() => setColor(choice)}
              />
              {choice === color ? <Icon name="check" size={14} /> : <LabelDot color={choice} />}
              {t(COLOR_TEXT[choice])}
            </label>
          ))}
        </fieldset>
        <div className="label-preview">
          <span className="hint">{t("labelPreview")}</span>
          <span className="label-pill" data-color={color}>
            {trimmed || t("labelNew")}
          </span>
        </div>
      </div>
    </FormDialog>
  );
}

/** Settings > Labels: owners and admins add, rename, recolor and delete the team's labels. */
export function LabelsPage({ api }: { api: WorkspaceApi }) {
  const labels = useLoad(() => api.labelUsage(), [api]);
  const [editing, setEditing] = useState<Label | "new" | null>(null);
  const [deleting, setDeleting] = useState<LabelUsage | null>(null);
  const { busy, failure, setFailure, run } = useAction(labels.reload);
  const list = labels.data?.labels;
  const isFull = list !== undefined && list.length >= LABELS_MAX;
  return (
    <Page
      title={t("pageLabels")}
      context={t("labelsContext")}
      actions={
        list !== undefined && !isFull ? (
          <button
            type="button"
            className="pill dark"
            aria-haspopup="dialog"
            onClick={() => setEditing("new")}
          >
            <Icon name="plusBold" size={14} />
            {t("labelNew")}
          </button>
        ) : undefined
      }
    >
      {list !== undefined && <ErrorNote text={labels.failure} />}
      {list === undefined ? (
        <Loading failure={labels.failure} />
      ) : list.length === 0 ? (
        <p className="sec-empty">{t("labelsPageNone")}</p>
      ) : (
        <MovingList className="items" ids={list.map((label) => label.id)}>
          {list.map((label) => (
            <li key={label.id} className="item-row label-row">
              <span className="label-pill" data-color={label.color}>
                {label.name}
              </span>
              <div className="item-tools">
                <AppLink
                  className="pill small"
                  href={`/?workspace=${api.workspaceId}&label=${label.id}`}
                >
                  {t("labelOpenCount", { count: label.openCount })}
                </AppLink>
                <button
                  type="button"
                  className="pill small"
                  aria-haspopup="dialog"
                  aria-label={t("labelEditLabel", { name: label.name })}
                  onClick={() => setEditing(label)}
                >
                  {t("edit")}
                </button>
                <DeleteButton
                  label={t("labelDeleteLabel", { name: label.name })}
                  onClick={() => {
                    setFailure(null);
                    setDeleting(label);
                  }}
                />
              </div>
            </li>
          ))}
        </MovingList>
      )}
      {isFull && <StatusNote text="labelLimit" />}
      {editing !== null && (
        <LabelDialog
          api={api}
          label={editing === "new" ? null : editing}
          onSaved={labels.reload}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting !== null && (
        <Confirm
          title={t("labelDeleteTitle", { name: deleting.name })}
          text={plural(deleting.totalCount, "labelDeleteOne", "labelDeleteText")}
          confirm={t("delete")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              await api.deleteLabel(deleting.id);
              setDeleting(null);
            })
          }
          onCancel={() => setDeleting(null)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      )}
    </Page>
  );
}
