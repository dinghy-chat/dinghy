import { and, eq } from "drizzle-orm";
import { chatLink, type FieldTimes, replyAddress, visitor } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { failure } from "./errors.ts";
import { emailAddressHash } from "./identity.ts";
import {
  CONTACT_ATTRIBUTES_MAX,
  CONTACT_ATTRIBUTES_MAX_BYTES,
  type ContactFields,
} from "./inputs.ts";

// The fields a server or a host token writes on a contact. Each write carries its time, and the
// later write wins for each field and each attribute.

/** A contact's fields that a server or a host token writes, with when each was written. */
interface ContactState {
  name: string | null;
  email: string | null;
  attributes: unknown;
  fieldTimes: FieldTimes;
}

type ContactChange = Pick<ContactState, "name" | "email" | "fieldTimes"> & {
  attributes: Record<string, unknown> | null;
};

const ATTRIBUTE_TIME = "attributes.";
/** How many removed attributes keep their time, so an older write does not bring one back. */
const REMOVED_TIMES_MAX = 100;
/** The newest time among the removed attributes that lost theirs, which stands for them all. */
const REMOVED_BEFORE = "removedBefore";

/** The write would leave the contact with more attributes than it may hold. Nothing was written. */
export class AttributesFullError extends Error {
  readonly body = failure(
    "attributes_full",
    `A contact holds up to ${CONTACT_ATTRIBUTES_MAX} attributes and ${CONTACT_ATTRIBUTES_MAX_BYTES / 1024} KB of them. Set the ones you do not need to null first.`,
  );
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Refuses attributes past the limits. One that was past them already may still shrink. */
function checkAttributesFit(before: Record<string, unknown>, after: Record<string, unknown>) {
  const count = Object.keys(after).length;
  if (count > CONTACT_ATTRIBUTES_MAX && count > Object.keys(before).length) {
    throw new AttributesFullError();
  }
  const bytes = jsonBytes(after);
  if (bytes > CONTACT_ATTRIBUTES_MAX_BYTES && bytes > jsonBytes(before)) {
    throw new AttributesFullError();
  }
}

/** The times without the oldest ones of removed attributes. */
function boundedTimes(times: FieldTimes, attributes: Record<string, unknown>): FieldTimes {
  const removed = Object.entries(times).filter(
    ([field]) =>
      field.startsWith(ATTRIBUTE_TIME) &&
      !Object.hasOwn(attributes, field.slice(ATTRIBUTE_TIME.length)),
  );
  if (removed.length <= REMOVED_TIMES_MAX) return times;
  const oldest = removed.sort(([, a], [, b]) => b - a).slice(REMOVED_TIMES_MAX);
  const dropped = new Set(oldest.map(([field]) => field));
  const kept = Object.fromEntries(Object.entries(times).filter(([field]) => !dropped.has(field)));
  const newestDropped = oldest[0]?.[1] ?? Number.NEGATIVE_INFINITY;
  return {
    ...kept,
    [REMOVED_BEFORE]: Math.max(times[REMOVED_BEFORE] ?? newestDropped, newestDropped),
  };
}

/**
 * A write at `at`, in milliseconds, applied to the contact: each field and each attribute changes
 * only when no later write set it. A null attribute removes the key. Null when nothing changes.
 * Throws AttributesFullError when the attributes would pass what a contact may hold.
 */
function mergeContact(
  current: ContactState,
  fields: ContactFields,
  at: number,
): ContactChange | null {
  const times = { ...current.fieldTimes };
  const before = (current.attributes as Record<string, unknown> | null) ?? {};
  const attributes = { ...before };
  const next = { name: current.name, email: current.email };
  let changed = false;
  /** Writes one field when this write is not older than the last one, and says whether it did. */
  const take = (field: string, value: unknown, previous: unknown) => {
    // An attribute with no time may be a removed one that lost it, so their shared time counts.
    const shared = field.startsWith(ATTRIBUTE_TIME) ? times[REMOVED_BEFORE] : undefined;
    const time = times[field] ?? shared ?? Number.NEGATIVE_INFINITY;
    if (at < time || (at === time && value === previous)) return false;
    times[field] = at;
    changed = true;
    return true;
  };
  if (fields.name !== undefined && take("name", fields.name, current.name)) next.name = fields.name;
  if (fields.email !== undefined && take("email", fields.email, current.email)) {
    next.email = fields.email;
  }
  for (const [key, value] of Object.entries(fields.attributes ?? {})) {
    const previous = attributes[key];
    if (!take(`${ATTRIBUTE_TIME}${key}`, JSON.stringify(value), JSON.stringify(previous))) continue;
    if (value === null) delete attributes[key];
    else attributes[key] = value;
  }
  if (!changed) return null;
  checkAttributesFit(before, attributes);
  const kept = Object.keys(attributes).length > 0 ? attributes : null;
  return { ...next, attributes: kept, fieldTimes: boundedTimes(times, attributes) };
}

const contactState = {
  name: visitor.name,
  email: visitor.email,
  attributes: visitor.attributes,
  fieldTimes: visitor.fieldTimes,
};

/** The fields whose value differs, as conditions name them: `name`, `email`, `attributes.<key>`. */
function changedFields(before: ContactState, after: ContactChange): string[] {
  const asRecord = (value: unknown) => (value ?? {}) as Record<string, unknown>;
  const [old, now] = [asRecord(before.attributes), asRecord(after.attributes)];
  const keys = new Set([...Object.keys(old), ...Object.keys(now)]);
  return [
    ...(before.name === after.name ? [] : ["name", "firstName"]),
    ...(before.email === after.email ? [] : ["email"]),
    ...[...keys]
      .filter((key) => JSON.stringify(old[key]) !== JSON.stringify(now[key]))
      .map((key) => `${ATTRIBUTE_TIME}${key}`),
  ];
}

/**
 * Ends the chat links and the reply addresses that went to a visitor's earlier email address, once
 * the visitor has another one: whoever reads the old mailbox may be someone else.
 */
export async function revokeEmailedAccess(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  before: string | null,
  after: string | null,
): Promise<void> {
  if (before === null) return;
  if (after !== null && emailAddressHash(before) === emailAddressHash(after)) return;
  for (const table of [chatLink, replyAddress]) {
    await tx
      .delete(table)
      .where(and(eq(table.workspaceId, workspaceId), eq(table.visitorId, visitorId)));
  }
}

/**
 * Writes a server's or a host token's fields at `at`, in milliseconds. A read with no lock comes
 * first, so a write that changes nothing, such as the same host token on every request, takes no
 * lock. Answers the fields whose value changed.
 */
async function writeContact(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  fields: ContactFields,
  at: number,
): Promise<string[]> {
  const one = and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId));
  const [seen] = await tx.select(contactState).from(visitor).where(one);
  if (seen === undefined || mergeContact(seen, fields, at) === null) return [];
  const [current] = await tx.select(contactState).from(visitor).where(one).for("no key update");
  const change = current === undefined ? null : mergeContact(current, fields, at);
  if (current === undefined || change === null) return [];
  await tx.update(visitor).set(change).where(one);
  await revokeEmailedAccess(tx, workspaceId, visitorId, current.email, change.email);
  return changedFields(current, change);
}

/**
 * Creates the signed-in contact with this user ID, or writes to the one that exists. `changed` lists
 * the fields whose value changed, for the checks that read the contact.
 */
export async function upsertContact(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  fields: ContactFields,
  at: number,
): Promise<{ visitorId: string; created: boolean; changed: string[] }> {
  const ofUser = and(eq(visitor.workspaceId, workspaceId), eq(visitor.userId, userId));
  let [existing] = await tx.select({ id: visitor.id }).from(visitor).where(ofUser);
  if (existing === undefined) {
    const empty = { name: null, email: null, attributes: null, fieldTimes: {} };
    const [created] = await tx
      .insert(visitor)
      .values({ workspaceId, userId, ...(mergeContact(empty, fields, at) ?? empty) })
      .onConflictDoNothing()
      .returning({ id: visitor.id });
    if (created !== undefined) return { visitorId: created.id, created: true, changed: [] };
    // Two first requests arrived together, and the other one created the row.
    [existing] = await tx.select({ id: visitor.id }).from(visitor).where(ofUser);
    if (existing === undefined) throw new Error("The visitor row is missing");
  }
  const changed = await writeContact(tx, workspaceId, existing.id, fields, at);
  return { visitorId: existing.id, created: false, changed };
}
