import { describe, expect, test } from "vitest";
import { fakeTool, readAllPages } from "../../test/import-tool.ts";
import { createImportHttp } from "./http.ts";
import { olarkSource } from "./olark.ts";
import { SourceError } from "./source.ts";

/** The columns https://www.olark.com/help/email-report/ lists, in its order, and two dynamic ones. */
const HEADER = [
  "chat_start_time",
  "chat_end_time",
  "chat_duration",
  "operator_nickname",
  "operator_messages_sent",
  "visitor_nickname",
  "visitor_location",
  "visitor_email",
  "visitor_organization",
  "visitor_messages_sent",
  "visitor_phone",
  "chat_word_count",
  "transcript_type",
  "conversation_id",
  "transcript_url",
  "operator_id",
  "custom_field_plan",
  "tag_billing",
];

const row = (fields: Record<string, string>) =>
  HEADER.map((key) => {
    const value = fields[key] ?? "";
    return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  }).join(",");

const chatRow = (fields: Record<string, string>) =>
  row({
    chat_start_time: "2026-03-01 09:00:00",
    chat_end_time: "2026-03-01 09:12:00",
    chat_duration: "720",
    operator_nickname: "Ada",
    operator_messages_sent: "4",
    visitor_messages_sent: "3",
    chat_word_count: "88",
    transcript_type: "Chat",
    operator_id: "ada",
    ...fields,
  });

const report = (...rows: string[]) => ({ transcripts: [HEADER.join(","), ...rows].join("\r\n") });

const http = createImportHttp({ api: null });

async function drain(credential: { transcripts: string }) {
  return (await readAllPages(olarkSource, credential, ["contacts"], fakeTool(new Map()))).pages;
}

describe("Olark", () => {
  const credential = report(
    chatRow({
      visitor_nickname: "Jo Doe",
      visitor_email: "Jo@Example.com",
      visitor_organization: "Jo, Ltd",
      visitor_location: "Paris, France",
      conversation_id: "c-1",
      custom_field_plan: "pro",
      transcript_url: "https://www.olark.com/transcripts/c-1",
    }),
    chatRow({ visitor_nickname: "Jo", visitor_email: "jo@example.com", visitor_phone: "+33 1 23" }),
    chatRow({ visitor_nickname: "Anonymous 42", conversation_id: "c-3" }),
  );

  test("check counts each visitor with an email once", async () => {
    const preview = await olarkSource.check(olarkSource.credential.parse(credential), http);
    expect(preview).toEqual({ counts: { contacts: 1 }, sampleAppUserIds: [], teammates: [] });
  });

  test("brings contacts with their details, and lists visitors without an email", async () => {
    const [items] = await drain(credential);
    expect(items).toEqual([
      {
        kind: "contact",
        sourceId: "email:jo@example.com",
        email: "jo@example.com",
        name: "Jo Doe",
        appUserId: null,
        attributes: {
          organization: "Jo, Ltd",
          location: "Paris, France",
          plan: "pro",
          phone: "+33 1 23",
        },
        createdAt: null,
      },
      { kind: "skipped", name: "Anonymous 42", reason: "no_identity" },
    ]);
  });

  test("skipped contacts retain their row after blank records", async () => {
    expect(await drain(report("", chatRow({})))).toEqual([
      [{ kind: "skipped", name: "Row 3", reason: "no_identity" }],
    ]);
  });

  test("pages 1,000 contacts at a time", async () => {
    const rows = Array.from({ length: 1500 }, (_, index) =>
      chatRow({ visitor_email: `visitor${index}@example.com` }),
    );
    const pages = await drain(report(...rows));
    expect(pages.map((page) => page.length)).toEqual([1000, 500]);
  });

  test("brings nothing when contacts are not asked for", async () => {
    const page = await olarkSource.page({
      cursor: null,
      credential,
      bring: new Set(["conversations"]),
      http,
    });
    expect(page).toEqual({ items: [], next: null });
  });

  test("refuses a CSV that is not the transcript report", async () => {
    await expect(
      olarkSource.check({ transcripts: "email,name\na@b.test,A" }, http),
    ).rejects.toThrow(SourceError);
  });
});
