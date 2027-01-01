// An operator asks to send a failed email to a visitor again. The worker sends it.

import { and, eq } from "drizzle-orm";
import { replyDelay } from "./alerts.ts";
import { event, visitor, workspace } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { emailState } from "./message-changes.ts";
import { conversationVisitor, findMessage, nextSeq, type StatusPayload } from "./messages.ts";
import { requestTranscript } from "./transcripts.ts";
import { emailStopped, isEmailOnly, sentToday, VISITOR_EMAILS_PER_DAY } from "./visitor-email.ts";

type RetryOutcome =
  | "queued"
  | "missing"
  | "email_not_failed"
  | "no_email"
  | "email_stopped"
  | "email_limit"
  | "reply_emails_off";

/**
 * Sends the email that failed to carry this reply again, as a reply email or as a transcript. The
 * failed delivery keeps its row, so the reply says "Email failed" until an email really goes out.
 * It answers why when the worker would send nothing. A second click while one waits adds nothing.
 */
export function retryEmail(
  db: Database,
  workspaceId: string,
  conversationId: string,
  messageId: string,
): Promise<RetryOutcome> {
  return withWorkspace(db, workspaceId, async (tx) => {
    // It holds the workspace row, so two clicks take turns and the second finds the first's event.
    const seq = await nextSeq(tx, workspaceId);
    const target = await conversationVisitor(tx, workspaceId, conversationId);
    const line = await findMessage(tx, workspaceId, messageId);
    if (target === undefined || line === null || line.conversationId !== conversationId) {
      return "missing";
    }
    if (line.kind === "note" || line.deleted) return "email_not_failed";
    const { failed, isRetrying } = await emailState(tx, workspaceId, target.id, line);
    // The worker leaves out what the visitor read in the chat.
    const isRead = line.readAt !== null || line.seq <= target.lastReadSeq;
    if (failed === null || isRead) return "email_not_failed";
    if (isRetrying) return "queued";
    if (target.email === null) return "no_email";
    if (await emailStopped(tx, workspaceId, target.email)) return "email_stopped";
    const [settings] = await tx
      .select({ delay: replyDelay, isEmailOnly: isEmailOnly() })
      .from(visitor)
      .innerJoin(workspace, eq(workspace.id, visitor.workspaceId))
      .where(and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, target.id)));
    const isTranscript = failed.channel === "transcript";
    if (!isTranscript && settings?.delay === 0) return "reply_emails_off";
    // Someone who has only email gets the reply once there is room again.
    const canWait = !isTranscript && settings?.isEmailOnly === true;
    const sent = await sentToday(tx, workspaceId, target.id);
    if (!canWait && sent.length >= VISITOR_EMAILS_PER_DAY) return "email_limit";
    if (isTranscript) {
      return (await requestTranscript(tx, workspaceId, conversationId)) ? "queued" : "missing";
    }
    await tx.insert(event).values({
      workspaceId,
      seq,
      kind: "reply_email.requested",
      payload: { conversationId, messageId } satisfies StatusPayload,
      needsAlert: true,
    });
    return "queued";
  });
}
