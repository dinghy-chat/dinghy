import type { Logger } from "pino";
import { auditEntry } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";

/**
 * One audit line: a change to who can do what, or a sign-in that failed. It holds IDs and hashes
 * only, never an email, a token or a secret. Tests and log searches find these by `msg: "audit"`.
 */
export function audit(
  logger: Logger,
  event: string,
  fields: Record<string, unknown>,
  level: "info" | "warn" = "info",
): void {
  logger[level]({ event, ...fields }, "audit");
}

/** The changes an owner can read in the workspace's audit history. */
export const AUDIT_EVENTS = [
  "member.joined",
  "member.role_changed",
  "member.removed",
  "two_factor.reset_by_member",
  "invite.created",
  "invite.revoked",
  "workspace.renamed",
  "workspace.exported",
  "origins.changed",
  "signing_secret.rotated",
  "email_inbox.created",
  "email_inbox.deleted",
  "sender_address.created",
  "sender_address.deleted",
  "api_key.created",
  "api_key.updated",
  "api_key.revoked",
  "webhook.created",
  "webhook.changed",
  "webhook.secret_rotated",
  "webhook.deleted",
] as const;
export type AuditEvent = (typeof AUDIT_EVENTS)[number];

/** Who made a change: a person in the app, or an API key. */
export type AuditActor = { operatorId: string } | { apiKeyId: string };

/**
 * Adds a change to the workspace's audit history, in the change's own transaction, so neither is
 * there without the other. `fields` hold what the log line holds: IDs and public values only.
 */
export async function recordAudit(
  tx: Transaction,
  workspaceId: string,
  actor: AuditActor,
  event: AuditEvent,
  fields: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(auditEntry).values({ workspaceId, event, fields, ...actor });
}
