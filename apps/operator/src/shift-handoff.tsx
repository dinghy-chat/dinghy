/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { BULK_MAX, MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import { type Member, setAway, type WorkspaceApi } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, Modal, reasonText } from "./ui.tsx";
import { messagePreview, visitorName } from "./visitor.ts";

export function ShiftHandoff({
  api,
  workspace,
  members,
  onChanged,
  onClose,
}: {
  api: WorkspaceApi;
  workspace: string;
  members: Member[];
  onChanged(): void;
  onClose(): void;
}) {
  const { data, failure } = useLoad(
    () => api.list("open", "me", null, false, { changesAfter: "0" }, "waiting", BULK_MAX),
    [api],
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [clientId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TextId | null>(null);
  const [sent, setSent] = useState(false);
  const started = useRef(false);
  async function finish(transfer: boolean) {
    if (started.current) return;
    started.current = true;
    setBusy(true);
    setError(null);
    let statusOnly = !transfer;
    try {
      if (transfer) {
        const { results } = await api.bulk(selected, {
          action: "handoff",
          operatorId: target || null,
          note,
          clientId,
        });
        const skipped = results.filter((item) => item.result !== "ok").length;
        if (skipped) toast("shiftSkipped", false, { count: skipped });
        setSent(true);
        statusOnly = true;
      }
      await setAway(true);
      onChanged();
    } catch (caught) {
      setError(reasonText(caught, statusOnly ? "statusFailed" : "shiftFailed"));
      started.current = false;
      setBusy(false);
    }
  }
  // With no work to transfer, keep the single-click status change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the initial load triggers this change.
  useEffect(() => {
    if (data?.conversations.length === 0) void finish(false);
  }, [data]);
  if (!failure && !error && (!data || data.conversations.length === 0)) return null;
  return (
    <Modal className="dialog shift-dialog" labelledBy="shift-title" onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <h2 id="shift-title">{t("shiftTitle")}</h2>
          <p className="dialog-text">{t("shiftHelp", { workspace })}</p>

          {data && data.conversations.length > 0 && !sent && (
            <>
              {data.hasMore && <p className="hint">{t("shiftMore", { count: BULK_MAX })}</p>}
              {data.conversations.length > 1 && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    setSelected(
                      selected.length === data.conversations.length
                        ? []
                        : data.conversations.map((row) => row.id),
                    )
                  }
                >
                  {t(selected.length === data.conversations.length ? "bulkClear" : "selectAll")}
                </button>
              )}
              <div className="shift-list">
                {data.conversations.map((row) => (
                  <label key={row.id}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={selected.includes(row.id)}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selected, row.id]
                            : selected.filter((id) => id !== row.id),
                        )
                      }
                    />
                    <span>
                      <b>{visitorName(row.visitor)}</b>
                      {row.lastMessage && (
                        <span>{messagePreview(row.lastMessage.body, row.lastMessage.kind)}</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
              <label className="identity-field">
                {t("shiftAssign")}
                <span className="shift-assignee">
                  <select
                    disabled={busy}
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                  >
                    <option value="">{t("unassigned")}</option>
                    {members.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                        {member.away ? ` · ${t("statusAway")}` : ""}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron" size={16} />
                </span>
              </label>
              <label className="identity-field">
                {t("shiftNote")}
                <textarea
                  disabled={busy}
                  rows={2}
                  maxLength={MESSAGE_MAX}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            </>
          )}
          {sent && <p>{t("shiftDone")}</p>}
          <ErrorNote text={error ?? failure} />
          <div className="dialog-actions">
            <button className="pill" type="button" disabled={busy} onClick={close}>
              {t("cancel")}
            </button>
            <button
              className="pill"
              type="button"
              disabled={busy}
              onClick={() => void finish(false)}
            >
              {t("shiftOnly")}
            </button>
            {!sent && !!data?.conversations.length && (
              <button
                className="pill dark"
                type="button"
                disabled={busy || !selected.length}
                onClick={() => void finish(true)}
              >
                {selected.length
                  ? t("shiftTransfer", { count: selected.length })
                  : t("shiftChoose")}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
