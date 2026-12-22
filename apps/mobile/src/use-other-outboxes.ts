import { useEffect } from "react";
import { createOutbox, workspacesWithReplies } from "../outbox";
import { ApiError, ConnectionError, DinghyApi } from "./api";
import { deliveryIssueOf } from "./delivery-issue";
import type { Session } from "./types";

/**
 * Sends the replies that wait in the operator's other workspaces, such as one typed in an alert
 * without a connection. The queue is on the phone, so they also go out after a restart. The open
 * workspace sends its own, and a reply that both take goes out once.
 */
export function useOtherOutboxes({
  session,
  isActive,
  version,
  onOffline,
  onIssue,
}: {
  session: Session;
  /** The app is in use and online. */
  isActive: boolean;
  /** Goes up when a queue may have changed. */
  version: number;
  onOffline(): void;
  /** A reply needs the operator, who has to open its workspace to see why. */
  onIssue(): void;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a look.
  useEffect(() => {
    if (!isActive) return;
    let isStopped = false;
    const send = async () => {
      const operator = { origin: session.origin, operatorId: session.operator.id };
      for (const workspaceId of workspacesWithReplies(operator)) {
        if (workspaceId === session.workspace.id) continue;
        const outbox = createOutbox({ ...operator, workspaceId });
        const api = new DinghyApi({ ...session, workspace: { id: workspaceId, name: "" } });
        for (const reply of outbox.list()) {
          if (reply.deliveryIssue !== null) continue;
          if (isStopped) return;
          try {
            await outbox.deliver(reply, async (pending) => {
              await api.reply(
                pending.conversationId,
                pending.clientId,
                pending.body,
                pending.replyToMessageId ?? undefined,
                pending.linkPreview ?? undefined,
              );
            });
          } catch (failure) {
            // The open workspace's own requests end the session.
            if (failure instanceof ApiError && failure.status === 401) return;
            if (failure instanceof ConnectionError) {
              if (!isStopped) onOffline();
              return;
            }
            outbox.setDeliveryIssue(reply, deliveryIssueOf(failure));
            // It is gone when the operator left the workspace, and the app said so.
            const isKept = outbox.list().some((row) => row.clientId === reply.clientId);
            if (isKept && !isStopped) onIssue();
          }
        }
      }
    };
    // A phone storage failure leaves the replies queued for the next look.
    void send().catch(() => undefined);
    return () => {
      isStopped = true;
    };
  }, [isActive, onIssue, onOffline, session, version]);
}
