import { randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { eq, sql } from "drizzle-orm";
import { createCache } from "../cache.ts";
import { helpCenter } from "../db/schema.ts";
import { type Database, lockWrites, type Transaction, withWorkspace } from "../db/tenant.ts";
import { isToolHost, RESERVED_SLUGS, Slug, slugOf } from "./addresses.ts";

/** The categories and sections of a workspace, in all of its languages. */
export const CATEGORIES_MAX = 500;

/** Where this server's help centers live. */
export interface HelpHosts {
  /** The server's own address, such as https://chat.example.com. */
  publicUrl: string;
  /** A domain whose every subdomain reaches this server, such as dinghy.help. Unset on most servers. */
  domain?: string | undefined;
}

export type HelpCenter = typeof helpCenter.$inferSelect;

export async function readCenter(tx: Transaction, workspaceId: string): Promise<HelpCenter | null> {
  const [row] = await tx.select().from(helpCenter).where(eq(helpCenter.workspaceId, workspaceId));
  return row ?? null;
}

/**
 * Lets one write at a time change a workspace's articles, categories and help center. A publish and a
 * switch to public then see each other, so every public article gets an address. Take it before any
 * other lock, because a write locks the workspace's own row at its end.
 */
export const lockHelpCenter = (tx: Transaction, workspaceId: string) =>
  lockWrites(tx, "help-center", workspaceId);

/** The address each help center has without any setup, with no slash at its end. */
export const defaultBase = ({ publicUrl, domain }: HelpHosts, slug: string): string =>
  domain === undefined ? `${new URL(publicUrl).origin}/help/${slug}` : `https://${slug}.${domain}`;

type Placed = Pick<HelpCenter, "slug" | "hostname" | "hostnameVerifiedAt" | "folderUrl">;

/** The one address that search engines and links use, with no slash at its end. */
export const baseOf = (hosts: HelpHosts, center: Placed): string =>
  center.folderUrl ??
  (center.hostname !== null && center.hostnameVerifiedAt !== null
    ? `https://${center.hostname}`
    : defaultBase(hosts, center.slug));

/** Search engines stay out while the team's own address still shows the old help center. */
export function isSearchable(
  center: Pick<
    HelpCenter,
    "isIndexed" | "hostname" | "hostnameVerifiedAt" | "folderUrl" | "formerOrigin"
  >,
): boolean {
  const { hostname, folderUrl, formerOrigin } = center;
  if (!center.isIndexed) return false;
  if (hostname !== null) return center.hostnameVerifiedAt !== null;
  // The old one is in a folder of the team's site, which the team has not moved here yet.
  const isInOldFolder = formerOrigin !== null && !isToolHost(new URL(formerOrigin).hostname);
  return folderUrl !== null || !isInOldFolder;
}

/**
 * Where the team's CNAME record points. On a help domain it holds the workspace's token, so a record
 * that a team forgot never gives its domain to the next workspace with the same name.
 */
export const cnameTarget = ({ publicUrl, domain }: HelpHosts, token: string): string =>
  domain === undefined ? new URL(publicUrl).hostname : `${token}.${domain}`;

export const newHostnameToken = () => `dinghy-${randomBytes(16).toString("hex")}`;
export const txtName = (hostname: string) => `_dinghy.${hostname}`;

interface FoundCenter {
  workspaceId: string;
  /** The folder of the team's site that shows it, if one does. */
  folderUrl: string | null;
}

/** How long a process keeps which help center a host has. A change here forgets it at once. */
const HOST_CACHE_MS = 10_000;
/** An unknown host is kept too, so a flood of them only evicts. */
const HOST_CACHE_MAX = 10_000;
const hosts = createCache<FoundCenter | null>(HOST_CACHE_MS, HOST_CACHE_MAX);
export const forgetHelpHosts = () => hosts.clear();

/** The help center that has this name in the default address, or proved this domain. */
export function helpCenterAt(
  db: Database,
  at: { slug: string } | { hostname: string },
): Promise<FoundCenter | null> {
  const slug = "slug" in at ? at.slug : null;
  const hostname = "hostname" in at ? at.hostname : null;
  return hosts(`${slug ?? ""}/${hostname ?? ""}`, async () => {
    const found = await db.execute<{ workspace_id: string; folder_url: string | null }>(
      sql`select workspace_id, folder_url from help_center_at(${slug}, ${hostname})`,
    );
    const [row] = found.rows;
    return row === undefined ? null : { workspaceId: row.workspace_id, folderUrl: row.folder_url };
  });
}

/** Reads DNS. Tests replace it, because the records are on the internet. */
export interface HelpDns {
  cname(name: string): Promise<string[]>;
  txt(name: string): Promise<string[]>;
}

const DNS_TIMEOUT_MS = 3_000;
const DNS_TRIES = 2;
const noRecord = () => [];

export function publicDns(): HelpDns {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES });
  return {
    cname: (name) => resolver.resolveCname(name).catch(noRecord),
    txt: async (name) => {
      const records = await resolver.resolveTxt(name).catch(noRecord);
      return records.map((parts: string[]) => parts.join(""));
    },
  };
}

/** The records the team made so far. */
export interface DomainRecords {
  cname: boolean;
  txt: boolean;
}

async function readRecords(
  dns: HelpDns,
  helpHosts: HelpHosts,
  center: Pick<HelpCenter, "hostname" | "hostnameToken">,
): Promise<DomainRecords> {
  const { hostname, hostnameToken: token } = center;
  if (hostname === null || token === null) return { cname: false, txt: false };
  const [names, texts] = await Promise.all([dns.cname(hostname), dns.txt(txtName(hostname))]);
  const target = cnameTarget(helpHosts, token);
  return {
    cname: names.some((name) => name.toLowerCase().replace(/\.$/, "") === target),
    txt: texts.some((text) => text.trim() === token),
  };
}

/**
 * Asks DNS whether the workspace controls its domain, and gives it the domain if so. A TXT record
 * proves it before the switch, while the domain still shows the old help center.
 */
export async function proveDomain(
  db: Database,
  dns: HelpDns,
  helpHosts: HelpHosts,
  workspaceId: string,
): Promise<DomainRecords> {
  const center = await withWorkspace(db, workspaceId, (tx) => readCenter(tx, workspaceId));
  if (center === null || center.hostname === null) return { cname: false, txt: false };
  const records = await readRecords(dns, helpHosts, center);
  // Every workspace of a self-hosted server shares one CNAME target, which names none of them.
  const namesWorkspace = records.txt || (records.cname && helpHosts.domain !== undefined);
  if (records.cname || records.txt) {
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(
        sql`select verify_help_hostname(${workspaceId}, ${center.hostname}, ${namesWorkspace})`,
      ),
    );
    forgetHelpHosts();
  }
  return records;
}

/** Workspaces that may wait for the same domain at once. */
const CLAIMS_MAX = 10;

/** Whether a certificate for this domain is for a help center here. It asks DNS for one that waits. */
export async function mayHaveCertificate(
  db: Database,
  dns: HelpDns,
  helpHosts: HelpHosts,
  hostname: string,
): Promise<boolean> {
  const slug = slugInHost(helpHosts, hostname);
  if (slug !== null) return (await helpCenterAt(db, { slug })) !== null;
  if ((await helpCenterAt(db, { hostname })) !== null) return true;
  const claims = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from help_center_claims(${hostname}, ${CLAIMS_MAX})`,
  );
  for (const { workspace_id: workspaceId } of claims.rows) {
    const { cname, txt } = await proveDomain(db, dns, helpHosts, workspaceId);
    if (cname || txt) return true;
  }
  return false;
}

/** The name in `acme.dinghy.help`, or null for any other host. */
export function slugInHost({ domain }: HelpHosts, host: string): string | null {
  if (domain === undefined || !host.endsWith(`.${domain}`)) return null;
  const slug = host.slice(0, -domain.length - 1);
  return slug.includes(".") ? null : slug;
}

const FALLBACK_SLUG = "help-center";
/** A name for the default address, from the workspace's or the help center's own. */
export function suggestedSlug(name: string): string {
  const slug = slugOf(name, 40)
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "");
  return Slug.safeParse(slug).success && !RESERVED_SLUGS.has(slug) ? slug : FALLBACK_SLUG;
}

/** The help center of a workspace that never saved one, as the preview of its design shows it. */
export const newCenter = (
  workspaceId: string,
  fresh: Pick<HelpCenter, "slug" | "name" | "defaultLocale">,
): HelpCenter => ({
  workspaceId,
  ...fresh,
  isPublic: false,
  isIndexed: true,
  hostname: null,
  hostnameToken: null,
  hostnameVerifiedAt: null,
  folderUrl: null,
  formerOrigin: null,
  design: {},
  createdAt: new Date(),
  updatedAt: new Date(),
});

/** The workspace's row, made with a free name in the address when it has none. */
export async function ensureCenter(
  tx: Transaction,
  workspaceId: string,
  fresh: { slug: string; name: string; defaultLocale: string },
): Promise<HelpCenter> {
  const known = await readCenter(tx, workspaceId);
  if (known !== null) return known;
  // Another workspace may have the name. Four random characters then make it free.
  for (const slug of [fresh.slug, `${fresh.slug.slice(0, 35)}-${randomBytes(2).toString("hex")}`]) {
    const [row] = await tx
      .insert(helpCenter)
      .values({ workspaceId, ...fresh, slug })
      .onConflictDoNothing()
      .returning();
    if (row !== undefined) return row;
    const meanwhile = await readCenter(tx, workspaceId);
    if (meanwhile !== null) return meanwhile;
  }
  throw new Error("No free name for the help center's address");
}

/** Whether a page is the workspace's own help center, whose chat works with no place in its sites. */
export const isHelpOrigin = (
  helpHosts: HelpHosts,
  { helpSlug, helpHostname }: { helpSlug: string | null; helpHostname: string | null },
  origin: string,
): boolean =>
  (helpSlug !== null && new URL(defaultBase(helpHosts, helpSlug)).origin === origin) ||
  (helpHostname !== null && origin === `https://${helpHostname}`);
