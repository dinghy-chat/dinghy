/** @jsxImportSource react */
import { createElement, Fragment, useId } from "react";
import { fileSize } from "../../../packages/widget/src/compose.ts";
import { renderMarkdown } from "../../../packages/widget/src/markdown.ts";
import type { ImportedConversation, ImportedMessage, WorkspaceApi } from "./api.ts";
import { clockTime, shortDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { importTool } from "./import-tools.ts";
import { useAction, useLoad } from "./load.ts";
import { plural, t } from "./text.ts";
import { dayLabel } from "./thread-line.tsx";
import { ErrorNote, Loading, Modal } from "./ui.tsx";

/** "Crisp" or "a CSV file", inside a sentence. An unknown tool shows its ID. */
export const toolInSentence = (source: string) => {
  const tool = importTool(source);
  return tool === undefined ? source : t(tool.inSentence);
};

/** The conversations of each tool, in the order the first of each came. */
export function bySource(conversations: ImportedConversation[]) {
  const groups = new Map<string, ImportedConversation[]>();
  for (const one of conversations) groups.set(one.source, [...(groups.get(one.source) ?? []), one]);
  return [...groups].map(([source, list]) => ({ source, conversations: list }));
}

/** A conversation's name: its subject, its first words, or who started it. */
export const importedTitle = (one: ImportedConversation) =>
  one.subject ?? one.preview ?? one.contactName ?? one.contactEmail ?? t("importedUntitled");

/** "12 messages · Billing · VIP": its size and its labels. */
export const importedFacts = (one: ImportedConversation) =>
  [plural(one.messageCount, "contactMessagesOne", "contactMessagesMany"), ...one.labels].join(
    " · ",
  );

function authorOf(message: ImportedMessage, conversation: ImportedConversation) {
  if (message.authorName !== null) return message.authorName;
  if (message.side === "visitor") {
    return conversation.contactName ?? conversation.contactEmail ?? t("importedVisitor");
  }
  return t(message.side === "bot" ? "importedBot" : "importedTeammate");
}

function MessageFiles({ message, side }: { message: ImportedMessage; side: string }) {
  return message.files.map((file) =>
    file.name === null ? (
      <a
        key={file.id}
        className={`shot${side}`}
        href={file.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        <img src={file.url} alt={t("imageAlt")} loading="lazy" />
      </a>
    ) : (
      <div key={file.id} className={`msg${side}`}>
        <a className="file-link" href={file.url} download={file.name}>
          <Icon name="download" size={20} />
          <span className="file-name">{file.name}</span>
          <span className="file-size">{fileSize(file.size, [])}</span>
        </a>
      </div>
    ),
  );
}

function ImportedLine({
  message,
  conversation,
}: {
  message: ImportedMessage;
  conversation: ImportedConversation;
}) {
  const side = message.side === "visitor" ? " visitor" : "";
  const author = authorOf(message, conversation);
  return (
    <>
      {message.body !== "" &&
        createElement(
          "div",
          { className: `msg${side}${message.note ? " note" : ""}` },
          message.note && <span className="note-label">{t("noteBy", { name: author })}</span>,
          ...renderMarkdown(message.body, createElement),
        )}
      <MessageFiles message={message} side={side} />
      <div className={`meta${side}`}>
        {author} · {clockTime(message.createdAt)}
      </div>
    </>
  );
}

export function ImportedThread({
  api,
  conversationId,
  onClose,
}: {
  api: WorkspaceApi;
  conversationId: string;
  onClose(): void;
}) {
  const titleId = useId();
  const loaded = useLoad(() => api.importedConversation(conversationId), [api, conversationId]);
  const conversation = loaded.data?.conversation;
  const next = loaded.data?.next ?? null;
  const { busy, failure, run } = useAction();
  const more = async () => {
    if (next === null) return;
    const page = await api.importedConversation(conversationId, next);
    loaded.setData((current) =>
      current === null || current.next !== next
        ? current
        : { ...page, messages: current.messages.concat(page.messages) },
    );
  };
  return (
    <Modal className="dialog sheet" labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <div className="sheet-head">
            <h2 id={titleId}>
              {conversation === undefined ? t("importedThread") : importedTitle(conversation)}
            </h2>
            <button type="button" className="icon-button" aria-label={t("close")} onClick={close}>
              <Icon name="close" size={18} />
            </button>
          </div>
          {loaded.data === null || conversation === undefined ? (
            <Loading failure={loaded.failure} />
          ) : (
            <>
              <p className="sheet-line">
                {t("importedReadOnly", { tool: toolInSentence(conversation.source) })}
              </p>
              <div className="log imported-log">
                {loaded.data.messages.map((message, index, all) => {
                  const day = new Date(message.createdAt).toDateString();
                  const before = all[index - 1];
                  const isNewDay =
                    before === undefined || new Date(before.createdAt).toDateString() !== day;
                  return (
                    <Fragment key={message.id}>
                      {isNewDay && <div className="day">{dayLabel(message.createdAt)}</div>}
                      <ImportedLine message={message} conversation={conversation} />
                    </Fragment>
                  );
                })}
              </div>
              <ErrorNote text={failure} />
              {next !== null && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => void run(more)}
                >
                  {t("loadMore")}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

export function EarlierCards({
  conversations,
  onOpen,
}: {
  conversations: ImportedConversation[];
  onOpen(id: string): void;
}) {
  return bySource(conversations).map((group) => (
    <Fragment key={group.source}>
      <h3 className="contact-subhead">
        {t("importedEarlier", { tool: toolInSentence(group.source) })}
      </h3>
      <ol className="contact-conversations">
        {group.conversations.map((one) => (
          <li key={one.id}>
            <button type="button" className="conversation-card" onClick={() => onOpen(one.id)}>
              <span className="conversation-top">
                <b>{importedTitle(one)}</b>
                <time dateTime={one.startedAt}>{shortDate(one.startedAt)}</time>
              </span>
              <span className="conversation-facts">{importedFacts(one)}</span>
            </button>
          </li>
        ))}
      </ol>
    </Fragment>
  ));
}
