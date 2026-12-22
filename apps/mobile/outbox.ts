import { randomUUID } from "expo-crypto";
import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import { forgetLeftWorkspaces, forgetOperator, openLocalCache } from "./local-cache";
import { openReplyQueue, type ReplyScope, tuneDatabase, waitingWorkspaces } from "./reply-queue";

export type { LocalCache } from "./local-cache";
export type { PendingReply, ReplyDraft, ReplyScope } from "./reply-queue";

let opened: SQLiteDatabase | undefined;

function database() {
  if (opened === undefined) {
    opened = openDatabaseSync("operator-outbox.db");
    tuneDatabase(opened);
  }
  return opened;
}

export const createOutbox = (scope: ReplyScope) => openReplyQueue(database(), scope, randomUUID);

export const createCache = (scope: ReplyScope) => openLocalCache(database(), scope);

/** Clears an operator's rows. A storage failure must not keep them from signing out. */
export function clearOperator(
  operator: Pick<ReplyScope, "origin" | "operatorId">,
  options: { keepsReplies: boolean },
) {
  try {
    forgetOperator(database(), operator, options);
  } catch {
    // The rows stay under this operator's key, and no other operator reads them.
  }
}

export const workspacesWithReplies = (operator: Pick<ReplyScope, "origin" | "operatorId">) =>
  waitingWorkspaces(database(), operator);

/**
 * Clears the rows of the workspaces that an operator left, and says whether an unsent reply was
 * among them. A failure waits for the next account.
 */
export function clearLeftWorkspaces(
  operator: Pick<ReplyScope, "origin" | "operatorId">,
  workspaceIds: string[],
): boolean {
  try {
    return forgetLeftWorkspaces(database(), operator, workspaceIds);
  } catch {
    // The app opens such a workspace again only if the operator is back in it.
    return false;
  }
}
