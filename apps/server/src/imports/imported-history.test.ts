import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, test } from "vitest";
import {
  app,
  conversationsOnly,
  crisp,
  database,
  fullCrisp,
  owner,
  PDF,
  queued,
  rowsOf,
  runAll,
  team,
  WEBSITE,
} from "../../test/imports.ts";
import { appPlan } from "../../test/plans.ts";
import { SITE, visitorStarts } from "../../test/visitors.ts";
import * as schema from "../db/schema.ts";
import {
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importJob,
  importStagedFile,
  visitor,
  workspace,
} from "../db/schema.ts";
import { withWorkspace } from "../db/tenant.ts";
import { purgeDeletedWorkspaces } from "../workspace-delete.ts";
import { createWorkspace } from "../workspaces.ts";
import { listImportedContacts } from "./history.ts";

/** An imported person with one thread holding a public message and a note. */
async function seedHistory(
  workspaceId: string,
  person: { email: string | null; appUserId: string | null },
) {
  const source = { workspaceId, source: "crisp", sourceAccount: WEBSITE };
  const [contact] = await owner
    .insert(importedContact)
    .values({ ...source, sourceId: randomUUID(), name: "Jo", ...person })
    .returning();
  const [conversation] = await owner
    .insert(importedConversation)
    .values({
      ...source,
      sourceId: randomUUID(),
      contactId: contact?.id ?? "",
      subject: "Old refund",
      labels: [],
      startedAt: new Date("2025-01-01T10:00:00Z"),
    })
    .returning();
  const say = (position: number, body: string, note: boolean) => ({
    ...source,
    sourceId: randomUUID(),
    conversationId: conversation?.id ?? "",
    position,
    side: note ? ("teammate" as const) : ("visitor" as const),
    body,
    note,
    createdAt: new Date(`2025-01-01T10:0${position}:00Z`),
  });
  await owner
    .insert(importedMessage)
    .values([say(1, "Old refund question", false), say(2, "Secret note", true)]);
  return { contactId: contact?.id ?? "", conversationId: conversation?.id ?? "" };
}

describe("who sees imported history", () => {
  test("an email finds its imported contact through the index", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const plan = await appPlan(database, space.id, {
      query: "select id from imported_contact where workspace_id = $1 and email = lower($2)",
      params: [space.id, "Jo@Example.com"],
    });
    expect(plan).toMatch(/imported_contact_lowercase_email_idx.*\n\s*Index Cond: .*email = /);
  });

  test("operators see it on a contact with the same email, in search, and in a read-only thread", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const seeded = await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi again");
    await owner
      .update(visitor)
      .set({ email: email.toUpperCase() })
      .where(eq(visitor.id, started.visitorId));

    const history = (await (
      await call("GET", `/contacts/${started.visitorId}/imported`)
    ).json()) as {
      contacts: { id: string }[];
      conversations: { id: string; preview: string }[];
    };
    expect(history.contacts.map((one) => one.id)).toEqual([seeded.contactId]);
    expect(history.conversations.map((one) => one.id)).toEqual([seeded.conversationId]);
    const thread = (await (
      await call("GET", `/imported-conversations/${seeded.conversationId}`)
    ).json()) as {
      messages: { body: string; note: boolean }[];
    };
    expect(thread.messages.map((one) => [one.body, one.note])).toEqual([
      ["Old refund question", false],
      ["Secret note", true],
    ]);
    const found = (await (await call("GET", "/conversations/search?q=refund")).json()) as {
      imported: { id: string }[];
    };
    expect(found.imported.map((one) => one.id)).toEqual([seeded.conversationId]);
    const listed = (await (await call("GET", "/imported-contacts")).json()) as {
      contacts: unknown[];
    };
    expect(listed.contacts).toEqual([]);

    const deleted = await call("DELETE", `/contacts/${started.visitorId}`);
    expect(deleted.status).toBe(200);
    expect((await rowsOf(space.id)).contacts).toBe(0);
  });

  test("equal message positions use thread order for the preview and reverse order for search", async () => {
    const { space, call } = await team();
    const { conversationId } = await seedHistory(space.id, { email: null, appUserId: null });
    await owner.insert(importedMessage).values(
      ["ffffffff-ffff-4fff-8fff-ffffffffffff", "00000000-0000-4000-8000-000000000000"].map(
        (id, index) => ({
          id,
          workspaceId: space.id,
          source: "crisp",
          sourceAccount: WEBSITE,
          sourceId: randomUUID(),
          conversationId,
          position: 0,
          side: "visitor" as const,
          body: index === 0 ? "tiebreak last" : "tiebreak first",
          createdAt: new Date(),
        }),
      ),
    );
    const thread = await call("GET", `/imported-conversations/${conversationId}`);
    expect(await thread.json()).toMatchObject({ conversation: { preview: "tiebreak first" } });
    const search = await call("GET", "/conversations/search?q=tiebreak");
    expect(await search.json()).toMatchObject({
      imported: [{ id: conversationId, preview: "tiebreak last" }],
    });
  });

  test("a message the tool removed or hid is not shown, and a thread with none left is not listed", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const seeded = await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi again");
    await owner.update(visitor).set({ email }).where(eq(visitor.id, started.visitorId));
    const emptied = (body: string) =>
      owner
        .update(importedMessage)
        .set({ body: "" })
        .where(and(eq(importedMessage.workspaceId, space.id), eq(importedMessage.body, body)));
    const listed = async () =>
      (
        (await (await call("GET", `/contacts/${started.visitorId}/imported`)).json()) as {
          conversations: { id: string; messageCount: number }[];
        }
      ).conversations;

    await emptied("Secret note");
    expect(await listed()).toEqual([
      expect.objectContaining({ id: seeded.conversationId, messageCount: 1 }),
    ]);
    const thread = (await (
      await call("GET", `/imported-conversations/${seeded.conversationId}`)
    ).json()) as { messages: { body: string }[] };
    expect(thread.messages.map((one) => one.body)).toEqual(["Old refund question"]);

    await emptied("Old refund question");
    expect(await listed()).toEqual([]);
  });

  test("an imported file downloads through its signed address only", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start(conversationsOnly);
    await runAll();
    const [conversation] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    const thread = (await (
      await call("GET", `/imported-conversations/${conversation?.id}`)
    ).json()) as {
      messages: { files: { url: string }[] }[];
    };
    const url = new URL(thread.messages.flatMap((one) => one.files)[0]?.url ?? "");
    const download = await app.request(`${url.pathname}${url.search}`);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(PDF);
    url.searchParams.set("signature", "0".repeat(64));
    expect((await app.request(`${url.pathname}${url.search}`)).status).toBeGreaterThanOrEqual(400);
  });

  test("only an imported contact that matches no visitor's email or user ID is listed", async () => {
    const { space, call } = await team();
    const other = await createWorkspace(owner, "Other", [SITE]);
    await owner.insert(visitor).values([
      { workspaceId: space.id, tokenHash: randomUUID(), email: "ANN@Example.com" },
      { workspaceId: space.id, userId: "u-bob" },
      { workspaceId: other.id, userId: "u-eve", email: "eve@example.com" },
    ]);
    const people = [
      { name: "same email", email: "ann@example.com", appUserId: null },
      { name: "same email, another ID", email: "ann@example.com", appUserId: "u-ann" },
      { name: "same ID", email: null, appUserId: "u-bob" },
      { name: "same ID, another email", email: "bob@example.com", appUserId: "u-bob" },
      { name: "another case of the ID", email: null, appUserId: "U-BOB" },
      { name: "in another workspace", email: "eve@example.com", appUserId: "u-eve" },
      { name: "neither", email: null, appUserId: null },
    ];
    await owner.insert(importedContact).values(
      people.map((one, at) => ({
        ...one,
        workspaceId: space.id,
        source: "crisp",
        sourceAccount: WEBSITE,
        sourceId: randomUUID(),
        createdAt: new Date(Date.UTC(2025, 0, 1, 0, at)),
      })),
    );
    const waiting = ["neither", "in another workspace", "another case of the ID"];
    const page = async (query: string) =>
      (await (await call("GET", `/imported-contacts?limit=2${query}`)).json()) as {
        contacts: { name: string }[];
        next: string | null;
        total?: number;
      };
    const first = await page("");
    expect(first).toMatchObject({ total: 3 });
    const second = await page(`&before=${encodeURIComponent(first.next ?? "")}`);
    expect(second.next).toBeNull();
    expect([...first.contacts, ...second.contacts].map((one) => one.name)).toEqual(waiting);
    const csv = await (await call("GET", "/contacts/export?imported=true")).text();
    const lines = csv.trim().split("\r\n").slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual(waiting);
  });

  test("the list of imported contacts never compares each one with every visitor", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const queries: { query: string; params: unknown[] }[] = [];
    const { pool } = database.connect("app", 1);
    const traced = drizzle(pool, {
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    await withWorkspace(traced, space.id, (tx) =>
      listImportedContacts(tx, space.id, undefined, undefined, 50, true),
    );
    const list = queries.filter((one) => one.query.includes('from "imported_contact"'));
    expect(list).toHaveLength(1);
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.workspace_id', $1, true)", [space.id]);
      // With so few rows any plan is cheap. This leaves a loop over pairs only where no other join works.
      await client.query("set local enable_nestloop = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        `explain ${list[0]?.query}`,
        list[0]?.params,
      );
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(text).not.toContain("Nested Loop");
      // Two rules, for the page and for the total.
      expect(text.match(/(Hash|Merge) (Right )?Anti Join/g)).toHaveLength(4);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  test("an imported contact without a live visitor is listed, and deleting it queues its files", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start(fullCrisp);
    await runAll();
    const listed = (await (await call("GET", "/imported-contacts?q=jo@")).json()) as {
      contacts: { id: string; email: string }[];
    };
    expect(listed.contacts.map((one) => one.email)).toEqual(["jo@example.com"]);
    expect(listed).toMatchObject({ total: 1 });
    const csv = await (await call("GET", "/contacts/export?imported=true&q=jo@")).text();
    expect(csv.trim().split("\r\n")).toEqual([
      expect.stringContaining("imported_at"),
      expect.stringContaining("jo@example.com"),
    ]);
    const empty = await (await call("GET", "/contacts/export?imported=true&q=missing")).text();
    expect(empty.trim().split("\r\n")).toHaveLength(1);
    const gone = await call("DELETE", `/imported-contacts/${listed.contacts[0]?.id}`);
    expect(gone.status).toBe(200);
    expect(await rowsOf(space.id)).toMatchObject({
      contacts: 0,
      conversations: 0,
      messages: 0,
      files: 0,
      liveMessages: 0,
    });
    expect(await queued(space.id)).toHaveLength(1);
  });
});

describe("a deleted workspace", () => {
  test("its purge removes the imported history and jobs, and queues the imported files", async () => {
    const { space, email, start } = await team();
    crisp(email);
    await start(fullCrisp);
    await runAll();
    const [file] = await owner
      .select()
      .from(importedFile)
      .where(eq(importedFile.workspaceId, space.id));
    const strayKey = `${space.id}/import-${randomUUID()}`;
    const [job] = await owner.select().from(importJob).where(eq(importJob.workspaceId, space.id));
    await owner
      .insert(importStagedFile)
      .values({ workspaceId: space.id, storageKey: strayKey, jobId: job?.id ?? "" });
    await owner.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, space.id));
    await purgeDeletedWorkspaces(database.connect("worker").db);
    expect(await rowsOf(space.id)).toMatchObject({
      contacts: 0,
      conversations: 0,
      messages: 0,
      files: 0,
    });
    expect(await owner.select().from(importJob).where(eq(importJob.workspaceId, space.id))).toEqual(
      [],
    );
    expect(await queued(space.id)).toEqual(expect.arrayContaining([file?.storageKey, strayKey]));
  });
});

describe("a contact's delete", () => {
  test("keeps an imported contact with the same email but another confirmed user ID", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const otherPerson = await seedHistory(space.id, { email, appUserId: "user-2" });
    await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi");
    await owner
      .update(visitor)
      .set({ email, userId: "user-1", tokenHash: null })
      .where(eq(visitor.id, started.visitorId));
    const listed = await call("GET", "/imported-contacts");
    expect(await listed.json()).toMatchObject({
      total: 1,
      contacts: [{ id: otherPerson.contactId }],
    });
    const csv = await (await call("GET", "/contacts/export?imported=true")).text();
    expect(csv).toContain("user-2");
    expect((await call("DELETE", `/contacts/${started.visitorId}`)).status).toBe(200);
    const left = await owner
      .select({ id: importedContact.id })
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(left.map((one) => one.id)).toEqual([otherPerson.contactId]);
  });
});

describe("a long imported thread", () => {
  test("pages with a cursor and loses no message", async () => {
    const { space, call } = await team();
    const seeded = await seedHistory(space.id, { email: null, appUserId: null });
    await owner.insert(importedMessage).values(
      Array.from({ length: 200 }, (_, index) => ({
        workspaceId: space.id,
        source: "crisp",
        sourceAccount: WEBSITE,
        sourceId: randomUUID(),
        conversationId: seeded.conversationId,
        position: 100 + index,
        side: "visitor" as const,
        body: `m${index}`,
        createdAt: new Date(Date.UTC(2025, 0, 2, 0, 0, index)),
      })),
    );
    const read = async (after: string | null) =>
      (await (
        await call(
          "GET",
          `/imported-conversations/${seeded.conversationId}${after === null ? "" : `?after=${encodeURIComponent(after)}`}`,
        )
      ).json()) as { messages: { body: string }[]; next: string | null };
    const first = await read(null);
    expect(first.messages).toHaveLength(200);
    expect(first.next).not.toBeNull();
    const rest = await read(first.next);
    expect(rest.messages.map((one) => one.body)).toEqual(["m198", "m199"]);
    expect(rest.next).toBeNull();
  });

  test("a cursor that is no position and message ID is refused with 400", async () => {
    const { space, call } = await team();
    const seeded = await seedHistory(space.id, { email: null, appUserId: null });
    for (const after of [
      "oops",
      `oops:${randomUUID()}`,
      `9223372036854775808:${randomUUID()}`,
      `-9223372036854775809:${randomUUID()}`,
      `1:${"-".repeat(36)}`,
    ]) {
      const query = `?after=${encodeURIComponent(after)}`;
      expect(
        (await call("GET", `/imported-conversations/${seeded.conversationId}${query}`)).status,
      ).toBe(400);
    }
    const largest = `?after=${encodeURIComponent(`9223372036854775807:${randomUUID()}`)}`;
    expect(
      (await call("GET", `/imported-conversations/${seeded.conversationId}${largest}`)).status,
    ).toBe(200);
  });
});
