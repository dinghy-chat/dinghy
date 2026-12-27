/** @jsxImportSource react */
import { createElement, useState } from "react";
import { plainText, renderMarkdown } from "../../../packages/widget/src/markdown.ts";
import {
  SAVED_REPLIES_MAX,
  SAVED_REPLY_BODY_MAX,
  SAVED_REPLY_SHORTCUT,
  SAVED_REPLY_SHORTCUT_MAX,
} from "../../../packages/widget/src/shared.ts";
import { unfilledTags } from "../../../packages/widget/src/template.ts";
import type { SavedReply, WorkspaceApi } from "./api.ts";
import { useTextEditor } from "./composer.tsx";
import { Icon } from "./icons.tsx";
import { useAction, useLoad } from "./load.ts";
import { MovingList } from "./moving-list.tsx";
import { matchesReply } from "./picker.tsx";
import { Confirm } from "./popup.tsx";
import { t } from "./text.ts";
import { toast } from "./toast.tsx";
import { DeleteButton, ErrorNote, Field, FormDialog, Loading, Page, StatusNote } from "./ui.tsx";

type ReplySource =
  { kind: "new" } | { kind: "edit"; reply: SavedReply } | { kind: "message"; body: string };

/** A message from the Inbox needs a review before the team can use it. */
export function SaveReplyDialog({
  api,
  source,
  onSaved,
  onClose,
}: {
  api: WorkspaceApi;
  source: ReplySource;
  onSaved?(): void;
  onClose(): void;
}) {
  const reply = source.kind === "edit" ? source.reply : null;
  const [shortcut, setShortcut] = useState(reply?.shortcut ?? "");
  const [body, setBody] = useState(source.kind === "message" ? source.body : (reply?.body ?? ""));
  const { field, linking } = useTextEditor(
    body,
    setBody,
    t("savedReplyBody"),
    t("replyPlaceholder"),
  );
  const { busy, failure, run } = useAction(() => {
    toast("saved");
    onSaved?.();
  });
  const tooLong = body.length > SAVED_REPLY_BODY_MAX;
  const unfilled = unfilledTags(body);
  const disabled =
    busy || linking || tooLong || !SAVED_REPLY_SHORTCUT.test(shortcut) || !body.trim();
  return (
    <FormDialog
      title={reply ? t("savedReplyEditLabel", { shortcut: reply.shortcut }) : t("savedReplyNew")}
      {...(source.kind === "message" && { help: t("savedReplyReview") })}
      failure={failure}
      submitLabel={t(
        reply ? "save" : source.kind === "message" ? "savedReplyShare" : "savedReplyAdd",
      )}
      submitDisabled={disabled}
      onSubmit={(close) => {
        if (disabled) return;
        void run(async () => {
          if (reply) await api.changeSavedReply(reply.id, { shortcut, body });
          else await api.addSavedReply({ shortcut, body });
          close();
        });
      }}
      onClose={onClose}
    >
      <div className="dialog-fields">
        <Field
          data-autofocus
          label={t("savedReplyShortcut")}
          hint={t("savedReplyShortcutHint")}
          placeholder={t("savedReplyShortcutPlaceholder")}
          maxLength={SAVED_REPLY_SHORTCUT_MAX}
          required
          autoComplete="off"
          value={shortcut}
          onChange={(value) => setShortcut(value.toLowerCase())}
        />
        <div className="saved-reply-body">
          <span className="setting-label">{t("savedReplyBody")}</span>
          {field}
          <p className="hint">{t("savedReplyVariables")}</p>
        </div>
        {unfilled.length > 0 && (
          <p className="bad" role="status">
            {t("savedReplyUnfilled", { tags: unfilled.join(", ") })}
          </p>
        )}
        {tooLong && (
          <p className="bad" role="alert">
            {t("savedReplyTooLong", { limit: SAVED_REPLY_BODY_MAX })}
          </p>
        )}
        {body.trim() !== "" && (
          <details className="reply-preview">
            <summary>
              <Icon name="chevronRight" size={14} />
              {t("savedReplyPreview")}
            </summary>
            {createElement(
              "div",
              { className: "saved-reply-preview" },
              ...renderMarkdown(body.trim(), createElement),
            )}
          </details>
        )}
      </div>
    </FormDialog>
  );
}

/** Settings > Saved replies: every member adds, changes and deletes the team's replies. */
export function SavedRepliesPage({ api }: { api: WorkspaceApi }) {
  const [query, setQuery] = useState("");
  const replies = useLoad(() => api.savedReplies(), [api]);
  const [editing, setEditing] = useState<ReplySource | null>(null);
  const [deleting, setDeleting] = useState<SavedReply | null>(null);
  const { busy, failure, setFailure, run } = useAction(replies.reload);
  const list = replies.data?.savedReplies;
  const shown = list?.filter((reply) => matchesReply(reply, query));
  const isFull = list !== undefined && list.length >= SAVED_REPLIES_MAX;
  return (
    <Page title={t("pageSavedReplies")} context={t("savedRepliesContext")}>
      {list !== undefined && (
        <div className="saved-reply-tools">
          {list.length > 0 && (
            <div className="search">
              <Icon name="search" size={18} />
              <input
                type="search"
                aria-label={t("savedReplySearch")}
                placeholder={t("savedReplySearchPlaceholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setQuery("");
                }}
              />
            </div>
          )}
          {!isFull && (
            <button
              type="button"
              className="pill dark"
              aria-haspopup="dialog"
              onClick={() => setEditing({ kind: "new" })}
            >
              <Icon name="plusBold" size={14} />
              {t("savedReplyNew")}
            </button>
          )}
        </div>
      )}
      {list !== undefined && <ErrorNote text={replies.failure} />}
      {list === undefined || shown === undefined ? (
        <Loading failure={replies.failure} />
      ) : list.length === 0 ? (
        <p className="sec-empty">{t("savedRepliesNone")}</p>
      ) : shown.length === 0 ? (
        <p className="sec-empty">{t("savedReplyNoMatch")}</p>
      ) : (
        <MovingList className="items" ids={shown.map((reply) => reply.id)} view={query}>
          {shown.map((reply) => (
            <li key={reply.id} className="item-row saved-reply-row">
              <span className="item-ic">
                <Icon name="reply" size={20} />
              </span>
              <div className="item-text">
                <strong className="item-name">/{reply.shortcut}</strong>
                <span className="item-line saved-reply-line">{plainText(reply.body)}</span>
              </div>
              <div className="item-tools">
                <button
                  type="button"
                  className="pill small"
                  aria-haspopup="dialog"
                  aria-label={t("savedReplyEditLabel", { shortcut: reply.shortcut })}
                  onClick={() => setEditing({ kind: "edit", reply })}
                >
                  {t("edit")}
                </button>
                <DeleteButton
                  label={t("savedReplyDeleteLabel", { shortcut: reply.shortcut })}
                  onClick={() => {
                    setFailure(null);
                    setDeleting(reply);
                  }}
                />
              </div>
            </li>
          ))}
        </MovingList>
      )}
      {isFull && <StatusNote text="savedReplyLimit" />}
      {editing && (
        <SaveReplyDialog
          api={api}
          source={editing}
          onSaved={() => {
            if (editing.kind === "new") setQuery("");
            replies.reload();
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting !== null && (
        <Confirm
          title={t("savedReplyDeleteTitle", { shortcut: deleting.shortcut })}
          text={t("savedReplyDeleteText")}
          confirm={t("delete")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              await api.deleteSavedReply(deleting.id);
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
