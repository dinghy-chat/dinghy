import { z } from "@hono/zod-openapi";
import { type Imported, type ImportSource, SourceError } from "./source.ts";

/** One file is read up to this many characters, about 5 MB. */
export const CSV_MAX_CHARS = 5_000_000;
const ROWS_PER_PAGE = 1000;
const ATTRIBUTE_KEY_MAX = 64;
const ATTRIBUTE_VALUE_MAX = 1000;
const Email = z.email();
const SAMPLE_IDS = 3;

const CsvCredential = z
  .object({
    contacts: z.string().max(CSV_MAX_CHARS).optional(),
    savedReplies: z.string().max(CSV_MAX_CHARS).optional(),
  })
  .refine((files) => files.contacts !== undefined || files.savedReplies !== undefined, {
    message: "Send a contacts file, a saved replies file, or both.",
  });
type CsvCredential = z.infer<typeof CsvCredential>;

/** RFC 4180: commas, quotes that double to escape, and line ends inside quotes. */
export function* parseCsv(source: string, offset = 0, line = 1) {
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const start = offset === 0 && source.startsWith("\uFEFF") ? 1 : offset;
  for (let at = start; at < source.length; at += 1) {
    const char = source.charAt(at);
    if (quoted) {
      if (char === '"' && source.charAt(at + 1) === '"') {
        field += '"';
        at += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source.charAt(at + 1) === "\n") at += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) yield { cells: row, line, offset: at + 1 };
      line += 1;
      row = [];
      field = "";
    } else field += char;
  }
  if (quoted) throw new SourceError(`Row ${line} has an unclosed quoted field.`);
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) yield { cells: row, line, offset: source.length };
}

const CONTACT_COLUMNS = new Set(["email", "name", "user_id"]);

function table(text: string, part: Part) {
  const rows = parseCsv(text);
  const names = rows.next().value?.cells.map((name) => name.trim()) ?? [];
  const keys = names.map((name) => name.toLowerCase());
  if (part === "contacts" && !keys.includes("email") && !keys.includes("user_id")) {
    throw new SourceError("The contacts file needs an email or a user_id column.");
  }
  if (part === "savedReplies" && (!keys.includes("shortcut") || !keys.includes("text"))) {
    throw new SourceError("The saved replies file needs a shortcut and a text column.");
  }
  return { names, keys, rows };
}

function rowItem(
  part: Part,
  { keys, names }: ReturnType<typeof table>,
  cells: string[],
  line: number,
): Imported {
  const record = new Map<string, string>();
  const extra: Record<string, string> = {};
  cells.forEach((cell, index) => {
    const value = cell.trim();
    const key = keys[index];
    if (key === undefined || value === "") return;
    record.set(key, value);
    if (part === "contacts" && !CONTACT_COLUMNS.has(key)) {
      extra[(names[index] ?? key).slice(0, ATTRIBUTE_KEY_MAX)] = value.slice(
        0,
        ATTRIBUTE_VALUE_MAX,
      );
    }
  });
  if (part === "savedReplies")
    return {
      kind: "savedReply",
      shortcut: shortcutOf(record.get("shortcut") ?? ""),
      text: record.get("text") ?? "",
    };
  const userId = record.get("user_id") ?? null;
  const email = record.get("email")?.toLowerCase() ?? null;
  const validEmail = email !== null && Email.safeParse(email).success ? email : null;
  const sourceId =
    userId !== null ? `user:${userId}` : validEmail !== null ? `email:${validEmail}` : null;
  if (sourceId === null) return { kind: "skipped", name: `Row ${line}`, reason: "no_identity" };
  return {
    kind: "contact",
    sourceId,
    email: validEmail,
    name: record.get("name") ?? null,
    appUserId: userId,
    attributes: extra,
    createdAt: null,
  };
}

/** `/Refund policy` becomes `refund-policy`, as the composer's shortcuts are written. */
const shortcutOf = (raw: string) =>
  raw
    .trim()
    .replace(/^[/!#]+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-");

const PARTS = ["contacts", "savedReplies"] as const;
type Part = (typeof PARTS)[number];

/**
 * Any tool's export: contacts with `email`, `name` and `user_id` columns, the others becoming
 * attributes, and saved replies with `shortcut` and `text`. The files travel as the credential, so
 * they are sealed and deleted with it.
 */
export const csvSource: ImportSource<CsvCredential> = {
  credential: CsvCredential,
  account: () => "file",
  api: () => null,
  async check(credential) {
    const counts: Partial<Record<Part, number>> = {};
    const sampleAppUserIds: string[] = [];
    for (const part of PARTS) {
      const text = credential[part];
      if (text === undefined) continue;
      const { keys, rows } = table(text, part);
      const userId = keys.indexOf("user_id");
      let count = 0;
      for (const { cells } of rows) {
        count += 1;
        if (part === "contacts" && sampleAppUserIds.length < SAMPLE_IDS) {
          const id = cells[userId]?.trim();
          if (id) sampleAppUserIds.push(id);
        }
      }
      counts[part] = count;
    }
    return { counts, sampleAppUserIds, teammates: [] };
  },
  async page({ cursor, credential, bring }) {
    const parts = PARTS.filter((part) => bring.has(part) && credential[part] !== undefined);
    const part = (cursor?.part as Part | undefined) ?? parts[0];
    if (part === undefined) return { items: [], next: null };
    const text = credential[part] ?? "";
    const header = table(text, part);
    const rows =
      typeof cursor?.offset === "number" && typeof cursor.line === "number"
        ? parseCsv(text, cursor.offset, cursor.line)
        : header.rows;
    // Jobs started before offset cursors counted nonempty data rows.
    let skip = typeof cursor?.row === "number" ? cursor.row : 0;
    const items: Imported[] = [];
    for (const { cells, line, offset } of rows) {
      if (skip > 0) {
        skip -= 1;
        continue;
      }
      items.push(rowItem(part, header, cells, line));
      if (items.length === ROWS_PER_PAGE && !rows.next().done) {
        return { items, next: { part, offset, line: line + 1 } };
      }
    }
    const nextPart = parts[parts.indexOf(part) + 1];
    const next = nextPart === undefined ? null : { part: nextPart };
    return { items, next };
  },
};
