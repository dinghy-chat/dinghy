/** A change cursor includes the generation. A bare message position does not. */
export type ForwardPosition = { changesAfter: string } | { after: string };

type Page = {
  messages: { seq: string }[];
  hasMore: boolean;
  sync?: { cursor: string; resync: boolean };
};

/** Renew expired attachments from the start, keeping the generation so the server detects a restore. */
export function fromStart(cursor: string) {
  return cursor.replace(/\.\d+$/, ".0");
}

/**
 * The web inbox can publish each page and resume there. The phone stages the whole load.
 * An older server ignores changesAfter and starts at zero, even partway through a rollout.
 * Only then is a message's display position the next request's cursor.
 */
export async function readMessageChanges<P extends Page>(
  cursor: string,
  read: (position: ForwardPosition) => Promise<P>,
  take: (page: P, reset: boolean) => void,
): Promise<P> {
  let position: ForwardPosition = { changesAfter: cursor };
  for (;;) {
    const page = await read(position);
    // A newest page without a generation cannot establish which messages survived a restore.
    const reset =
      "changesAfter" in position &&
      (position.changesAfter === "0" || !page.sync || page.sync.resync);
    const last = page.messages.at(-1);
    if (page.hasMore && !last) throw new Error("Missing message page");
    take(page, reset);
    if (!page.hasMore || !last) return page;
    position = page.sync ? { changesAfter: page.sync.cursor } : { after: last.seq };
  }
}

/** An edit, a deletion or a changed quote replaces the whole message in its original place. */
export function mergeMessages<T extends { id: string; seq: bigint | string }>(
  current: T[],
  incoming: T[],
): T[] {
  if (incoming.length === 0) return current;
  const changes = new Map(incoming.map((message) => [message.id, message]));
  const merged = current.filter((message) => !changes.has(message.id));
  for (const message of changes.values()) merged.push(message);
  return merged.sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq)));
}
