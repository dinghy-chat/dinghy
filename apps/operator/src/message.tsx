/** @jsxImportSource react */
import { useId } from "react";
import { quoteStandIn } from "../../../packages/widget/src/quote.ts";
import type { Message, Quote, WorkspaceApi } from "./api.ts";
import { timeOrDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useAction, useLoad } from "./load.ts";
import { Menu, type MenuItem } from "./popup.tsx";
import { canRetryEmail, receiptLines } from "./receipt-state.ts";
import { type TextId, t } from "./text.ts";
import { Modal } from "./ui.tsx";

/** Who wrote a quoted message: the name the server gave, or the visitor's name in this thread. */
const quoteAuthor = (quote: Quote, visitorName: string) =>
  quote.authorName ?? (quote.fromVisitor ? visitorName : t("aTeammate"));

/** The quoted words, or what stands in for them. */
function quoteText(quote: Quote): string {
  const standIn = quoteStandIn(quote);
  return standIn === null ? quote.text : t(standIn);
}

/**
 * The quote inside a reply's bubble: who wrote the original, and its whole text or its image. A
 * click scrolls to the original, unless it was deleted.
 */
export function QuoteBlock({
  quote,
  visitorName,
  onOpen,
  onImageError,
}: {
  quote: Quote;
  visitorName: string;
  onOpen(id: string): void;
  onImageError(): void;
}) {
  const name = quoteAuthor(quote, visitorName);
  const words = (
    <>
      <strong>{name}</strong>
      {quote.image === null ? (
        <span className={quote.id === null ? "quote-text gone" : "quote-text"}>
          {quoteText(quote)}
        </span>
      ) : (
        <img
          src={quote.image.previewUrl ?? quote.image.url}
          width={quote.image.width}
          height={quote.image.height}
          alt={t("imageAlt")}
          loading="lazy"
          onError={onImageError}
        />
      )}
    </>
  );
  const { id } = quote;
  if (id === null) return <span className="quote">{words}</span>;
  return (
    <button
      type="button"
      className="quote"
      aria-label={t("quoteLabel", { name })}
      onClick={() => onOpen(id)}
    >
      {words}
    </button>
  );
}

/** Above the message box while a reply quotes a message: who and what, and an X to cancel. */
export function QuoteChip({
  quote,
  visitorName,
  onCancel,
}: {
  quote: Quote;
  visitorName: string;
  onCancel(): void;
}) {
  const name = quoteAuthor(quote, visitorName);
  return (
    <div className="quote-chip">
      <Icon name="reply" size={16} />
      <span className="quote-chip-text">
        <strong>{t("replyingTo", { name })}</strong>
        <span>{quoteText(quote)}</span>
      </span>
      {quote.image !== null && <img src={quote.image.previewUrl ?? quote.image.url} alt="" />}
      <button
        type="button"
        className="icon-button"
        aria-label={t("cancelReply")}
        title={t("cancelReply")}
        onClick={onCancel}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/** The "…" beside a bubble, which shows on hover or focus, and its menu. */
export function MessageMenu({ items, side }: { items: MenuItem[]; side: "start" | "end" }) {
  if (items.length === 0) return null;
  return (
    <Menu
      label={t("messageActions")}
      items={items}
      buttonClass="msg-more"
      side={side}
      placement="floating"
      className="msg-menu"
    >
      <Icon name="dots" size={18} />
    </Menu>
  );
}

export interface InfoLine {
  id: string;
  createdAt: string;
  /** Who wrote it, as the thread names them. */
  author: string;
  via: Message["via"];
  /** A reply, whose receipt the info shows. Null for a visitor's message. */
  receipt: { isRead: boolean } | null;
}

/**
 * A small dialog with a message's full time, its author, and when the visitor saw it. When its
 * email failed, `canWrite` offers to send it again.
 */
export function MessageInfo({
  api,
  conversationId,
  line,
  canWrite,
  onClose,
}: {
  api: WorkspaceApi;
  conversationId: string;
  line: InfoLine;
  canWrite: boolean;
  onClose(): void;
}) {
  const titleId = useId();
  // Primitives, so the thread's own renders do not ask for the times again.
  const wantsReceipt = line.receipt !== null;
  const isRead = line.receipt?.isRead === true;
  const {
    data: receipt,
    setData: setReceipt,
    reload,
  } = useLoad(
    () =>
      wantsReceipt
        ? api.messageReceipt(conversationId, line.id).then(
            (found) => ({
              lines: receiptLines(found, timeOrDate, isRead),
              canRetry: canRetryEmail(found, isRead),
            }),
            () => ({ lines: [t(isRead ? "infoRead" : "receiptUnavailable")], canRetry: false }),
          )
        : null,
    [api, conversationId, line.id, wantsReceipt, isRead],
  );
  const retry = useAction(() => {
    setReceipt(null);
    reload();
  });
  const via: TextId | null =
    line.via === null
      ? null
      : (
          {
            api: "infoViaApi",
            mcp: "infoViaMcp",
            draft: "infoViaDraft",
            email: "infoViaEmail",
          } as const
        )[line.via];
  return (
    <Modal className="dialog message-info" labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <h2 id={titleId}>{t("infoTitle")}</h2>
          <dl>
            <dt>{t("infoSentLabel")}</dt>
            <dd className="info-time">
              {new Date(line.createdAt).toLocaleString([], {
                dateStyle: "full",
                timeStyle: "short",
              })}
            </dd>
            <dt>{t("infoAuthorLabel")}</dt>
            <dd>{via === null ? line.author : t(via, { name: line.author })}</dd>
            {wantsReceipt && (
              <>
                <dt>{t("infoDeliveryLabel")}</dt>
                {(receipt?.lines ?? [t("loading")]).map((text) => (
                  <dd key={text}>{text}</dd>
                ))}
              </>
            )}
          </dl>
          {retry.failure !== null && (
            <p className="bad" role="alert">
              {t(retry.failure)}
            </p>
          )}
          <div className="dialog-actions">
            {canWrite && receipt?.canRetry && (
              <button
                type="button"
                className="pill"
                disabled={retry.busy}
                onClick={() => void retry.run(() => api.retryEmail(conversationId, line.id))}
              >
                {t("infoRetry")}
              </button>
            )}
            <button type="button" className="pill dark" onClick={close}>
              {t("infoDone")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
