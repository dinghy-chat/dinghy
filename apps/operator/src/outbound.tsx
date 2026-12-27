/** @jsxImportSource react */
// Outbound messages in the operator app: a contact's list with what became of each, and the
// Message button, which sends one by hand to someone who may have no conversation yet.
import { useRef, useState } from "react";
import { newClientId } from "../../../packages/widget/src/compose.ts";
import { MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import type { OutboundMessage, OutboundStatusReason, WorkspaceApi } from "./api.ts";
import { timeOrDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { FormDialog, failureText } from "./ui.tsx";

const REASON_TEXT: Record<OutboundStatusReason, TextId> = {
  open_conversation: "outboundReasonOpenConversation",
  open_conversation_skipped: "outboundReasonSkipped",
  human_handling: "outboundReasonHumanHandling",
  bots_paused: "outboundReasonBotsPaused",
  blocked: "outboundReasonBlocked",
  permission_revoked: "outboundReasonPermission",
  workspace_inactive: "outboundReasonWorkspace",
  unless_matched: "outboundReasonUnless",
  cancelled_by_request: "outboundReasonCancelled",
  conversation_deleted: "outboundReasonConversationDeleted",
  audience_unmatched: "outboundReasonAudience",
  frequency_capped: "outboundReasonFrequency",
  goal_reached: "outboundReasonGoal",
  outside_business_hours: "outboundReasonBusinessHours",
  outside_send_window: "outboundReasonSendWindow",
  campaign_paused: "outboundReasonCampaignPaused",
  campaign_ended: "outboundReasonCampaignEnded",
  control_group: "outboundReasonControl",
};

/** Why a message waits or was cancelled, in a few words. */
export const reasonText = (reason: OutboundStatusReason) => t(REASON_TEXT[reason]);

/** What became of a message, in a few words: "Read 10:02, not answered", "Waiting: ...". */
function outboundState(one: OutboundMessage): string {
  const at = (time: string | null) => (time === null ? "" : timeOrDate(time));
  const reason = one.statusReason === null ? "" : reasonText(one.statusReason);
  if (one.status === "cancelled") return t("outboundCancelled", { reason });
  if (one.statusReason !== null) return t("outboundWaiting", { reason });
  if (one.status === "scheduled") return t("outboundScheduled", { time: at(one.sendAt) });
  if (one.status === "read") return t("outboundRead", { time: at(one.readAt) });
  if (one.status === "replied") return t("outboundReplied", { time: at(one.repliedAt) });
  if (one.status === "dismissed") return t("outboundDismissed", { time: at(one.dismissedAt) });
  if (one.status === "delivered") return t("outboundDelivered");
  return t(one.status === "expired" ? "outboundExpired" : "outboundNextVisit");
}

/** Who the visitor saw, and who sent it when that differs: "Julien, via Welcome bot". */
function senderLine(one: OutboundMessage): string {
  const shown = one.sender === "team" ? t("outboundTeam") : (one.sender?.name ?? one.author.name);
  return shown === one.author.name
    ? shown
    : t("outboundVia", { name: shown, via: one.author.name });
}

/** The statuses in which the visitor has not read a message yet. */
const UNREAD_STATUSES = new Set(["scheduled", "sent", "delivered"]);

/** A message a cancel ends: unread, and outside a conversation, as the server decides. */
const isCancellable = (one: OutboundMessage) =>
  one.conversationId === null && UNREAD_STATUSES.has(one.status);

/** A contact's outbound messages, newest first, each with what became of it. */
export function OutboundList({
  messages,
  onCancel,
}: {
  messages: OutboundMessage[];
  onCancel(id: string): void;
}) {
  if (messages.length === 0) return <p className="quiet">{t("outboundNone")}</p>;
  return (
    <ol className="contact-conversations">
      {messages.map((one) => (
        <li key={one.id} className="outbound-card">
          <span className="conversation-top">
            {one.author.kind === "key" && (
              <span className={one.statusReason === null ? "chip" : "chip warn"}>
                {t("outboundAutomatic")}
              </span>
            )}
            <b>{one.body ?? t("outboundBodyGone")}</b>
            <time dateTime={one.createdAt} title={new Date(one.createdAt).toLocaleString()}>
              {timeOrDate(one.createdAt)}
            </time>
          </span>
          <span className="conversation-facts">
            {senderLine(one)} · {outboundState(one)}
          </span>
          {isCancellable(one) && (
            <button type="button" className="text-button" onClick={() => onCancel(one.id)}>
              {t("outboundCancel")}
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The Message button and its dialog: one message by hand, from the signed-in member. */
export function MessageButton({
  api,
  visitorId,
  name,
  small = false,
  onSent = () => {},
}: {
  api: WorkspaceApi;
  visitorId: string;
  name: string;
  /** In a row of small buttons, as in Visitors. */
  small?: boolean;
  onSent?: () => void;
}) {
  const [writing, setWriting] = useState(false);
  return (
    <>
      <button
        type="button"
        className={small ? "pill small live-message" : "pill"}
        aria-label={small ? t("outboundMessage") : undefined}
        onClick={() => setWriting(true)}
      >
        <Icon name="envelope" size={18} />
        <span>{t("outboundMessage")}</span>
      </button>
      {writing && (
        <MessageDialog
          key={visitorId}
          api={api}
          visitorId={visitorId}
          name={name}
          onSent={onSent}
          onClose={() => setWriting(false)}
        />
      )}
    </>
  );
}

function MessageDialog({
  api,
  visitorId,
  name,
  onSent,
  onClose,
}: {
  api: WorkspaceApi;
  visitorId: string;
  name: string;
  onSent(): void;
  onClose(): void;
}) {
  const [body, setBody] = useState("");
  // A retry can return the original message even when the operator changed the text.
  const attempts = useRef(new Map<string, string>());
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<TextId | null>(null);
  const send = async (close: () => void) => {
    const text = body.trim();
    if (sending || !text) return;
    const clientId = attempts.current.get(text) ?? newClientId();
    attempts.current.set(text, clientId);
    setSending(true);
    setFailure(null);
    try {
      await api.sendOutbound(visitorId, clientId, text);
      toast("outboundSent");
      onSent();
      close();
    } catch (error) {
      setSending(false);
      setFailure(failureText(error, {}, "outboundUnconfirmed"));
    }
  };
  return (
    <FormDialog
      title={t("outboundMessageTo", { name })}
      help={t("outboundMessageHelp")}
      failure={failure}
      submitLabel={t("outboundSend")}
      submitDisabled={sending || body.trim() === ""}
      onSubmit={(close) => void send(close)}
      onClose={onClose}
    >
      <label className="identity-field">
        {t("outboundMessageLabel")}
        <textarea
          rows={4}
          readOnly={sending}
          value={body}
          maxLength={MESSAGE_MAX}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
    </FormDialog>
  );
}
