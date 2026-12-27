// The `chat` commands for the database as a whole. An upgrade waits for `chat migrate`, so this file
// imports nothing of the app.
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { BadArchiveError } from "./archive.ts";
import {
  BackupKeyError,
  createBackup,
  generateBackupKeys,
  SECRET_FILES,
  stageFiles,
  unpackBackup,
  uploadBackup,
} from "./backup.ts";
import { USAGE } from "./cli-usage.ts";
import {
  lastMigrationTag,
  restoreDatabase,
  roleUrl,
  runDump,
  runMigrations,
  UnsupportedVersionError,
} from "./db/migrate.ts";
import { ROLES, type RoleName } from "./db/roles.ts";

// Update this when a release stops supporting a direct upgrade from older data. Zero means any.
const OLDEST_SUPPORTED_MIGRATION = 0;

export interface AdminSettings {
  adminUrl: string;
  passwords: Awaited<ReturnType<typeof readRolePasswords>>;
  migrationsFolder: string;
  appSecrets: string | undefined;
  backupDirectory: string;
  /** Undefined when images are in a bucket, whose own durability protects them. */
  imagesDirectory: string | undefined;
  /** As the role that owns the tables, not the superuser, since a restored dump can hold triggers. */
  withOwner<T>(work: (client: pg.Client) => Promise<T>): Promise<T>;
  /** Writes a local backup and returns its path. */
  backup(): Promise<string>;
}

async function withDatabase<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** These run with the admin login, before the app's settings exist, so they read their own. */
export async function adminSettings(): Promise<AdminSettings | null> {
  const secretsDirectory = process.env.ROLE_SECRETS_DIR;
  const adminUrl =
    process.env.ADMIN_DATABASE_URL ??
    (secretsDirectory === undefined
      ? undefined
      : (await readFile(join(secretsDirectory, "admin_database_url"), "utf8")).trim());
  if (adminUrl === undefined) {
    console.error("Set ADMIN_DATABASE_URL, or ROLE_SECRETS_DIR with an admin_database_url file.");
    return null;
  }
  // Only the owner can read a dump.
  process.umask(0o077);
  const passwords = await readRolePasswords(secretsDirectory);
  const migrationsFolder =
    process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL("../drizzle", import.meta.url));
  const appSecrets = process.env.APP_SECRETS_DIR;
  const backupDirectory = process.env.BACKUP_DIR ?? "/data/backups";
  const imagesDirectory = process.env.S3_BUCKET
    ? undefined
    : (process.env.STORAGE_DIR ?? "/data/images");
  const withOwner = <T>(work: (client: pg.Client) => Promise<T>) =>
    withDatabase(roleUrl(adminUrl, "migrator", passwords.migrator), work);
  const backup = async () =>
    createBackup({
      dump: (file) => runDump({ url: roleUrl(adminUrl, "backup", passwords.backup), file }),
      directory: backupDirectory,
      secretsDirectory: appSecrets,
      imagesDirectory,
      lastMigration: await withOwner((client) => lastMigrationTag(client, migrationsFolder)),
    });
  return {
    adminUrl,
    passwords,
    migrationsFolder,
    appSecrets,
    backupDirectory,
    imagesDirectory,
    withOwner,
    backup,
  };
}

export async function databaseCommand(
  command: "migrate" | "backup" | "restore" | "backup-key",
  args: string[],
): Promise<number> {
  const admin = await adminSettings();
  if (admin === null) return 2;
  switch (command) {
    case "backup-key":
      return backupKeyCommand(admin);
    case "backup":
      return backupCommand(admin);
    case "restore":
      return restoreCommand(admin, args);
    case "migrate":
      return migrateCommand(admin);
  }
}

async function backupKeyCommand({ withOwner }: AdminSettings): Promise<number> {
  const keys = generateBackupKeys();
  await withOwner((client) => saveBackupKey(client, keys.publicKey));
  console.log(`Backup private key, shown only now: ${keys.privateKey}`);
  console.log("Keep it away from this server. Nothing can open a remote backup without it.");
  return 0;
}

async function backupCommand(admin: AdminSettings): Promise<number> {
  const code = await writeBackup(admin);
  if (code === 0) await pingHeartbeat();
  return code;
}

/**
 * Tells an outside monitor that the backup worked, so its silence is the alert. The address can hold
 * a token, so it is never printed. A monitor that does not answer does not fail the backup.
 */
async function pingHeartbeat(): Promise<void> {
  const url = process.env.BACKUP_HEARTBEAT_URL;
  if (!url) return;
  const failed = await fetch(url, { method: "POST", signal: AbortSignal.timeout(10_000) }).then(
    (response) => (response.ok ? null : `status ${response.status}`),
    () => "no answer",
  );
  if (failed === null) console.log("Pinged the backup heartbeat.");
  else console.error(`The backup heartbeat did not answer (${failed}). The backup itself worked.`);
}

async function writeBackup({ withOwner, backup }: AdminSettings): Promise<number> {
  const file = await backup();
  console.log(`Wrote ${file}.`);
  console.log("A backup on this disk does not survive the loss of this disk.");
  const bucket = process.env.BACKUP_S3_BUCKET;
  if (bucket === undefined || bucket === "") return 0;
  const publicKey = await withOwner(readBackupKey);
  if (publicKey === null) {
    console.error("There is no backup key. Run chat backup-key, then run this again.");
    return 1;
  }
  const { BACKUP_S3_ENDPOINT, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY } = process.env;
  if (!BACKUP_S3_ENDPOINT || !BACKUP_S3_ACCESS_KEY_ID || !BACKUP_S3_SECRET_ACCESS_KEY) {
    console.error(
      "BACKUP_S3_BUCKET needs BACKUP_S3_ENDPOINT, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY.",
    );
    return 1;
  }
  const name = await uploadBackup(file, publicKey, {
    endpoint: BACKUP_S3_ENDPOINT,
    bucket,
    region: process.env.BACKUP_S3_REGION || "auto",
    accessKeyId: BACKUP_S3_ACCESS_KEY_ID,
    secretAccessKey: BACKUP_S3_SECRET_ACCESS_KEY,
  });
  console.log(`Uploaded an encrypted copy: ${name}`);
  return 0;
}

async function restoreCommand(
  {
    adminUrl,
    passwords,
    migrationsFolder,
    appSecrets,
    backupDirectory,
    imagesDirectory,
    withOwner,
  }: AdminSettings,
  args: string[],
): Promise<number> {
  const [file] = args;
  if (file === undefined) {
    console.error(USAGE);
    return 2;
  }
  try {
    await access(file, constants.R_OK);
  } catch {
    console.error(
      `Nothing was restored. This command cannot read ${file}. Check the path, and that user ${process.getuid?.()} can read the file.`,
    );
    return 1;
  }
  const work = await mkdtemp(join(backupDirectory, ".restore-"));
  try {
    const unpacked = await unpackBackup(file, work, process.env.BACKUP_PRIVATE_KEY || undefined);
    let applied = 0;
    const secrets =
      appSecrets === undefined
        ? null
        : await stageFiles(unpacked.secretsPath, appSecrets, SECRET_FILES);
    const images =
      unpacked.manifest.storage === "local" && imagesDirectory !== undefined
        ? await stageFiles(unpacked.imagesPath, imagesDirectory).catch(async (error) => {
            await secrets?.abort();
            throw error;
          })
        : null;
    try {
      await restoreDatabase({
        adminUrl,
        dumpFile: unpacked.dumpPath,
        passwords,
        prepare: async (restoredUrl) => {
          // This server's key wins, because it may have replaced a lost or leaked one.
          const currentKey = await withOwner(readBackupKey);
          // A backup from an older release catches up here. It needs no second backup.
          const result = await runMigrations({
            adminUrl: restoredUrl,
            migrationsFolder,
            passwords,
            backup: async () => {},
            oldestSupported: OLDEST_SUPPORTED_MIGRATION,
          });
          applied = result.applied;
          if (currentKey !== null) {
            await withDatabase(roleUrl(restoredUrl, "migrator", passwords.migrator), (client) =>
              saveBackupKey(client, currentKey),
            );
          }
        },
        commit: async () => {
          // Secrets first, because a bind-mounted one is the rename that can fail.
          await secrets?.commit();
          await images?.commit();
        },
      });
    } catch (error) {
      try {
        await images?.abort();
      } finally {
        await secrets?.abort();
      }
      throw error;
    }
    await images?.finish();
    await secrets?.finish();
    if (unpacked.manifest.storage === "local") {
      if (imagesDirectory === undefined) {
        console.log(
          "This backup holds local images, and this server uses a bucket, so they stay unused.",
        );
      }
    } else if (imagesDirectory !== undefined) {
      console.log(
        "This backup's images are in a bucket. Set S3_BUCKET and its settings to reach them.",
      );
    }
    console.log(
      `Restored the backup from ${unpacked.manifest.createdAt}, with ${images?.count ?? 0} images and ${applied} new migrations. Start the app.`,
    );
    return 0;
  } catch (error) {
    if (
      error instanceof BackupKeyError ||
      error instanceof BadArchiveError ||
      error instanceof UnsupportedVersionError
    ) {
      console.error(`Nothing was restored. ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function migrateCommand({
  adminUrl,
  migrationsFolder,
  passwords,
  backup,
}: AdminSettings): Promise<number> {
  try {
    const result = await runMigrations({
      adminUrl,
      migrationsFolder,
      passwords,
      // The way back from this release, so it says where it is.
      backup: async () => {
        const file = await backup();
        console.log(
          `Backed up to ${file} before migrating. To go back to the previous release, restore this file. See "Going back" in docs/self-hosting.md.`,
        );
      },
      oldestSupported: OLDEST_SUPPORTED_MIGRATION,
    });
    console.log(
      result.applied === 0
        ? "The database is up to date."
        : `Ran ${result.applied} migrations${result.backedUp ? ", after a backup" : ""}.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof UnsupportedVersionError) {
      console.error(`Nothing was changed. ${error.message}`);
      return 1;
    }
    throw error;
  }
}

/** The public key of the remote copy. Only the private key's holder can open that copy. */
export const BACKUP_KEY_SETTING = "backup_public_key";

async function saveBackupKey(client: pg.ClientBase, publicKey: string): Promise<void> {
  await client.query(
    `INSERT INTO instance_setting (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [BACKUP_KEY_SETTING, publicKey],
  );
}

async function readBackupKey(client: pg.ClientBase): Promise<string | null> {
  // A clean host that has not run a migration yet has no table to read.
  const table = await client.query<{ exists: boolean }>(
    "SELECT to_regclass('instance_setting') IS NOT NULL AS exists",
  );
  if (!table.rows[0]?.exists) return null;
  const found = await client.query<{ value: string }>(
    "SELECT value FROM instance_setting WHERE key = $1",
    [BACKUP_KEY_SETTING],
  );
  return found.rows[0]?.value ?? null;
}

/** One file per role, as the install's init step writes them. A missing file sets no password. */
async function readRolePasswords(
  directory: string | undefined,
): Promise<Partial<Record<RoleName, string>>> {
  if (directory === undefined) return {};
  const passwords: Partial<Record<RoleName, string>> = {};
  for (const role of Object.keys(ROLES) as RoleName[]) {
    // Only a missing file means no password. A file it cannot read must stop the run.
    const value = await readFile(join(directory, role), "utf8").catch((error: unknown) => {
      if ((error as { code?: unknown }).code === "ENOENT") return null;
      throw error;
    });
    if (value !== null) passwords[role] = value.trim();
  }
  return passwords;
}
