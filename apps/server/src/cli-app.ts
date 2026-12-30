// The `chat` commands that use the app's own code: accounts, workspaces, exports and the cloud.
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Redis } from "iovalkey";
import pg from "pg";
import { pino } from "pino";
import { generateVAPIDKeys } from "web-push";
import { z } from "zod";
import { freeWorkspace, seatsTaken, signupsCsv, workspacePlan } from "../../../ee/server/index.ts";
import { audit } from "./audit.ts";
import { type Auth, createAuth, LINK_MINUTES, signInLink } from "./auth.ts";
import { generateBackupKeys } from "./backup.ts";
import { type AdminSettings, adminSettings, BACKUP_KEY_SETTING } from "./cli-database.ts";
import { USAGE } from "./cli-usage.ts";
import { type Config, loadConfig, smtpFromConfig, telemetryLocked } from "./config.ts";
import { roleUrl } from "./db/migrate.ts";
import * as schema from "./db/schema.ts";
import { type Database, enterWorkspace, lockAccount, withWorkspace } from "./db/tenant.ts";
import { demoCommand } from "./demo-command.ts";
import { safeErrorFields } from "./errors.ts";
import { normalizeOrigin } from "./identity.ts";
import { type SetupAnswers, widgetSnippet, writePushKeys } from "./install.ts";
import { testMail, twoFactorOffMail } from "./letter.ts";
import { createSignals } from "./live.ts";
import { createMailer } from "./mailer.ts";
import { allowEmails } from "./sender-events.ts";
import { type ObjectStore, storeFromConfig } from "./storage.ts";
import { setSuspended, signalSuspension } from "./suspension.ts";
import { exportArchive, ImportError, importArchive } from "./transfer.ts";
import { removeTwoFactor } from "./two-factor-removal.ts";
import { createWorkspace, insertWorkspace, workspaceKeys, workspacesTable } from "./workspaces.ts";

const LINK_MEMBERS = "--link-members";
/** What an owner types on the server, where `chat` alone does not exist. */
const SIGN_IN_LINK_COMMAND = "docker compose exec app chat sign-in-link";

/** How a link is shown: it works once and soon, so the command to make another comes with it. */
function printLink(url: string, email: string): void {
  console.log(`Sign in with this link. It works once, for the next ${LINK_MINUTES} minutes:`);
  console.log(url);
  console.log(`For a new one, run: ${SIGN_IN_LINK_COMMAND} ${email}`);
}

/** The commands that run with the admin's settings, in the migrate service. */
export async function adminCommand(
  command: "signups" | "workspaces" | "suspend" | "unsuspend" | "allow-emails" | "free" | "demo",
  args: string[],
): Promise<number> {
  const admin = await adminSettings();
  if (admin === null) return 2;
  switch (command) {
    case "signups":
      process.stdout.write(await admin.withOwner(signupsCsv));
      return 0;
    case "workspaces":
      process.stdout.write(await admin.withOwner(workspacesTable));
      return 0;
    case "suspend":
    case "unsuspend":
      return suspendCommand(admin, args, command === "suspend");
    case "allow-emails":
      return allowEmailsCommand(admin, args);
    case "free":
      return freeCommand(admin, args);
    case "demo":
      return demoCliCommand(admin, args);
  }
}

async function suspendCommand(
  { withOwner, appSecrets }: AdminSettings,
  args: string[],
  suspend: boolean,
): Promise<number> {
  const [workspaceId, ...words] = args;
  if (workspaceId === undefined || !z.uuid().safeParse(workspaceId).success) {
    console.error(USAGE);
    return 2;
  }
  const reason = words.join(" ").trim() || null;
  const found = await withOwner((client) =>
    setSuspended(client, workspaceId, suspend, suspend ? reason : null),
  );
  if (!found) {
    console.error(`No workspace has the ID ${workspaceId}.`);
    return 1;
  }
  // The migrate service reads the app's Valkey login from the app's secrets, which hold its password.
  const valkeyUrl =
    process.env.VALKEY_URL ||
    (appSecrets === undefined
      ? undefined
      : await readFile(join(appSecrets, "valkey_url"), "utf8").then(
          (url) => url.trim(),
          () => undefined,
        ));
  if (valkeyUrl) {
    const publisher = new Redis(valkeyUrl, {
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    publisher.on("error", () => {});
    const logger = pino({ level: "silent" });
    signalSuspension(createSignals(publisher, logger), workspaceId, suspend);
    // The publishes are queued on the connection, so quit sends them before it closes.
    await publisher.quit().catch(() => undefined);
  }
  console.log(
    suspend
      ? valkeyUrl
        ? `Suspended ${workspaceId}. Its open chats may take up to 15 minutes to close.`
        : `Suspended ${workspaceId}. Without VALKEY_URL, its open chats close within 15 minutes.`
      : `Lifted the suspension of ${workspaceId}.`,
  );
  return 0;
}

async function allowEmailsCommand({ withOwner }: AdminSettings, args: string[]): Promise<number> {
  const [workspaceId] = args;
  if (workspaceId === undefined || args.length > 1 || !z.uuid().safeParse(workspaceId).success) {
    console.error(USAGE);
    return 2;
  }
  if (!(await withOwner((client) => allowEmails(client, workspaceId)))) {
    console.error(`No workspace has the ID ${workspaceId}.`);
    return 1;
  }
  console.log(`Lifted the email limits of ${workspaceId}.`);
  return 0;
}

async function freeCommand({ withOwner }: AdminSettings, args: string[]): Promise<number> {
  const [workspaceId] = args;
  if (workspaceId === undefined || args.length > 1 || !z.uuid().safeParse(workspaceId).success) {
    console.error(USAGE);
    return 2;
  }
  const result = await withOwner((client) => freeWorkspace(client, workspaceId));
  if (result === "missing") {
    console.error(`No workspace has the ID ${workspaceId}.`);
    return 1;
  }
  if (result === "subscribed") {
    console.error(`${workspaceId} has a Stripe subscription, so it stays as it is.`);
    return 1;
  }
  console.log(`${workspaceId} is on, for free.`);
  return 0;
}

/** Runs as the app's role, so row-level security keeps every write in the one workspace. */
async function demoCliCommand(
  { adminUrl, passwords }: AdminSettings,
  args: string[],
): Promise<number> {
  const [workspaceId, ...extra] = args.filter((arg) => arg !== "--yes");
  if (workspaceId === undefined || extra.length > 0 || !z.uuid().safeParse(workspaceId).success) {
    console.error(USAGE);
    return 2;
  }
  const pool = new pg.Pool({ connectionString: roleUrl(adminUrl, "app", passwords.app), max: 2 });
  try {
    return await demoCommand(drizzle(pool, { schema }), workspaceId, {
      write: args.includes("--yes"),
      freeSeats: async (tx, id) =>
        Math.max(0, (await workspacePlan(tx, id)).operators - (await seatsTaken(tx, id))),
    });
  } finally {
    await pool.end();
  }
}

/**
 * Reads `--name value` and `--name=value` flags. An unknown flag, or one with no value, prints why
 * and returns null, so `--name --email a@b.c` cannot set the name to `--email`.
 */
function readFlags<const Name extends string>(
  args: string[],
  names: readonly Name[],
): Partial<Record<Name, string>> | null {
  try {
    const { values } = parseArgs({
      args,
      allowPositionals: true,
      options: Object.fromEntries(names.map((name) => [name, { type: "string" as const }])),
    });
    return values as Partial<Record<Name, string>>;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** The origin of the website someone typed. `example.com` means https, and a path is dropped. */
function websiteOrigin(typed: string): string | null {
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (url === null) return null;
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return normalizeOrigin(url.href);
}

/** The flags, and a question for each one left out when someone is at a terminal. */
async function readSetupAnswers(args: string[], locked: boolean): Promise<SetupAnswers | null> {
  const flags = readFlags(args, ["email", "name", "workspace", "origin", "telemetry"]);
  if (flags === null) return null;
  const ask = async (name: keyof typeof flags, question: string): Promise<string | null> => {
    const given = flags[name];
    if (given !== undefined) return given.trim();
    if (!process.stdin.isTTY) {
      console.error(`Pass --${name}, because this has no terminal to ask at.`);
      return null;
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await prompt.question(`${question} `)).trim();
    prompt.close();
    return answer;
  };
  const email = await ask("email", "Your email:");
  if (email === null) return null;
  const name = await ask("name", "Your name:");
  if (name === null) return null;
  const workspace = await ask("workspace", "Your company or product name:");
  if (workspace === null) return null;
  const website = await ask("origin", "Your website's address, such as https://www.example.com:");
  if (website === null) return null;
  const Name = z.string().min(1).max(200);
  const origin = websiteOrigin(website);
  const wrong = [
    !z.email().safeParse(email).success && `The email is not valid: ${email}`,
    !Name.safeParse(name).success && "Your name needs 1 to 200 characters.",
    !Name.safeParse(workspace).success && "Your company's name needs 1 to 200 characters.",
    origin === null && `The website's address is not valid: ${website}`,
  ].filter((problem) => problem !== false);
  if (origin === null || wrong.length > 0) {
    console.error(["Nothing was created.", ...wrong].join("\n"));
    return null;
  }
  if (flags.telemetry !== undefined && flags.telemetry !== "off" && flags.telemetry !== "on") {
    console.error("Choose --telemetry on or --telemetry off.");
    return null;
  }
  let share = !locked && flags.telemetry !== "off";
  if (share) {
    console.log(
      "New installs send Dinghy a daily report with a random installation ID, version, usage ranges and feature flags. No chat content. Use --telemetry off to skip it.",
    );
    if (process.stdin.isTTY && flags.telemetry === undefined) {
      const answer = await ask("telemetry", "Share daily usage reports? [Y/n]");
      share = answer === "" || /^y(es)?$/i.test(answer ?? "");
    }
  }
  return { email, name, workspace, origin, share };
}

async function transfer(
  db: Database,
  store: ObjectStore,
  command: "export" | "import",
  args: string[],
): Promise<number> {
  if (command === "export") {
    const [workspaceId, file] = args;
    if (workspaceId === undefined || file === undefined) {
      console.error(USAGE);
      return 2;
    }
    // A partial name, so a failure cannot leave something that looks like a whole export.
    const partial = `${file}.partial`;
    try {
      await pipeline(
        Readable.from(exportArchive(db, store, workspaceId)),
        createWriteStream(partial, { mode: 0o600 }),
      );
      await rename(partial, file);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    console.log(`Wrote ${file}. It holds personal data, so keep it private.`);
    return 0;
  }
  const linkMembers = args.includes(LINK_MEMBERS);
  const [file] = args.filter((arg) => arg !== LINK_MEMBERS);
  if (file === undefined) {
    console.error(USAGE);
    return 2;
  }
  try {
    const result = await importArchive(db, store, () => createReadStream(file), {
      linkMembers,
    });
    console.log(
      `Imported ${result.name} (${result.workspaceId}): ${result.conversations} conversations, ${result.messages} messages, ${result.uploads} images and files.`,
    );
    if (result.missingUploads > 0) {
      console.log(
        `${result.missingUploads} images and files were deleted during the export, so they are gone.`,
      );
    }
    console.log("It has a new signing secret. An owner can copy it from Settings.");
    console.log("Email alerts are off. Each member can turn them on in Settings.");
    if (result.newOperators.length > 0) {
      console.log(
        `These operators are new here. They sign in with a link sent to their email, or, with no mail server, one from ${SIGN_IN_LINK_COMMAND} <email>: ${result.newOperators.join(", ")}`,
      );
    }
    return 0;
  } catch (error) {
    if (error instanceof ImportError) {
      console.error(`Nothing was imported. ${error.message}`);
      return 1;
    }
    if ((error as { code?: unknown }).code === "ENOENT") {
      console.error(`Nothing was imported. There is no file at ${file}.`);
      return 1;
    }
    if ((error as { code?: unknown }).code === "EACCES") {
      console.error(`Nothing was imported. This user cannot read ${file}.`);
      return 1;
    }
    throw error;
  }
}

/** The first operator and workspace of a new server, with the keys shown only now. */
async function setupCommand(
  db: Database,
  auth: Auth,
  config: Config,
  args: string[],
): Promise<number> {
  const existing = await db.select({ id: schema.operator.id }).from(schema.operator).limit(1);
  if (existing.length > 0) {
    console.error(
      `This server is already set up. Sign in, or run ${SIGN_IN_LINK_COMMAND} <email>.`,
    );
    return 1;
  }
  const answers = await readSetupAnswers(args, telemetryLocked(config));
  if (answers === null) return 2;
  const email = answers.email.toLowerCase();
  const created = workspaceKeys();
  // One transaction, so a failure leaves no workspace without its owner.
  await db.transaction(async (tx) => {
    await enterWorkspace(tx, created.id);
    await insertWorkspace(tx, created, answers.workspace, [answers.origin]);
    await tx.execute(sql`insert into telemetry (workspace_id, enabled)
      values (${created.id}, ${answers.share}) on conflict do nothing`);
    const [user] = await tx
      .insert(schema.operator)
      .values({ email, name: answers.name, emailVerified: true })
      .returning({ id: schema.operator.id });
    if (user === undefined) throw new Error("The operator insert returned no row");
    await tx
      .insert(schema.workspaceMember)
      .values({ workspaceId: created.id, operatorId: user.id, role: "owner" });
  });
  console.log(
    `Daily usage reports: ${answers.share ? "on" : "off"}. Review or change this in Settings > Workspace.`,
  );
  console.log(`\nYour email: ${email}`);
  printLink(await signInLink(auth, email), email);
  console.log(`Workspace ID: ${created.id}`);
  console.log(`\nPut this on your site, before the closing body tag:`);
  console.log(widgetSnippet(config.PUBLIC_URL, created.publicKey));
  console.log(
    `The chat works on ${answers.origin}. Add any other address, with or without www, in Settings > Install.`,
  );
  const backupKeys = generateBackupKeys();
  // The app's role can add the first key and never replace one. Only chat backup-key, with the
  // administrator's connection, does.
  const [saved] = await db
    .insert(schema.instanceSetting)
    .values({ key: BACKUP_KEY_SETTING, value: backupKeys.publicKey })
    .onConflictDoNothing()
    .returning({ key: schema.instanceSetting.key });
  if (saved === undefined) {
    console.log(
      "\nThis server has a backup key already, so its private key still opens the backups.",
    );
  } else {
    console.log(`\nBackup private key, shown only now: ${backupKeys.privateKey}`);
    console.log(
      "Keep it away from this server. It opens the encrypted remote backups, and nothing else can.",
    );
  }
  console.log(
    "A backup on this disk does not survive the loss of this disk. See docs/self-hosting.md.",
  );
  const secrets = process.env.DINGHY_SECRETS_DIR;
  if (secrets !== undefined && config.VAPID_PUBLIC_KEY === undefined) {
    await writePushKeys(secrets, generateVAPIDKeys(), `mailto:${email}`);
    console.log("\nRestart to turn on web push: docker compose restart app");
  }
  if (smtpFromConfig(config) === undefined) {
    console.log(
      "\nThis server has no mail server, so a visitor who left the page does not learn about a reply. Set SMTP_URL and MAIL_FROM to send email.",
    );
  }
  return 0;
}

/** A link for an operator, for a server with no mail server or an operator past the limit. */
async function signInLinkCommand(db: Database, auth: Auth, email: string): Promise<number> {
  const [found] = await db
    .select({ id: schema.operator.id })
    .from(schema.operator)
    .where(eq(schema.operator.email, email.toLowerCase()));
  // A link for an unknown email would create an account when opened.
  if (found === undefined) {
    console.error(`No operator has the email ${email}.`);
    return 1;
  }
  printLink(await signInLink(auth, email), email.toLowerCase());
  return 0;
}

/**
 * Turns off an operator's two-step sign-in, with an audit line that names the account, and tells
 * the account by email when the server has a mail server.
 */
async function twoFactorResetCommand(db: Database, config: Config, email: string): Promise<number> {
  const [found] = await db
    .select({ id: schema.operator.id, email: schema.operator.email })
    .from(schema.operator)
    .where(eq(schema.operator.email, email.toLowerCase()));
  if (found === undefined) {
    console.error(`No operator has the email ${email}.`);
    return 1;
  }
  const removed = await db.transaction(async (tx) => {
    await lockAccount(tx, found.id);
    return removeTwoFactor(tx, found.id);
  });
  if (!removed) {
    console.error(`Two-step sign-in is off for ${email}. Nothing changed.`);
    return 1;
  }
  audit(pino(), "two_factor.reset", { operatorId: found.id, by: "cli" });
  console.log(`Two-step sign-in is off for ${email}, and their sessions ended.`);
  const smtp = smtpFromConfig(config);
  if (smtp !== undefined) {
    const mail = twoFactorOffMail("admin");
    try {
      await createMailer(smtp.url, smtp.from, { pool: false }).send(
        found.email,
        mail.subject,
        mail.body,
        { html: mail.html },
      );
    } catch (err) {
      console.error("The email that tells the operator could not be sent:", safeErrorFields(err));
    }
  }
  return 0;
}

/** For development: an operator, and optionally a workspace that it owns. */
async function createOperatorCommand(
  db: Database,
  auth: Auth,
  args: string[],
  email: string,
  name: string,
): Promise<number> {
  const flags = readFlags(args, ["workspace", "origin"]);
  if (flags === null) return 2;
  const [user] = await db
    .insert(schema.operator)
    .values({ email: email.toLowerCase(), name, emailVerified: true })
    .returning({ id: schema.operator.id });
  if (user === undefined) throw new Error("The operator insert returned no row");
  console.log(`Created the operator ${email}.`);
  if (flags.workspace !== undefined) {
    const created = await createWorkspace(
      db,
      flags.workspace,
      flags.origin === undefined ? [] : [flags.origin],
    );
    await withWorkspace(db, created.id, (tx) =>
      tx
        .insert(schema.workspaceMember)
        .values({ workspaceId: created.id, operatorId: user.id, role: "owner" }),
    );
    console.log(`Workspace ID: ${created.id}`);
    console.log(`Workspace public key: ${created.publicKey}`);
  }
  printLink(await signInLink(auth, email), email.toLowerCase());
  return 0;
}

/** Sends one email, so that wrong mail settings show at once and not when a visitor waits for a reply. */
export async function testEmailCommand([to]: string[]): Promise<number> {
  if (to === undefined) {
    console.error(USAGE);
    return 2;
  }
  try {
    const smtp = smtpFromConfig(loadConfig(process.env));
    if (smtp === undefined) {
      console.error("This server has no mail server. Set SMTP_URL and MAIL_FROM in .env.");
      return 2;
    }
    const { subject, body, html } = testMail();
    await createMailer(smtp.url, smtp.from, { pool: false }).send(to, subject, body, { html });
    console.log(`The mail server took the email to ${to}, from ${smtp.from}.`);
    console.log("If it is not in the inbox, look in the spam folder.");
    return 0;
  } catch (error) {
    console.error(`No email was sent. ${error instanceof Error ? error.message : String(error)}`);
    console.error("Check SMTP_URL and MAIL_FROM in .env. Many hosts block port 25.");
    return 1;
  }
}

/** The commands that run with the app's own settings, in the app service. */
export async function appCommand(
  command: "sign-in-link" | "two-factor-reset" | "create-operator" | "export" | "import" | "setup",
  args: string[],
): Promise<number> {
  const config = loadConfig(process.env);
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 2 });
  const db: Database = drizzle(pool, { schema });
  try {
    if (command === "export" || command === "import") {
      return await transfer(db, storeFromConfig(config), command, args);
    }
    const auth = createAuth({ db, secret: config.AUTH_SECRET, baseURL: config.PUBLIC_URL });
    if (command === "setup") return await setupCommand(db, auth, config, args);
    const [email, name] = args;
    if (email === undefined) {
      console.error(USAGE);
      return 2;
    }
    if (command === "sign-in-link") return await signInLinkCommand(db, auth, email);
    if (command === "two-factor-reset") return await twoFactorResetCommand(db, config, email);
    if (name === undefined) {
      console.error(USAGE);
      return 2;
    }
    return await createOperatorCommand(db, auth, args, email, name);
  } finally {
    await pool.end();
  }
}
