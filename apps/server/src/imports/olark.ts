import { z } from "@hono/zod-openapi";
import { CSV_MAX_CHARS, parseCsv } from "./csv.ts";
import { type Imported, type ImportSource, SourceError } from "./source.ts";

const CONTACTS_PER_PAGE = 1000;
const ATTRIBUTE_VALUE_MAX = 1000;
const Email = z.email();
const CUSTOM_FIELD_PREFIX = "custom_field_";
/** Visitor columns of the transcript report that become attributes, by the name they take. */
const ATTRIBUTE_COLUMNS: Record<string, string> = {
  visitor_organization: "organization",
  visitor_phone: "phone",
  visitor_location: "location",
};

/** The text of the CSV from Reporting > Export Transcripts. */
const OlarkCredential = z.object({ transcripts: z.string().min(1).max(CSV_MAX_CHARS) });
type OlarkCredential = z.infer<typeof OlarkCredential>;

type Row = Map<string, string>;

function rowsOf(text: string) {
  const rows = parseCsv(text);
  const header = rows.next().value?.cells;
  const keys = (header ?? []).map((name) => name.trim().toLowerCase());
  if (!keys.includes("visitor_email")) {
    throw new SourceError("This is not Olark's transcript report: it has no visitor_email column.");
  }
  return Array.from(rows, ({ cells, line }) => ({
    line,
    row: new Map(
      cells.flatMap((cell, index) => {
        const key = keys[index];
        return key === undefined || cell.trim() === "" ? [] : [[key, cell.trim()] as const];
      }),
    ),
  }));
}

function attributesOf(row: Row) {
  const attributes: Record<string, string> = {};
  for (const [key, value] of row) {
    const name = key.startsWith(CUSTOM_FIELD_PREFIX)
      ? key.slice(CUSTOM_FIELD_PREFIX.length)
      : ATTRIBUTE_COLUMNS[key];
    if (name) attributes[name] = value.slice(0, ATTRIBUTE_VALUE_MAX);
  }
  return attributes;
}

/**
 * Each visitor with an email, once, from the report's rows of chats. A visitor with no email is
 * listed as skipped, since nothing could match them to a person later.
 */
function contactsOf(credential: OlarkCredential): Imported[] {
  const byEmail = new Map<string, Extract<Imported, { kind: "contact" }>>();
  const skipped: Imported[] = [];
  rowsOf(credential.transcripts).forEach(({ row, line }) => {
    const email = row.get("visitor_email")?.toLowerCase() ?? "";
    const name = row.get("visitor_nickname") ?? null;
    if (!Email.safeParse(email).success) {
      skipped.push({ kind: "skipped", name: name ?? `Row ${line}`, reason: "no_identity" });
      return;
    }
    const known = byEmail.get(email);
    const attributes = attributesOf(row);
    byEmail.set(email, {
      kind: "contact",
      sourceId: `email:${email}`,
      email,
      name: known?.name ?? name,
      appUserId: null,
      attributes: { ...attributes, ...known?.attributes },
      createdAt: null,
    });
  });
  return [...byEmail.values(), ...skipped];
}

/**
 * Olark's transcript report, a CSV from Reporting > Export Transcripts. It holds one row per chat
 * with the visitor's details and counts, but no message text, so it brings contacts only.
 * https://www.olark.com/help/email-report/
 */
export const olarkSource: ImportSource<OlarkCredential> = {
  credential: OlarkCredential,
  account: () => "file",
  api: () => null,
  async check(credential) {
    const contacts = contactsOf(credential).filter((item) => item.kind === "contact");
    return { counts: { contacts: contacts.length }, sampleAppUserIds: [], teammates: [] };
  },
  async page({ cursor, credential, bring }) {
    if (!bring.has("contacts")) return { items: [], next: null };
    const from = typeof cursor?.row === "number" ? cursor.row : 0;
    const items = contactsOf(credential);
    const next = from + CONTACTS_PER_PAGE;
    return {
      items: items.slice(from, next),
      next: next < items.length ? { row: next } : null,
    };
  },
};
