import type { DeliveryIssue } from "../reply-queue";
import { ApiError, ConnectionError } from "./api";

/** What a failed send leaves the operator to do. Null: the reply goes out with the connection. */
export function deliveryIssueOf(failure: unknown): DeliveryIssue | null {
  if (failure instanceof ConnectionError) return null;
  if (failure instanceof ApiError) {
    if (failure.code === "conversation_closed") return "reopen";
    if ([400, 402, 403, 404, 413, 422].includes(failure.status)) return "rejected";
  }
  return "retry";
}
