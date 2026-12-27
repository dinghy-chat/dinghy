import { and, eq, inArray } from "drizzle-orm";
import { message } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { isWritten } from "./messages.ts";
import type { RateLimit } from "./rate-limit.ts";
import { DAY_MS } from "./time.ts";

// What visitors may store in a day. Anyone can be a visitor, and a self-hosted server has no plan
// that limits storage, so these keep one of them, or many, from filling its disk.
const MB = 1024 * 1024;
const VISITOR_BYTES_PER_DAY = 100 * MB;
/** Above one visitor's, as an office shares its address. */
const ADDRESS_BYTES_PER_DAY = 500 * MB;
/** All the visitors of a workspace together, so many addresses cannot fill the disk in a day. */
const WORKSPACE_BYTES_PER_DAY = 5 * 1024 * MB;
const DAY_SECONDS = DAY_MS / 1000;

/**
 * Counts an image or a file that a visitor stores, by its stored size. Returns the seconds to wait
 * when it would pass a day's budget. An email names no client address.
 */
export async function spendVisitorUpload(
  rateLimit: RateLimit,
  from: { workspaceId: string; visitorId: string; clientAddress: string | null },
  bytes: number,
): Promise<number | null> {
  const { workspaceId, visitorId, clientAddress } = from;
  const spend = (name: string, subject: string, max: number) =>
    rateLimit.hit(name, subject, max, DAY_SECONDS, bytes);
  // One after the other, so an upload that a narrower budget refuses spends nothing of a wider one.
  return (
    (await spend("visitor-bytes", `${workspaceId}|${visitorId}`, VISITOR_BYTES_PER_DAY)) ??
    (clientAddress === null
      ? null
      : await spend("address-bytes", `${workspaceId}|${clientAddress}`, ADDRESS_BYTES_PER_DAY)) ??
    (await spend("workspace-bytes", workspaceId, WORKSPACE_BYTES_PER_DAY))
  );
}

/**
 * The client IDs among these that the visitor's messages hold already. A retry of one of them
 * stores nothing new, so it spends nothing and gets its first message back at a full budget too.
 */
export async function sentClientIds(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  clientIds: string[],
): Promise<Set<string>> {
  const rows = await tx
    .select({ clientId: message.clientId })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.authorVisitorId, visitorId),
        isWritten(),
        inArray(message.clientId, clientIds),
      ),
    );
  return new Set(rows.map((row) => row.clientId));
}
