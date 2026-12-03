import { z } from "@hono/zod-openapi";
import { type Imported, type ImportSource, SourceError } from "./source.ts";

/** One file is read up to this many characters, about 5 MB. */
export const CSV_MAX_CHARS = 5_000_000;
const ROWS_PER_PAGE = 1000;
const ATTRIBUTE_KEY_MAX = 64;
const ATTRIBUTE_VALUE_MAX = 1000;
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
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^﻿/, "");
  for (let at = 0; at < source.length; at += 1) {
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
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows.filter((one) => one.some((value) => value.trim() !== ""));
}

const CONTACT_COLUMNS = new Set(["email", "name", "user_id"]);

/** The rows under a header, as records keyed by the header's names, lowercased and trimmed. */
function table(text: string) {
  const [header, ...rows] = parseCsv(text);
  const names = (header ?? []).map((name) => name.trim());
  const keys = names.map((name) => name.toLowerCase());
  return {
    keys,
    rows: rows.map((cells) => {
      const record = new Map<string, string>();
      const extra: Record<string, string> = {};
      cells.forEach((cell, index) => {
        const value = cell.trim();
        const key = keys[index];
        if (key === undefined || value === "") return;
        record.set(key, value);
        if (!CONTACT_COLUMNS.has(key)) {
          extra[(names[index] ?? key).slice(0, ATTRIBUTE_KEY_MAX)] = value.slice(
            0,
            ATTRIBUTE_VALUE_MAX,
          );
        }
      });
      return { record, extra };
    }),
  };
}

function contactTable(text: string) {
  const read = table(text);
  if (!read.keys.includes("email") && !read.keys.includes("user_id")) {
    throw new SourceError("The contacts file needs an email or a user_id column.");
  }
  return read.rows;
}

function replyTable(text: string) {
  const read = table(text);
  if (!read.keys.includes("shortcut") || !read.keys.includes("text")) {
    throw new SourceError("The saved replies file needs a shortcut and a text column.");
  }
  return read.rows;
}

type Row = ReturnType<typeof table>["rows"][number];

function contactItem({ record, extra }: Row, line: number): Imported {
  const userId = record.get("user_id") ?? null;
  const email = record.get("email")?.toLowerCase() ?? null;
  const validEmail = email !== null && z.email().safeParse(email).success ? email : null;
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
export const shortcutOf = (raw: string) =>
  raw
    .trim()
    .replace(/^[/!#]+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-");

type Part = "contacts" | "savedReplies";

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
    const contacts = credential.contacts === undefined ? [] : contactTable(credential.contacts);
    const replies =
      credential.savedReplies === undefined ? [] : replyTable(credential.savedReplies);
    return {
      counts: {
        ...(credential.contacts !== undefined && { contacts: contacts.length }),
        ...(credential.savedReplies !== undefined && { savedReplies: replies.length }),
      },
      sampleAppUserIds: contacts
        .flatMap(({ record }) => record.get("user_id") ?? [])
        .slice(0, SAMPLE_IDS),
      teammates: [],
    };
  },
  async page({ cursor, credential, bring }) {
    const parts: Part[] = (["contacts", "savedReplies"] as const).filter(
      (part) => bring.has(part) && credential[part] !== undefined,
    );
    const part = (cursor?.part as Part | undefined) ?? parts[0];
    const from = typeof cursor?.row === "number" ? cursor.row : 0;
    if (part === undefined) return { items: [], next: null };
    const text = credential[part] ?? "";
    const rows = part === "contacts" ? contactTable(text) : replyTable(text);
    const slice = rows.slice(from, from + ROWS_PER_PAGE);
    const items: Imported[] = slice.map((row, index) =>
      part === "contacts"
        ? contactItem(row, from + index + 2)
        : {
            kind: "savedReply",
            shortcut: shortcutOf(row.record.get("shortcut") ?? ""),
            text: row.record.get("text") ?? "",
          },
    );
    const nextPart = parts[parts.indexOf(part) + 1];
    const next =
      from + ROWS_PER_PAGE < rows.length
        ? { part, row: from + ROWS_PER_PAGE }
        : nextPart === undefined
          ? null
          : { part: nextPart, row: 0 };
    return { items, next };
  },
};
