/** @jsxImportSource react */
import { useState } from "react";
import type { AuditEntry, WorkspaceApi } from "./api.ts";
import { LEVEL_LABEL } from "./bots.tsx";
import { timeOrDate } from "./format.ts";
import { useAction, useLoad } from "./load.ts";
import { type TextId, t } from "./text.ts";
import { ErrorNote, Loading, Page, ROLE_TEXT } from "./ui.tsx";

const EVENT_TEXT: Record<AuditEntry["event"], TextId> = {
  "member.joined": "historyJoined",
  "member.role_changed": "historyRole",
  "member.removed": "historyRemoved",
  "two_factor.reset_by_member": "historyTwoFactor",
  "invite.created": "historyInvited",
  "invite.revoked": "historyInviteRevoked",
  "workspace.renamed": "historyRenamed",
  "workspace.exported": "historyExported",
  "origins.changed": "historySites",
  "signing_secret.rotated": "historySecret",
  "email_inbox.created": "historyEmailOn",
  "email_inbox.deleted": "historyEmailOff",
  "api_key.created": "historyKeyCreated",
  "api_key.updated": "historyKeyChanged",
  "api_key.revoked": "historyKeyRevoked",
  "webhook.created": "historyHookCreated",
  "webhook.changed": "historyHookChanged",
  "webhook.secret_rotated": "historyHookSecret",
  "webhook.deleted": "historyHookDeleted",
};

/** The words of a role or a key's level. The allowed sites are their own words. */
const DETAIL_TEXT: Record<string, TextId | undefined> = { ...ROLE_TEXT, ...LEVEL_LABEL };

function detailText(detail: string): string {
  const text = DETAIL_TEXT[detail];
  return text === undefined ? detail : t(text);
}

const actorName = ({ actor }: AuditEntry) =>
  actor === null
    ? t("historyFormer")
    : actor.kind === "key"
      ? t("historyKey", { name: actor.name })
      : actor.name;

/** Settings > History: who changed the team, the keys, the webhooks and the sites. Owners only. */
export function HistoryPage({ api }: { api: WorkspaceApi }) {
  const first = useLoad(() => api.audit(null), [api]);
  // The pages after the first.
  const [older, setOlder] = useState<{ entries: AuditEntry[]; next: string | null } | null>(null);
  const { busy, failure, run } = useAction(() => {});
  if (first.data === null) {
    return (
      <Page title={t("pageHistory")}>
        <Loading failure={first.failure} />
      </Page>
    );
  }
  const entries = [...first.data.entries, ...(older?.entries ?? [])];
  const { next } = older ?? first.data;
  return (
    <Page title={t("pageHistory")} context={t("historyContext")}>
      {entries.length === 0 ? (
        <p className="sec-empty">{t("historyNone")}</p>
      ) : (
        <ul className="items">
          {entries.map((entry) => (
            <li key={entry.id} className="item-row history-row">
              <div className="item-text">
                <strong>
                  {t(EVENT_TEXT[entry.event], { target: entry.target ?? t("historyGone") })}
                </strong>
                <span className="item-line">
                  <span>{t("historyBy", { name: actorName(entry) })}</span>
                  {entry.detail !== null && (
                    <span>{detailText(entry.detail)}</span>
                  )}
                </span>
              </div>
              <time dateTime={entry.createdAt}>{timeOrDate(entry.createdAt)}</time>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote text={failure} />
      {next !== null && (
        <button
          type="button"
          className="pill"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const page = await api.audit(next);
              setOlder({ ...page, entries: [...(older?.entries ?? []), ...page.entries] });
            })
          }
        >
          {t("historyOlder")}
        </button>
      )}
    </Page>
  );
}
