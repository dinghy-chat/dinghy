import { describe, expect, test } from "vitest";
import { csvSource, parseCsv } from "./csv.ts";
import { createImportHttp } from "./http.ts";
import { type Imported, SourceError } from "./source.ts";
import type { ImportKind, SourceCursor } from "./types.ts";

const http = createImportHttp({ api: null });

async function readAll(
  credential: { contacts?: string; savedReplies?: string },
  bring: ImportKind[],
) {
  const items: Imported[] = [];
  let cursor: SourceCursor | null = null;
  for (let pages = 0; pages < 20; pages += 1) {
    const page = await csvSource.page({ cursor, credential, bring: new Set(bring), http });
    items.push(...page.items);
    if (page.next === null) return items;
    cursor = page.next;
  }
  throw new Error("The import did not end");
}

describe("the CSV source", () => {
  test("parses quotes, doubled quotes, line ends in quotes, CRLF and a byte order mark", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n\n,\nlast,')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
      ["last", ""],
    ]);
  });

  test("contacts keep email, name and user ID, and other columns become attributes", async () => {
    const contacts = [
      "Email,Name,user_id,Plan",
      "JO@Example.com,Jo,u-1,pro",
      "ann@example.com,Ann,,",
      "not-an-email,Nobody,,free",
    ].join("\n");
    const items = await readAll({ contacts }, ["contacts"]);
    expect(items).toEqual([
      {
        kind: "contact",
        sourceId: "user:u-1",
        email: "jo@example.com",
        name: "Jo",
        appUserId: "u-1",
        attributes: { Plan: "pro" },
        createdAt: null,
      },
      {
        kind: "contact",
        sourceId: "email:ann@example.com",
        email: "ann@example.com",
        name: "Ann",
        appUserId: null,
        attributes: {},
        createdAt: null,
      },
      { kind: "skipped", name: "Row 4", reason: "no_identity" },
    ]);
  });

  test("saved replies take shortcut and text, with the shortcut written as the composer's", async () => {
    const savedReplies = 'shortcut,text\n/Refund Policy,"Full refund, 30 days"\n';
    const items = await readAll({ savedReplies, contacts: "email\na@b.co" }, ["savedReplies"]);
    expect(items).toEqual([
      { kind: "savedReply", shortcut: "refund-policy", text: "Full refund, 30 days" },
    ]);
  });

  test("a long file comes in pages, and both files follow each other", async () => {
    const rows = Array.from({ length: 2500 }, (_, index) => `p${index}@example.com`);
    const items = await readAll(
      { contacts: ["email", ...rows].join("\n"), savedReplies: "shortcut,text\nhi,Hello" },
      ["contacts", "savedReplies"],
    );
    expect(items.filter((item) => item.kind === "contact")).toHaveLength(2500);
    expect(items.at(-1)).toEqual({ kind: "savedReply", shortcut: "hi", text: "Hello" });
  });

  test("Check counts the rows, shows three user IDs, and refuses a file without its columns", async () => {
    const contacts = "email,user_id\na@b.co,1\nc@d.co,2\ne@f.co,3\ng@h.co,4";
    expect(await csvSource.check({ contacts }, http)).toEqual({
      counts: { contacts: 4 },
      sampleAppUserIds: ["1", "2", "3"],
      teammates: [],
    });
    await expect(csvSource.check({ contacts: "name\nJo" }, http)).rejects.toBeInstanceOf(
      SourceError,
    );
    await expect(csvSource.check({ savedReplies: "shortcut\nhi" }, http)).rejects.toBeInstanceOf(
      SourceError,
    );
    expect(csvSource.credential.safeParse({}).success).toBe(false);
  });
});
