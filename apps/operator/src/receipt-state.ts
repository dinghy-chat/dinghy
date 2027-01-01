import type { components } from "../../../packages/sdk/src/openapi.ts";
import type { ReplyReceipts } from "./api.ts";
import { type TextId, t } from "./text.ts";

export type EditReceipt = "emailed" | "read";
export type Receipt = "sent" | "emailFailed" | EditReceipt;

function emailReceipt(seq: bigint, receipts: ReplyReceipts) {
  // A range can include an outbound message that the email left out.
  if (receipts.notEmailed.includes(seq.toString())) return "sent";
  const carried = receipts.emails.filter(
    (email) => BigInt(email.fromSeq) <= seq && seq <= BigInt(email.toSeq),
  );
  if (carried.some((email) => email.sent)) return "emailed";
  return carried.length > 0 ? "emailFailed" : "sent";
}

export function receiptOf(seq: bigint, receipts: ReplyReceipts): Receipt {
  return seq <= BigInt(receipts.readSeq) ? "read" : emailReceipt(seq, receipts);
}

/** A read takes priority in the log, but only email delivery blocks an edit. */
export function editReceipt(seq: bigint, receipts: ReplyReceipts): EditReceipt | null {
  if (emailReceipt(seq, receipts) === "emailed") return "emailed";
  return seq <= BigInt(receipts.readSeq) ? "read" : null;
}

type MessageReceipt = components["schemas"]["MessageReceipt"];
const failureReasons: Record<NonNullable<MessageReceipt["emailFailure"]>["reason"], TextId> = {
  suppressed: "infoEmailSuppressed",
  rejected: "infoEmailRejected",
  policy: "infoEmailPolicy",
  authentication: "infoEmailAuthentication",
  timeout: "infoEmailTimeout",
  connection: "infoEmailConnection",
  temporary: "infoEmailTemporary",
  unknown: "infoEmailUnknown",
};

/** A failed email can go again, unless one is on its way or the visitor read the reply in the chat. */
export const canRetryEmail = (receipt: MessageReceipt, isRead = false) =>
  receipt.emailFailure?.isRetrying === false && receipt.readAt === null && !isRead;

/** Email and chat are independent. The visitor can read a reply even if the email failed. */
export function receiptLines(
  receipt: MessageReceipt,
  formatTime: (iso: string) => string,
  isRead = false,
): string[] {
  const lines: string[] = [];
  if (receipt.emailedAt !== null) {
    lines.push(t("infoEmailedAt", { time: formatTime(receipt.emailedAt) }));
  } else if (receipt.emailFailure) {
    const { failedAt, attempts, reason, deliveryId, isRetrying } = receipt.emailFailure;
    lines.push(
      t(attempts === 1 ? "infoFailedOnce" : "infoFailedMany", {
        time: formatTime(failedAt),
        count: attempts,
      }),
      t(failureReasons[reason] ?? "infoEmailUnknown"),
      t(isRetrying ? "infoRetrying" : "infoNoRetry"),
      t("infoDeliveryId", { id: deliveryId }),
    );
  }
  if (receipt.readAt !== null) lines.push(t("infoReadAt", { time: formatTime(receipt.readAt) }));
  else if (isRead) lines.push(t("infoRead"));
  return lines.length === 0 ? [t("infoNotSeen")] : lines;
}
