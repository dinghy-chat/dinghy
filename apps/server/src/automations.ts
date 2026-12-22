import { createRoute, z } from "@hono/zod-openapi";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { matchesPattern } from "../../../packages/widget/src/page-pattern.ts";
import { PAGE_LABELS_MAX, WAIT_ALERT_MINUTES } from "../../../packages/widget/src/shared.ts";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { createCache } from "./cache.ts";
import { PagePattern } from "./campaign-schemas.ts";
import { automation, conversation, label, type PageLabel, workspaceMember } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { FORBIDDEN, jsonAnswer, jsonBody, MEMBER_ERRORS, ROLE_WRITE_ERRORS } from "./errors.ts";
import { setLabel } from "./labels.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { assignConversation } from "./messages.ts";
import type { Presence } from "./presence.ts";
import { allowed } from "./team.ts";
import { MINUTE_MS } from "./time.ts";

const PATH = `${WORKSPACE_PREFIX}/{workspaceId}/automations`;

export const AutomationsSchema = z
  .object({
    assignInTurn: z.boolean().openapi({
      description:
        "A new chat goes to a member who is online, the one whose last turn is the oldest. It stays unassigned while nobody is online",
    }),
    waitAlertMinutes: z.literal(WAIT_ALERT_MINUTES).nullable().openapi({
      description:
        "Alert the team when a visitor waits this many minutes for a reply. Null turns it off",
    }),
    pageLabels: z
      .array(z.object({ page: PagePattern, labelId: z.uuid() }))
      .max(PAGE_LABELS_MAX)
      .openapi({ description: "The labels a new chat gets, by the page it starts on" }),
  })
  .openapi("Automations");
type Automations = z.infer<typeof AutomationsSchema>;

const OFF: Automations = { assignInTurn: false, waitAlertMinutes: null, pageLabels: [] };

const getRoute = createRoute({
  method: "get",
  path: PATH,
  security: SESSION,
  summary: "Get what the workspace does with a new chat by itself. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("The automations", AutomationsSchema),
    ...MEMBER_ERRORS,
    403: ROLE_WRITE_ERRORS[403],
  },
});

const putRoute = createRoute({
  method: "put",
  path: PATH,
  security: SESSION,
  summary:
    "Replace what the workspace does with a new chat by itself. Owners and admins only. A label that does not exist is left out",
  request: { params: workspaceParams, body: jsonBody(AutomationsSchema) },
  responses: { 200: jsonAnswer("The automations", AutomationsSchema), ...ROLE_WRITE_ERRORS },
});

/** Run it in the workspace's context. */
export async function readAutomations(tx: Transaction, workspaceId: string): Promise<Automations> {
  const [row] = await tx
    .select({
      assignInTurn: automation.assignInTurn,
      waitAlertMinutes: automation.waitAlertMinutes,
      pageLabels: automation.pageLabels,
    })
    .from(automation)
    .where(eq(automation.workspaceId, workspaceId));
  return row ?? OFF;
}

/** Saves them, making the row on the first save, and answers what was kept. */
export async function saveAutomations(
  tx: Transaction,
  workspaceId: string,
  input: Automations,
): Promise<Automations> {
  const ids = input.pageLabels.map((one) => one.labelId);
  const known =
    ids.length === 0
      ? []
      : await tx
          .select({ id: label.id })
          .from(label)
          .where(and(eq(label.workspaceId, workspaceId), inArray(label.id, ids)));
  const kept = new Set(known.map((one) => one.id));
  const saved = { ...input, pageLabels: input.pageLabels.filter((one) => kept.has(one.labelId)) };
  await tx
    .insert(automation)
    .values({ workspaceId, ...saved })
    .onConflictDoUpdate({
      target: automation.workspaceId,
      set: {
        ...saved,
        // A chat that waited while the alert was off sends none once it is on.
        waitAlertSince: sql`case when ${automation.waitAlertMinutes} is null
          then now() else ${automation.waitAlertSince} end`,
      },
    });
  return saved;
}

/** How long a process keeps whether a workspace assigns in turn. A save forgets it in its process. */
const TURNS_CACHE_MS = MINUTE_MS;
const TURNS_CACHE_MAX = 10_000;
const assignsInTurn = createCache<boolean>(TURNS_CACHE_MS, TURNS_CACHE_MAX);

/** Who can take a new chat now: the members online, or nobody when the workspace takes no turns. */
export type WhoCanTake = (workspaceId: string) => Promise<string[]>;

/**
 * Reads who is online before the message's transaction, because that transaction holds the
 * workspace's lock and must not wait for Valkey.
 */
export const createWhoCanTake =
  (db: Database, presence: Pick<Presence, "online">): WhoCanTake =>
  async (workspaceId) => {
    const isOn = await assignsInTurn(workspaceId, async () => {
      const { assignInTurn } = await withWorkspace(db, workspaceId, (tx) =>
        readAutomations(tx, workspaceId),
      );
      return assignInTurn;
    });
    return isOn ? ((await presence.online(workspaceId)) ?? []) : [];
  };

/**
 * Gives the conversation to the member among these whose last turn is the oldest. One that already
 * has someone, as an answer to a campaign sent as a member does, keeps them.
 */
async function assignNext(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  online: string[],
): Promise<void> {
  const [current] = await tx
    .select({ assignee: conversation.assigneeOperatorId })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  if (current === undefined || current.assignee !== null) return;
  const [next] = await tx
    .select({ operatorId: workspaceMember.operatorId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        inArray(workspaceMember.operatorId, online),
        isNull(workspaceMember.removedAt),
      ),
    )
    .orderBy(sql`${workspaceMember.lastTurnAt} asc nulls first`, asc(workspaceMember.createdAt))
    .limit(1);
  if (next === undefined) return;
  await tx
    .update(workspaceMember)
    .set({ lastTurnAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(workspaceMember.operatorId, next.operatorId),
      ),
    );
  await assignConversation(tx, workspaceId, conversationId, next.operatorId);
}

/** The labels of the patterns that this page, an origin and a path, matches. */
export function labelsFor(pageLabels: PageLabel[], page: string): string[] {
  const { pathname, search, href } = new URL(page);
  const matched = pageLabels.filter((one) => matchesPattern(one.page, { pathname, search, href }));
  return [...new Set(matched.map((one) => one.labelId))];
}

/**
 * What the workspace does by itself with a chat that a visitor just started, in the transaction of
 * its first message, so the message's alerts already go to the person it was assigned to. The
 * caller holds the workspace's lock, so two new chats at once take turns.
 */
export async function runAutomations(
  tx: Transaction,
  workspaceId: string,
  started: { conversationId: string; page: string | null },
  online: string[],
): Promise<void> {
  const { conversationId, page } = started;
  const { assignInTurn, pageLabels } = await readAutomations(tx, workspaceId);
  if (page !== null) {
    for (const labelId of labelsFor(pageLabels, page)) {
      await setLabel(tx, workspaceId, { conversationId, labelId, added: true });
    }
  }
  if (assignInTurn && online.length > 0) {
    await assignNext(tx, workspaceId, conversationId, online);
  }
}

export function registerAutomationRoutes(app: App, db: Database): void {
  app.openapi(getRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    return c.json(await withWorkspace(db, id, (tx) => readAutomations(tx, id)), 200);
  });

  app.openapi(putRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const input = c.req.valid("json");
    const saved = await withWorkspace(db, id, (tx) => saveAutomations(tx, id, input));
    assignsInTurn.clear();
    return c.json(saved, 200);
  });
}
