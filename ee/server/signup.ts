// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNull } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import type { Redis } from "iovalkey";
import type pg from "pg";
import type { Logger } from "pino";
import type { App } from "../../apps/server/src/app.ts";
import { type Auth, signInLink } from "../../apps/server/src/auth.ts";
import {
  lifecycleEmail,
  operator,
  workspace,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import {
  type Database,
  lockLiveOperator,
  type Transaction,
  withWorkspace,
} from "../../apps/server/src/db/tenant.ts";
import { errorAnswer, failure, INVALID, WRONG_ORIGIN } from "../../apps/server/src/errors.ts";
import {
  letter,
  link,
  type Paragraph,
  plainLetterHtml,
  signInMail,
  signupMail,
} from "../../apps/server/src/letter.ts";
import { type Live, OPERATORS } from "../../apps/server/src/live.ts";
import { createLinkLimit, tooManyAttempts } from "../../apps/server/src/login-limit.ts";
import { logSendFailure, type Mailer } from "../../apps/server/src/mailer.ts";
import {
  limitByIp,
  type RateLimit,
  SIGNUP_LINKS,
  tooManyRequests,
} from "../../apps/server/src/rate-limit.ts";
import {
  insertWorkspace,
  type NewWorkspace,
  workspaceKeys,
} from "../../apps/server/src/workspaces.ts";
import { type Discovery, FOLLOW_UPS, NOTE_LIMIT, SOURCES } from "../discovery.ts";
import { CLOUD_CONTACT, PLAN_IDS, type Plan, SIGNUP_SOURCES } from "../plans.ts";
import type { Notify } from "./telegram.ts";
import { startWelcomeChat, type WelcomeSettings } from "./welcome.ts";

/**
 * How cloud signup works. With `payment`, the workspace waits for its first payment.
 * `early` opens signup before the cloud takes payments: the workspace works at once, without its
 * widget, and waits for the cloud to open.
 */
export type SignupMode = "payment" | "early";

/** The admins' notice for a new workspace. Its owner opens Checkout next, even for a free trial. */
function signupTitle(mode: SignupMode, canTry: boolean): string {
  if (mode === "early") return "⏳ New signup, waiting for the cloud to open";
  return canTry
    ? "🆕 New signup, free trial not started yet"
    : "💳 New workspace, waiting for payment";
}

// Plain text. Every string has a key here, so a locale can be added later.
const text = {
  welcomeSubject: (workspace: string) => `${workspace} is ready`,
  // The operator proved this address with their link before they named themselves and the workspace.
  // Only early signup sends it, so it lists only what works before the cloud opens: no widget yet.
  welcomeBody: (workspace: string, url: string): Paragraph[] => [
    `Welcome to Dinghy! Your workspace ${workspace} is set up. Here's what to do next:`,
    "- Invite your team from Settings, under Team.\n" +
      "- Turn on alerts there too, so you hear about new messages.",
    [link("Sign in", url), " any time."],
    `Questions? Write to us at ${CLOUD_CONTACT}.`,
  ],
};

const signupRoute = createRoute({
  method: "post",
  path: "/v1/signup",
  summary: "Send the link that creates an account, or signs in to the one this email has",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            email: z.email().max(254),
            plan: z.enum(PLAN_IDS).optional(),
            signupSource: z.enum(SIGNUP_SOURCES).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description:
        "Check the email: this answer is the same whether or not the email has an account. A new " +
        "email's link creates the account, which adds its workspace next, at " +
        "POST /v1/operator/workspaces. An email with an account gets the sign-in link",
      content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } },
    },
    403: errorAnswer("Another site sent this"),
    429: errorAnswer("Too many attempts"),
    503: errorAnswer("email_unavailable: this server cannot send email"),
  },
});

const discovery = z
  .object({
    source: z.enum(SOURCES),
    detail: z.string().trim().min(1).max(NOTE_LIMIT).optional(),
  })
  .refine(
    ({ source, detail }) => !detail || source === "other" || FOLLOW_UPS[source]?.includes(detail),
    {
      message: "Choose a detail for the selected source.",
    },
  );

const createWorkspaceRoute = createRoute({
  method: "post",
  path: "/v1/operator/workspaces",
  summary: "Name the signed-in operator, and create a cloud workspace that they own",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            name: z.string().trim().min(1).max(100),
            workspaceName: z.string().trim().min(1).max(100),
            signupSource: z.enum(SIGNUP_SOURCES).optional(),
            discovery: discovery.optional(),
            reminderPlan: z.enum(PLAN_IDS).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "A new workspace that waits for payment, or for the cloud to open",
      content: { "application/json": { schema: z.object({ workspaceId: z.string() }) } },
    },
    ...INVALID,
    401: errorAnswer("No valid session"),
    403: errorAnswer("Another site sent this"),
    429: errorAnswer("Too many workspaces or attempts"),
  },
});

/** How many workspaces one operator can create in a day, so a script cannot make many. */
const WORKSPACES_PER_DAY = 5;
const REMINDER_DELAY_MS = 24 * 60 * 60_000;

/**
 * A new cloud workspace and its owner, in the caller's transaction, with its welcome chat when the
 * settings name one. True when the welcome chat started.
 *
 * The workspace starts active, because a message only goes in a workspace that takes messages, and
 * turns inactive before the commit: early, it waits for the cloud, and otherwise for its payment.
 */
async function insertSignupWorkspace(
  tx: Transaction,
  keys: NewWorkspace,
  names: { workspace: string; owner: string },
  operatorId: string,
  mode: SignupMode,
  welcome: WelcomeSettings | undefined,
  signupSource: string | undefined,
  answer: Discovery | undefined,
): Promise<boolean> {
  await insertWorkspace(tx, keys, names.workspace, []);
  await tx.insert(workspaceMember).values({ workspaceId: keys.id, operatorId, role: "owner" });
  const started =
    welcome !== undefined &&
    (await startWelcomeChat(tx, welcome, {
      workspaceId: keys.id,
      workspaceName: names.workspace,
      ownerName: names.owner,
    }));
  await tx
    .update(workspace)
    .set({
      active: false,
      signupSource,
      reportedSource: answer?.source,
      sourceDetail: answer?.detail,
      ...(mode === "early" && { waitingSince: new Date() }),
    })
    .where(eq(workspace.id, keys.id));
  return started;
}

interface SignupOptions {
  now?: (() => Date) | undefined;
  auth: Auth;
  db: Database;
  live: Live;
  logger: Logger;
  mailer: Mailer | undefined;
  mode: SignupMode;
  /** Tells the cloud's admins about each new workspace. */
  notify: Notify | undefined;
  rateLimit: RateLimit;
  valkey: Redis | null;
  welcome: WelcomeSettings | undefined;
}

/**
 * Cloud signup, in two steps: the account, then its first workspace. Call this only on a server
 * with billing on, or with early signup on, and after the operator routes, which check the session.
 */
export function registerSignup(
  app: App,
  {
    auth,
    db,
    live,
    logger,
    mailer,
    mode,
    now = () => new Date(),
    notify,
    rateLimit,
    valkey,
    welcome: welcomeChat,
  }: SignupOptions,
) {
  const publicUrl = String(auth.options.baseURL);
  const publicOrigin = new URL(publicUrl).origin;
  const links = createLinkLimit(valkey, logger);

  /** At most once, after the commit. A mail failure never fails the signup. */
  const welcome = (to: string, name: string, workspace: string) => {
    if (mailer === undefined) {
      logger.info("this server has no SMTP, so a welcome email was not sent");
      return;
    }
    const paragraphs = text.welcomeBody(workspace, publicUrl);
    mailer
      .send(to, text.welcomeSubject(workspace), letter(paragraphs, name), {
        html: plainLetterHtml(paragraphs, { name }),
      })
      .catch((err: unknown) => logger.warn({ err }, "a welcome email was not sent"));
  };

  /**
   * A new email gets the signup link. One with an account gets the sign-in page's own link, which
   * opens its inbox, so signing up again is the same as signing in.
   */
  const sendLink = async (sender: Mailer, email: string, plan?: Plan, source?: string) => {
    const [known] = await db
      .select({ proven: operator.emailProven })
      .from(operator)
      .where(eq(operator.email, email));
    // An account that never opened its link, from before links, counts as new: it proves itself.
    const taken = known?.proven === true;
    const url = await signInLink(auth, email, taken ? "sign-in" : "signup", "email");
    const link = new URL(url);
    if (!taken && plan !== undefined) link.searchParams.set("plan", plan);
    if (!taken && source) link.searchParams.set("from", source);
    const mail = taken ? signInMail(url) : signupMail(link.href);
    await sender.send(email, mail.subject, mail.body, { html: mail.html });
  };

  const { name, max, seconds } = SIGNUP_LINKS;
  app.use("/v1/signup", limitByIp(rateLimit, name, max, seconds));
  app.use("/v1/signup", bodyLimit({ maxSize: 8 * 1024 }));

  app.openapi(signupRoute, async (c) => {
    if (c.req.header("origin") !== publicOrigin) return c.json(WRONG_ORIGIN, 403);
    if (mailer === undefined) {
      return c.json(failure("email_unavailable", "This server cannot send email."), 503);
    }
    const email = c.req.valid("json").email.toLowerCase();
    if (!(await links.attempt(email, c.get("clientIp")))) return tooManyAttempts(c, links);
    // After the answer, so its timing never tells whether the email has an account.
    sendLink(mailer, email, c.req.valid("json").plan, c.req.valid("json").signupSource).catch(
      (err: unknown) => {
        logSendFailure(logger, err, "could not send a signup link");
      },
    );
    return c.json({ ok: true as const }, 200);
  });

  // The operator routes already check the session and the origin.
  app.use("/v1/operator/workspaces", limitByIp(rateLimit, "new-workspace", 10, 3600));

  app.openapi(createWorkspaceRoute, async (c) => {
    const body = c.req.valid("json");
    const operatorId = c.get("operatorId");
    const wait = await rateLimit.hit(
      "new-workspace-operator",
      operatorId,
      WORKSPACES_PER_DAY,
      86_400,
    );
    if (wait !== null) return tooManyRequests(c, wait);
    const keys = workspaceKeys();
    const created = await withWorkspace(db, keys.id, async (tx) => {
      // Two tabs may both submit the first form. Only the first workspace gets the answer.
      const { hasCreatedWorkspace } = await lockLiveOperator(tx, operatorId);
      if (!hasCreatedWorkspace && !body.discovery) return null;
      const [account] = await tx
        .update(operator)
        .set({ name: body.name, hasCreatedWorkspace: true })
        .where(eq(operator.id, operatorId))
        .returning({ trialClosedAt: operator.trialClosedAt });
      const canTry = account?.trialClosedAt === null;
      const names = { workspace: body.workspaceName, owner: body.name };
      const started = await insertSignupWorkspace(
        tx,
        keys,
        names,
        operatorId,
        mode,
        welcomeChat,
        body.signupSource,
        hasCreatedWorkspace ? undefined : body.discovery,
      );
      if (mode === "payment" && body.reminderPlan !== undefined) {
        const created = now();
        await tx.insert(lifecycleEmail).values({
          kind: "checkout",
          workspaceId: keys.id,
          targetId: operatorId,
          plan: body.reminderPlan,
          occurrenceAt: created,
          dueAt: new Date(created.getTime() + REMINDER_DELAY_MS),
        });
      }
      if (mode !== "early") return { welcomed: false, chatStarted: started, canTry };
      // An account gets the welcome once: deleting a workspace, or two requests at once, cannot
      // send it again, because only one update finds the column still empty.
      const marked = await tx
        .update(operator)
        .set({ welcomedAt: new Date() })
        .where(and(eq(operator.id, operatorId), isNull(operator.welcomedAt)))
        .returning({ id: operator.id });
      return { welcomed: marked.length > 0, chatStarted: started, canTry };
    });
    if (!created) return c.json(failure("invalid_request", "Choose how you found Dinghy."), 400);
    const { welcomed, chatStarted, canTry } = created;
    if (welcomed) welcome(c.get("operatorEmail"), body.name, body.workspaceName);
    // At most once, after the commit, out of the request's way.
    void notify?.("signups", {
      title: signupTitle(mode, canTry),
      fields: [
        ["Workspace", { id: keys.id, name: body.workspaceName }],
        ["Owner", c.get("operatorEmail")],
      ],
    });
    if (welcomeChat !== undefined) {
      if (chatStarted) live.wake(welcomeChat.workspaceId, OPERATORS);
      else
        logger.warn(
          "no welcome chat: its operator left Dinghy's workspace, or it takes no messages",
        );
    }
    return c.json({ workspaceId: keys.id }, 200);
  });
}

/** A spreadsheet runs a cell that starts with one of these, so it gets a quote in front. */
const FORMULA = /^[=+\-@\t\r]/;

function csvField(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * The owners of the workspaces that wait for the cloud, as CSV, oldest first. It reads across
 * workspaces, so it runs with the admin login, as `chat signups`.
 */
export async function signupsCsv(admin: pg.ClientBase): Promise<string> {
  const result = await admin.query<{
    email: string;
    name: string;
    workspace: string;
    signed_up_at: Date;
  }>(
    `SELECT o.email, o.name, w.name AS workspace, w.waiting_since AS signed_up_at
     FROM workspace AS w
     JOIN workspace_member AS m
       ON m.workspace_id = w.id AND m.role = 'owner' AND m.removed_at IS NULL
     JOIN operator AS o ON o.id = m.operator_id
     WHERE w.waiting_since IS NOT NULL AND w.deleted_at IS NULL
     ORDER BY w.waiting_since, o.email`,
  );
  const lines = [
    "email,name,workspace,signed_up_at",
    ...result.rows.map((row) =>
      [row.email, row.name, row.workspace, row.signed_up_at.toISOString()].map(csvField).join(","),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

/** What `chat free` did, or why it did nothing. */
export type FreeResult = "freed" | "missing" | "subscribed";

/**
 * Turns on a cloud workspace that never pays, such as Dinghy's own or Shipmail's. An active
 * workspace with no subscription has full service, and the lifecycle worker never touches it, since
 * the worker acts only on subscriptions. A workspace with a subscription is refused, because Stripe
 * would keep billing it.
 */
export async function freeWorkspace(
  admin: pg.ClientBase,
  workspaceId: string,
): Promise<FreeResult> {
  await admin.query("BEGIN");
  try {
    // The lock first, and the subscription check in its own statement, so it sees a checkout's
    // row that committed while this waited. Checkout inserts that row under the same lock.
    const found = await admin.query(
      "SELECT 1 FROM workspace WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE",
      [workspaceId],
    );
    const subscribed = await admin.query("SELECT 1 FROM subscription WHERE workspace_id = $1", [
      workspaceId,
    ]);
    const result: FreeResult =
      found.rowCount === 0 ? "missing" : subscribed.rowCount !== 0 ? "subscribed" : "freed";
    if (result !== "freed") {
      await admin.query("ROLLBACK");
      return result;
    }
    // The billing event in the same commit, so an open inbox finds the change from its cursor.
    await admin.query(
      `WITH freed AS (
         UPDATE workspace SET active = true, waiting_since = NULL, event_seq = event_seq + 1
         WHERE id = $1 RETURNING event_seq
       )
       INSERT INTO event (workspace_id, seq, kind) SELECT $1, event_seq, 'billing.changed' FROM freed`,
      [workspaceId],
    );
    await admin.query("COMMIT");
    return "freed";
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  }
}
