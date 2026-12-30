// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { and, count, eq, gt, isNull, sql, sum } from "drizzle-orm";
import type { Redis } from "iovalkey";
import type { Logger } from "pino";
import {
  attachment,
  helpImage,
  importedFile,
  invite,
  subscription,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import type { Transaction } from "../../apps/server/src/db/tenant.ts";
import type { Limits, StreamKind } from "../../apps/server/src/limits.ts";
import { createSlots } from "../../apps/server/src/rate-limit.ts";
import { readTrial } from "../../apps/server/src/trial.ts";
import { PLANS, TRIAL_STORAGE_GB } from "../plans.ts";

export const BYTES_PER_GB = 1_000_000_000;

/** The plan's limits, with less storage in a free trial until the first payment. */
export async function workspacePlan(tx: Transaction, workspaceId: string) {
  const [row] = await tx
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(eq(subscription.workspaceId, workspaceId));
  const plan = PLANS[row?.plan ?? "cloud"];
  const isTrial = (await readTrial(tx, workspaceId)) !== null;
  return isTrial ? { ...plan, storageGB: TRIAL_STORAGE_GB } : plan;
}

/**
 * A CX23 held 20,000 open streams in about 1 GB (docs/measurements.md). A widget stream is open
 * only while a visitor's tab is visible with the chat open or a conversation going, so 2,000 at
 * once is far past a small team's traffic, and one workspace can take a tenth of a server at most.
 */
const MAX_WIDGET_STREAMS = 2000;
// A shared ceiling avoids a database read per stream.
const STREAMS_PER_OPERATOR = 10;
const MAX_OPERATOR_STREAMS = PLANS.business.operators * STREAMS_PER_OPERATOR;
/** The event streams and long polls that one API key holds at once. */
const STREAMS_PER_KEY = 10;

export interface LimitOptions {
  maxStoredBytes?: number;
  maxStreams?: Record<StreamKind, number>;
}

/**
 * The same lock that message writes take, so an admission counts from data no other admission can
 * change until this transaction ends. A message write already holds it, and taking it again is free.
 */
async function lockWorkspace(tx: Transaction, workspaceId: string): Promise<void> {
  await tx.execute(sql`select 1 from workspace where id = ${workspaceId} for no key update`);
}

/** Active members, without the open invites. */
export async function memberCount(tx: Transaction, workspaceId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), isNull(workspaceMember.removedAt)));
  return row?.n ?? 0;
}

/** Members, and the open invites that could still become members. */
export async function seatsTaken(tx: Transaction, workspaceId: string, at?: Date): Promise<number> {
  const [pending] = await tx
    .select({ n: count() })
    .from(invite)
    .where(
      and(
        eq(invite.workspaceId, workspaceId),
        isNull(invite.usedAt),
        isNull(invite.revokedAt),
        gt(invite.expiresAt, at ?? sql`now()`),
      ),
    );
  return (await memberCount(tx, workspaceId)) + (pending?.n ?? 0);
}

/** The chat's images and files, and the ones an import brought from another tool. */
export async function storedBytes(tx: Transaction, workspaceId: string): Promise<number> {
  const [chat] = await tx
    .select({ bytes: sum(attachment.byteSize) })
    .from(attachment)
    .where(eq(attachment.workspaceId, workspaceId));
  const [imported] = await tx
    .select({ bytes: sum(importedFile.byteSize) })
    .from(importedFile)
    .where(eq(importedFile.workspaceId, workspaceId));
  const [help] = await tx
    .select({ bytes: sum(helpImage.byteSize) })
    .from(helpImage)
    .where(eq(helpImage.workspaceId, workspaceId));
  return Number(chat?.bytes ?? 0) + Number(imported?.bytes ?? 0) + Number(help?.bytes ?? 0);
}

export function createLimits(
  valkey: Redis | null,
  logger: Logger,
  {
    maxStoredBytes,
    maxStreams = {
      widget: MAX_WIDGET_STREAMS,
      operator: MAX_OPERATOR_STREAMS,
      key: STREAMS_PER_KEY,
    },
  }: LimitOptions = {},
): Limits {
  const slots = createSlots(valkey, logger);
  return {
    // Members and the invites that could still become members, so a link the app hands out works.
    async mayInvite(tx, workspaceId) {
      await lockWorkspace(tx, workspaceId);
      const limit = (await workspacePlan(tx, workspaceId)).operators;
      return (await seatsTaken(tx, workspaceId)) < limit;
    },
    // Members alone, with the new one: the invite it used was one of the pending ones. A join that
    // waited for the lock sees the members that the one before it committed.
    async operatorsFit(tx, workspaceId) {
      await lockWorkspace(tx, workspaceId);
      const limit = (await workspacePlan(tx, workspaceId)).operators;
      return (await memberCount(tx, workspaceId)) <= limit;
    },
    async mayStore(tx, workspaceId, bytes) {
      await lockWorkspace(tx, workspaceId);
      const limit =
        maxStoredBytes ?? (await workspacePlan(tx, workspaceId)).storageGB * BYTES_PER_GB;
      return (await storedBytes(tx, workspaceId)) + bytes <= limit;
    },
    // In Valkey, because a stream has no stored row, and it must not take the lock that message
    // writes need. During a Valkey outage it admits everything, as the rate limits do.
    openStream: (holder, kind, leaseMs) =>
      slots.take(`dinghy:streams:${kind}:${holder}`, maxStreams[kind], leaseMs),
    async usage(tx, workspaceId) {
      const plan = await workspacePlan(tx, workspaceId);
      return {
        operators: {
          used: await memberCount(tx, workspaceId),
          limit: plan.operators,
        },
        uploadBytes: {
          used: await storedBytes(tx, workspaceId),
          limit: maxStoredBytes ?? plan.storageGB * BYTES_PER_GB,
        },
      };
    },
  };
}
