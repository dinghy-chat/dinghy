import {
  type EditReceipt,
  editReceipt,
  type Receipt as ReceiptState,
  receiptOf,
} from "../../operator/src/receipt-state.ts";
import type { Message, ReplyReceipts } from "./types";

export type { Receipt as ReceiptState } from "../../operator/src/receipt-state.ts";

export function hasReceipt(message: Message): boolean {
  return (
    !message.fromVisitor &&
    message.kind !== "note" &&
    message.kind !== "closed" &&
    message.kind !== "reopened"
  );
}

export function shownReceipts(
  messages: Message[],
  receipts: ReplyReceipts | null,
): Map<string, ReceiptState> {
  const shown = new Map<string, ReceiptState>();
  if (receipts === null) return shown;
  let lastRead: string | null = null;
  let last: [string, ReceiptState] | null = null;
  for (const message of messages) {
    if (!hasReceipt(message)) continue;
    const receipt = receiptOf(BigInt(message.seq), receipts);
    if (receipt === "emailFailed") shown.set(message.id, receipt);
    if (receipt === "read") lastRead = message.id;
    last = [message.id, receipt];
  }
  if (lastRead !== null) shown.set(lastRead, "read");
  if (last !== null) shown.set(...last);
  return shown;
}

export type EditAvailability = "available" | EditReceipt | "unavailable";

export function editAvailability(
  message: Message,
  meId: string,
  receipts: ReplyReceipts | null,
  canWrite: boolean,
): EditAvailability {
  const isText = message.kind === "text" || message.kind === "note";
  if (!canWrite || message.authorOperatorId !== meId || !isText || message.deleted) {
    return "unavailable";
  }
  if (message.kind === "note" || receipts === null) return "available";
  return editReceipt(BigInt(message.seq), receipts) ?? "available";
}

export function canDeleteMessage(
  message: Message,
  meId: string,
  canWrite: boolean,
  mayDeleteAnyone: boolean,
): boolean {
  return !message.deleted && canWrite && (message.authorOperatorId === meId || mayDeleteAnyone);
}

/** A live update can change or remove the message while the operator is editing it. */
export function editBody(original: string, current: string | null, draft: string): string | null {
  const body = draft.trim();
  return original === current && body && body !== original.trim() ? body : null;
}
