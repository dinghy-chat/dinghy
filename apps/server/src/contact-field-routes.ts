import { createRoute, z } from "@hono/zod-openapi";
import { eq, sql } from "drizzle-orm";
import { PINNED_DETAILS_MAX } from "../../../packages/widget/src/shared.ts";
import { SESSION, SESSION_OR_KEY } from "./api-security.ts";
import type { App } from "./app.ts";
import { contactEvent, visitor, workspace } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import {
  errorAnswer,
  failure,
  jsonAnswer,
  jsonBody,
  KEY_LIMITED,
  MEMBER_ERRORS,
  MEMBER_WRITE_ERRORS,
} from "./errors.ts";
import { PINNED_NAME_MAX } from "./inputs.ts";
import type { Live } from "./live.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { changeWorkspace, lockWorkspace } from "./messages.ts";

// The attribute keys and event names that contacts have, for the Contacts page and the campaign
// editor's suggestions. They come from the contacts seen last, so the read stays small in a
// workspace of any size.

/** How many of the contacts seen last the names come from, and the most names of each kind. */
const RECENT_CONTACTS = 1000;
const NAMES_MAX = 200;

const Named = {
  name: z.string(),
  contacts: z.number().int().openapi({ description: "How many of those contacts have it" }),
};

const ContactFieldsSchema = z
  .object({
    attributes: z.array(
      z.object({
        ...Named,
        lastSeenAt: z.string().openapi({ description: "When one of them was last seen" }),
      }),
    ),
    events: z.array(
      z.object({
        ...Named,
        lastAt: z.string().openapi({ description: "When one of them last did it" }),
      }),
    ),
  })
  .openapi("ContactFields");

const fieldsRoute = createRoute({
  method: "get",
  path: `${WORKSPACE_PREFIX}/{workspaceId}/contact-fields`,
  security: SESSION_OR_KEY,
  summary: "The attribute keys and event names of the contacts seen last",
  description: `It reads the ${RECENT_CONTACTS.toLocaleString("en")} contacts seen last, and leaves out test visitors. Each list is A to Z, with at most ${NAMES_MAX} names.`,
  request: { params: workspaceParams },
  responses: {
    ...KEY_LIMITED,
    200: jsonAnswer("The attributes and events", ContactFieldsSchema),
    ...MEMBER_ERRORS,
  },
});

const PIN_LIMIT = failure(
  "pin_limit",
  `A workspace can pin ${PINNED_DETAILS_MAX} details. Unpin one first.`,
);

const pinRoute = createRoute({
  method: "put",
  path: `${WORKSPACE_PREFIX}/{workspaceId}/pinned-details`,
  security: SESSION,
  summary: `Pin a contact detail by its name, so the whole team sees it first, or unpin it. Any member can, up to ${PINNED_DETAILS_MAX} per workspace`,
  request: {
    params: workspaceParams,
    body: jsonBody(
      z
        .object({ name: z.string().min(1).max(PINNED_NAME_MAX), pinned: z.boolean() })
        .openapi({ example: { name: "plan", pinned: true } }),
    ),
  },
  responses: {
    200: jsonAnswer(
      "The pinned names, in the order they show",
      z.object({ pinnedDetails: z.array(z.string()) }),
    ),
    ...MEMBER_WRITE_ERRORS,
    409: errorAnswer(`pin_limit: the workspace has ${PINNED_DETAILS_MAX} already`),
  },
});

/** Changes one name under the workspace's lock, so 2 teammates who pin at once both keep theirs. */
async function pinDetail(
  tx: Transaction,
  workspaceId: string,
  { name, pinned }: { name: string; pinned: boolean },
) {
  await lockWorkspace(tx, workspaceId);
  const one = eq(workspace.id, workspaceId);
  const [row] = await tx.select({ names: workspace.pinnedDetails }).from(workspace).where(one);
  const names = row?.names ?? [];
  const others = names.filter((other) => other !== name);
  const pinnedDetails = !pinned ? others : names.includes(name) ? names : [...names, name];
  if (pinned && pinnedDetails.length > PINNED_DETAILS_MAX) return PIN_LIMIT;
  await tx.update(workspace).set({ pinnedDetails }).where(one);
  return { pinnedDetails };
}

type Row = {
  kind: "attribute" | "event";
  name: string;
  contacts: number;
  at: Date | string;
};

async function contactFields(db: Database, workspaceId: string) {
  const result = await withWorkspace(db, workspaceId, (tx) =>
    tx.execute<Row>(sql`
      with recent as (
        select ${visitor.id} as id, ${visitor.attributes} as attributes,
          coalesce(${visitor.lastSeenAt}, ${visitor.createdAt}) as seen
        from ${visitor}
        where ${visitor.workspaceId} = ${workspaceId} and not ${visitor.isTest}
        order by coalesce(${visitor.lastSeenAt}, ${visitor.createdAt}) desc
        limit ${RECENT_CONTACTS}
      )
      (select 'attribute' as kind, key as name, count(*)::int as contacts, max(seen) as at
        from recent, jsonb_object_keys(
          case when jsonb_typeof(attributes) = 'object' then attributes else '{}' end
        ) as key
        group by key order by key limit ${NAMES_MAX})
      union all
      (select 'event', e.name, count(*)::int, max(e.last_at)
        from ${contactEvent} as e join recent
          on e.workspace_id = ${workspaceId} and e.visitor_id = recent.id
        group by e.name order by e.name limit ${NAMES_MAX})`),
  );
  const at = (row: Row) => new Date(row.at).toISOString();
  return {
    attributes: result.rows
      .filter((row) => row.kind === "attribute")
      .map((row) => ({ name: row.name, contacts: row.contacts, lastSeenAt: at(row) })),
    events: result.rows
      .filter((row) => row.kind === "event")
      .map((row) => ({ name: row.name, contacts: row.contacts, lastAt: at(row) })),
  };
}

export function registerContactFieldRoutes(
  app: App,
  { db, live }: { db: Database; live: Live },
): void {
  app.openapi(fieldsRoute, async (c) =>
    c.json(await contactFields(db, c.get("memberWorkspaceId")), 200),
  );

  app.openapi(pinRoute, async (c) => {
    const id = c.get("memberWorkspaceId");
    const change = c.req.valid("json");
    const outcome = await changeWorkspace(db, live, id, (tx) => pinDetail(tx, id, change));
    return "error" in outcome ? c.json(outcome, 409) : c.json(outcome, 200);
  });
}
