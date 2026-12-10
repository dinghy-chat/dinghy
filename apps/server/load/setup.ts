// Prepares a database for a load test and prints each workspace's public key, one per line.
// Usage: node apps/server/load/setup.ts <superuser database URL> <allowed origin>
//   [--workspaces <count>]
//   [--operators <count> --cookies <file> --secret <AUTH_SECRET> --public-url <PUBLIC_URL>]
// --operators signs that many members of the first workspace in, and writes its ID and their
// session cookies to the file, for run.ts --operator-streams.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createAuth, signInNow } from "../src/auth.ts";
import { ensureRoles, ROLES } from "../src/db/roles.ts";
import * as schema from "../src/db/schema.ts";
import { createWorkspace } from "../src/workspaces.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    workspaces: { type: "string" },
    operators: { type: "string" },
    cookies: { type: "string" },
    secret: { type: "string" },
    "public-url": { type: "string" },
  },
});
const [url, origin] = positionals;
if (url === undefined || origin === undefined) throw new Error("Usage: setup.ts <url> <origin>");
const WORKSPACES = Number(values.workspaces ?? 1);
const OPERATORS = Number(values.operators ?? 0);

const asRole = (role: string) => {
  const parsed = new URL(url);
  parsed.username = role;
  return parsed.toString();
};

const admin = new pg.Client({ connectionString: url });
await admin.connect();
await ensureRoles(admin);
await admin.query(`ALTER DATABASE ${new URL(url).pathname.slice(1)} OWNER TO ${ROLES.migrator}`);
await admin.query(`ALTER SCHEMA public OWNER TO ${ROLES.migrator}`);
await admin.end();

const migrator = new pg.Pool({ connectionString: asRole(ROLES.migrator), max: 1 });
await migrate(drizzle(migrator), {
  migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
});

const app = new pg.Pool({ connectionString: asRole(ROLES.app), max: 1 });
const appDb = drizzle(app, { schema });
const created = [];
for (let i = 0; i < WORKSPACES; i++) {
  created.push(await createWorkspace(appDb, `Load test ${i + 1}`, [origin]));
}

const first = created[0];
if (OPERATORS > 0 && first !== undefined) {
  const { cookies: file, secret, "public-url": baseURL } = values;
  if (file === undefined || secret === undefined || baseURL === undefined) {
    throw new Error("--operators needs --cookies, --secret and --public-url");
  }
  const owner = drizzle(migrator, { schema });
  const auth = createAuth({ db: appDb, secret, baseURL });
  const cookies: string[] = [];
  for (let i = 0; i < OPERATORS; i++) {
    const email = `load-operator-${i + 1}@example.com`;
    const [row] = await owner
      .insert(schema.operator)
      .values({ name: `Operator ${i + 1}`, email, emailVerified: true })
      .returning({ id: schema.operator.id });
    if (row === undefined) throw new Error("The operator insert returned no row");
    await owner
      .insert(schema.workspaceMember)
      .values({ workspaceId: first.id, operatorId: row.id, role: "member" });
    const set = await signInNow(auth, appDb, email, new Headers(), "shown");
    if (set === null) throw new Error(`No session for ${email}`);
    cookies.push(set.map((cookie) => cookie.split(";")[0]).join("; "));
  }
  writeFileSync(file, JSON.stringify({ workspaceId: first.id, cookies }));
}

await app.end();
await migrator.end();
for (const workspace of created) console.log(workspace.publicKey);
