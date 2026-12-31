import type { Transaction } from "./db/tenant.ts";
import type { NewAttachment, StoredMessage } from "./messages.ts";
import { lostConnection } from "./uploads.ts";

// Cloud only: a welcome chat has a side in two workspaces, and each side gets the other's messages.

/**
 * Copies a reply into another workspace, in the reply's own transaction. It runs before that
 * transaction, where it can copy an image, a file or a link card's thumbnail, and returns what runs
 * in it, or null.
 */
export type CopyReply = (
  workspaceId: string,
  conversationId: string,
  attachment: NewAttachment | undefined,
) => Promise<ReplyCopy | null>;

/** The same for a message that a signed-in visitor sends in the widget, by their user ID. */
export type CopyVisitorReply = (
  workspaceId: string,
  userId: string,
  attachment: NewAttachment | undefined,
) => Promise<ReplyCopy | null>;

export interface ReplyCopy {
  /** In the reply's transaction, before its write: takes the locks that the copy needs. */
  lock(tx: Transaction): Promise<void>;
  /**
   * In the reply's transaction, after a new reply: writes its copy, after a copy of each outbound
   * message that it answered.
   */
  apply(tx: Transaction, reply: StoredMessage, answered?: StoredMessage[]): Promise<void>;
  /** After the transaction, with what came of it. It must not throw. */
  finish(outcome: CommitOutcome): Promise<void>;
}

/**
 * What came of a transaction. `unknown` is a connection lost during it, maybe after Postgres
 * committed, so whatever the transaction may point to must stay.
 */
type CommitOutcome = "committed" | "rolled_back" | "unknown";

/** Runs the reply's transaction, and tells the copy what came of it. */
export async function finishCopy<T>(copy: ReplyCopy | null, run: () => Promise<T>): Promise<T> {
  let outcome: CommitOutcome = "rolled_back";
  try {
    const result = await run();
    outcome = "committed";
    return result;
  } catch (error) {
    if (lostConnection(error)) outcome = "unknown";
    throw error;
  } finally {
    await copy?.finish(outcome);
  }
}

/**
 * Gives the copy of a reply in another workspace the reply's edit or delete, in the change's own
 * transaction. It returns what runs in it, or null.
 */
export type CopyChange = (
  workspaceId: string,
  conversationId: string,
) => Promise<ChangeCopy | null>;

interface ChangeCopy {
  /** In the change's transaction, before the change: takes the locks that the copy needs. */
  lock(tx: Transaction): Promise<void>;
  /** In the change's transaction, after it: the same change to the copy, `body` null to delete. */
  apply(tx: Transaction, messageId: string, body: string | null): Promise<void>;
  /** After the commit. It must not throw. */
  finish(): void;
}
