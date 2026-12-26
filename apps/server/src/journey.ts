import { z } from "@hono/zod-openapi";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { Locale } from "../../../packages/widget/src/shared.ts";
import { conversation, outboundMessage, pageView, visitor } from "./db/schema.ts";
import type { Database, Transaction } from "./db/tenant.ts";
import { lockWorkspace } from "./messages.ts";

/** The newest rows a visitor keeps, so a long visit cannot grow without end. */
const PAGES_KEPT = 100;
/** The newest rows an operator sees. */
const PAGES_SHOWN = 20;
export const PAGE_TITLE_MAX = 200;
/** The longest page address kept, for the starting page, the last page and the journey alike. */
export const PAGE_PATH_MAX = 2000;
const KEPT_DAYS = 90;
/**
 * How stale a visitor's last seen time gets before a page report writes it again. Operators read
 * it in minutes, and the end of the widget's stream writes the exact time. `last_seen_at` is in an
 * index, so each write makes a new index entry.
 */
const LAST_SEEN_STEP_SECONDS = 60;

/**
 * What a host page sent with `Dinghy.setContext()`: a few unsigned values for operators to read.
 * The widget checks the same limits before it sends.
 */
export const PageContextSchema = z
  .record(
    z.string().min(1).max(40),
    z.union([z.string().max(200), z.number(), z.boolean(), z.null()]),
  )
  .refine((value) => Object.keys(value).length <= 20)
  .openapi("PageContext", { example: { plan: "pro", seats: 4, trial: false } });
export type PageContext = z.infer<typeof PageContextSchema>;
/**
 * Reads a stored value, and one from before a limit changed reads as none. Made once, because
 * zod-openapi keeps every schema that comes from a named one for the life of the process.
 */
export const StoredPageContextSchema = PageContextSchema.nullable().catch(null);

interface PageSeen {
  path: string;
  title: string | null;
  viewedAt: Date;
}

/** One line of at most 200 characters, or null when nothing is left. */
export function pageTitle(title: string | undefined): string | null {
  // Control characters too, as Postgres rejects a NUL in text and jsonb.
  const line =
    title
      ?.replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, PAGE_TITLE_MAX)
      .trim() ?? "";
  return line === "" ? null : line;
}

/**
 * Notes the page a visitor is on: the visitor's last page and time, and a row of their journey.
 * Only a visitor who has chatted gets anything, so a widget report alone stores nothing. Returns
 * false when nothing was stored.
 */
export async function recordPage(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  page: { path: string | null; title: string | null; device: string },
): Promise<boolean> {
  const isVisitor = and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, visitorId));
  // The visitor row's lock makes this take turns with another report and with the delete of the
  // visitor's last conversation, so a delete can never leave a page behind.
  await lockVisitors(tx, workspaceId, [visitorId]);
  const chatted = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.visitorId, visitorId)))
    .limit(1);
  if (chatted.length === 0) return false;
  const seenLately = sql`${visitor.lastSeenAt} > now() - make_interval(secs => ${LAST_SEEN_STEP_SECONDS})`;
  // A report that changes nothing writes nothing.
  await tx
    .update(visitor)
    .set({
      ...(page.path === null ? {} : { lastPage: page.path }),
      lastSeenAt: sql`case when ${seenLately} then ${visitor.lastSeenAt} else now() end`,
      device: page.device,
    })
    .where(
      and(
        isVisitor,
        or(
          sql`not coalesce(${seenLately}, false)`,
          sql`${visitor.device} is distinct from ${page.device}`,
          page.path === null ? undefined : sql`${visitor.lastPage} is distinct from ${page.path}`,
        ),
      ),
    );
  if (page.path === null) return true;
  const path = page.path;
  const ofVisitor = and(eq(pageView.workspaceId, workspaceId), eq(pageView.visitorId, visitorId));
  const [newest] = await tx
    .select({ id: pageView.id, path: pageView.path, title: pageView.title })
    .from(pageView)
    .where(ofVisitor)
    .orderBy(desc(pageView.viewedAt))
    .limit(1);
  if (newest?.path === path) {
    // A single-page app often sets the title after it changes the address.
    if (page.title !== null && page.title !== newest.title) {
      await tx
        .update(pageView)
        .set({ title: page.title })
        .where(and(eq(pageView.workspaceId, workspaceId), eq(pageView.id, newest.id)));
    }
    return true;
  }
  await tx.insert(pageView).values({ workspaceId, visitorId, path, title: page.title });
  await tx.execute(sql`
    DELETE FROM page_view WHERE workspace_id = ${workspaceId} AND id IN (
      SELECT id FROM page_view WHERE workspace_id = ${workspaceId} AND visitor_id = ${visitorId}
      ORDER BY viewed_at DESC OFFSET ${PAGES_KEPT})`);
  return true;
}

/**
 * Replaces what the host page sent with setContext(), or the widget's language, or both. Like a
 * page, it is kept only for a visitor who has chatted, so a page that calls it for every visitor
 * stores nothing. Returns false then.
 */
export async function recordVisitorContext(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  report: { context?: PageContext | undefined; locale?: Locale | undefined },
): Promise<boolean> {
  const { context, locale } = report;
  const updated = await tx
    .update(visitor)
    .set({
      ...(context !== undefined && {
        pageContext: Object.keys(context).length === 0 ? null : context,
      }),
      ...(locale !== undefined && { locale }),
    })
    .where(
      and(
        eq(visitor.workspaceId, workspaceId),
        eq(visitor.id, visitorId),
        sql`exists (select 1 from ${conversation} where ${conversation.workspaceId} = ${workspaceId} and ${conversation.visitorId} = ${visitorId})`,
      ),
    )
    .returning({ id: visitor.id });
  return updated.length > 0;
}

/**
 * Takes the visitor rows' locks, as an update of them would, in ID order so two callers take turns.
 * A caller that also writes the workspace takes these first, as a send and a block do, so the two
 * locks never come in opposite orders. They leave the key alone, so a send that starts a
 * conversation can still check its foreign key.
 */
export async function lockVisitors(tx: Transaction, workspaceId: string, visitorIds: string[]) {
  await tx
    .select({ id: visitor.id })
    .from(visitor)
    .where(and(eq(visitor.workspaceId, workspaceId), inArray(visitor.id, visitorIds)))
    .orderBy(visitor.id)
    .for("no key update");
}

/**
 * The visitors' locks, then the workspace's, in the one order every send takes them. Answers
 * whether bots are paused, which the workspace's lock holds.
 */
export async function lockForSend(tx: Transaction, workspaceId: string, visitorIds: string[]) {
  if (visitorIds.length > 0) await lockVisitors(tx, workspaceId, visitorIds);
  return lockWorkspace(tx, workspaceId);
}

/** A visitor's newest pages, newest first. */
export function visitorPages(
  tx: Transaction,
  workspaceId: string,
  visitorId: string,
  limit = PAGES_SHOWN,
): Promise<PageSeen[]> {
  return tx
    .select({ path: pageView.path, title: pageView.title, viewedAt: pageView.viewedAt })
    .from(pageView)
    .where(and(eq(pageView.workspaceId, workspaceId), eq(pageView.visitorId, visitorId)))
    .orderBy(desc(pageView.viewedAt))
    .limit(limit);
}

/**
 * The journey, and what the page sent, belong to a visitor who chatted. When their last conversation goes, it goes too, so
 * a delete leaves no trace of where they browsed. The caller holds the visitor's lock already, from
 * before the workspace's.
 */
export async function forgetPagesWithoutChat(
  tx: Transaction,
  workspaceId: string,
  visitorIds: string[],
): Promise<void> {
  const ids = sql.join(
    visitorIds.map((id) => sql`${id}`),
    sql`, `,
  );
  await tx.execute(sql`
    DELETE FROM page_view AS p WHERE p.workspace_id = ${workspaceId} AND p.visitor_id IN (${ids})
      AND NOT EXISTS (SELECT 1 FROM conversation AS c
        WHERE c.workspace_id = p.workspace_id AND c.visitor_id = p.visitor_id)`);
  // What the page sent goes with the journey.
  await tx.execute(sql`
    UPDATE visitor AS v SET page_context = NULL WHERE v.workspace_id = ${workspaceId} AND v.id IN (${ids})
      AND v.page_context IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversation AS c
        WHERE c.workspace_id = v.workspace_id AND c.visitor_id = v.id)`);
}

/**
 * Forgets what Dinghy holds about these visitors beside their conversations: their pages, what the
 * page sent, and their outbound messages, with no condition. A block and a contact's delete call it.
 */
export async function forgetVisitor(
  tx: Transaction,
  workspaceId: string,
  visitorIds: string[],
): Promise<void> {
  if (visitorIds.length === 0) return;
  await tx
    .delete(pageView)
    .where(and(eq(pageView.workspaceId, workspaceId), inArray(pageView.visitorId, visitorIds)));
  await tx
    .update(visitor)
    .set({ pageContext: null })
    .where(and(eq(visitor.workspaceId, workspaceId), inArray(visitor.id, visitorIds)));
  await tx
    .delete(outboundMessage)
    .where(
      and(
        eq(outboundMessage.workspaceId, workspaceId),
        inArray(outboundMessage.visitorId, visitorIds),
      ),
    );
}

/** Deletes up to `limit` rows older than 90 days, across workspaces. For the worker. */
export async function prunePageViews(db: Database, limit: number): Promise<number> {
  const result = await db.execute(sql`
    DELETE FROM page_view WHERE (workspace_id, id) IN (
      SELECT workspace_id, id FROM page_view
      WHERE viewed_at < now() - make_interval(days => ${KEPT_DAYS}) LIMIT ${limit})`);
  return result.rowCount ?? 0;
}
