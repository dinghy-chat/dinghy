import type { ReplyReceipts } from "./api.ts";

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
