import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  conversationsOnly,
  crisp,
  db,
  owner,
  rowsOf,
  runAll,
  runner,
  team,
  tool,
} from "../../test/imports.ts";
import { SITE } from "../../test/visitors.ts";
import {
  importedContact,
  importedConversation,
  importedMessage,
  importedParticipant,
} from "../db/schema.ts";
import { withWorkspace } from "../db/tenant.ts";
import { NO_LIMITS } from "../limits.ts";
import { createWorkspace } from "../workspaces.ts";
import { type Imported, UNKNOWN } from "./source.ts";
import { type JobScope, writePage } from "./writer.ts";

describe("Import again", () => {
  const contact = (sourceId: string): Imported => ({
    ...contactItem(sourceId),
    name: sourceId,
    appUserId: `app-${sourceId}`,
  });
  const thread = (contactSourceId: string, others: string[]): Imported => ({
    kind: "conversation",
    sourceId: "t1",
    contactSourceId,
    participantSourceIds: others,
    subject: null,
    labels: [],
    startedAt: new Date("2025-01-01T10:00:00Z"),
    endedAt: null,
  });
  const said = (body: string, note: boolean): Extract<Imported, { kind: "message" }> => ({
    kind: "message",
    sourceId: "t1/m1",
    conversationSourceId: "t1",
    position: 1,
    side: "teammate",
    authorName: null,
    teammateSourceId: null,
    body: { text: body },
    note,
    createdAt: new Date("2025-01-01T10:01:00Z"),
    files: [],
  });

  test("takes the thread's current contact, people, text and privacy", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: `app-${randomUUID()}`,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: true },
    };
    const write = (items: Imported[]) =>
      withWorkspace(db, space.id, (tx) => writePage(tx, scope, items, [], NO_LIMITS));
    const people = ["a", "b", "c"].map(contact);
    expect((await write([...people, thread("a", []), said("Hello", false)])).counts).toEqual({
      contacts: 3,
      conversations: 1,
      messages: 1,
    });
    await write([thread("b", ["c"]), said("Edited", true)]);

    const ids = new Map(
      (
        await owner
          .select({ id: importedContact.id, sourceId: importedContact.sourceId })
          .from(importedContact)
          .where(eq(importedContact.workspaceId, space.id))
      ).map((row) => [row.sourceId, row.id]),
    );
    const [row] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    expect(row).toMatchObject({ contactId: ids.get("b") });
    const listed = await owner
      .select({ contactId: importedParticipant.contactId })
      .from(importedParticipant)
      .where(eq(importedParticipant.workspaceId, space.id));
    expect(listed).toEqual([{ contactId: ids.get("c") }]);
    const [message1] = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(message1).toMatchObject({ body: "Edited", note: true });

    await write([thread("b", [])]);
    expect(
      await owner
        .select()
        .from(importedParticipant)
        .where(eq(importedParticipant.workspaceId, space.id)),
    ).toEqual([]);
  });

  test("an explicit attachment removal keeps the message and other files, including in another account", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "zendesk",
      sourceAccount: "first",
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: false },
    };
    const files = ["one", "two"].map((id) => ({
      sourceId: `t1/m1/${id}`,
      name: `${id}.pdf`,
      url: `https://files.test/${id}.pdf`,
    }));
    const items: Imported[] = [
      contact("a"),
      thread("a", []),
      { ...said("See attached", false), files },
    ];
    const staged = (account: string) =>
      files.map((ref) => ({
        ref,
        messageSourceId: "t1/m1",
        storageKey: `${space.id}/${account}/${ref.name}`,
        contentType: "application/pdf",
        byteSize: 10,
        name: ref.name,
      }));
    await withWorkspace(db, space.id, async (tx) => {
      await writePage(tx, scope, items, staged("first"), NO_LIMITS);
      await writePage(tx, { ...scope, sourceAccount: "other" }, items, staged("other"), NO_LIMITS);
      const removal: Imported = { kind: "removedFile", sourceId: "t1/m1/one" };
      const written = await writePage(tx, scope, [removal], [], NO_LIMITS);
      expect(written.unused).toEqual([`${space.id}/first/one.pdf`]);
      expect((await writePage(tx, scope, [removal], [], NO_LIMITS)).unused).toEqual([]);
    });
    expect(await rowsOf(space.id)).toMatchObject({ files: 3, messages: 2 });
    const messages = await owner
      .select({ body: importedMessage.body })
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(messages.map((row) => row.body)).toEqual(["See attached", "See attached"]);
  });

  test("a removed message loses its text and files, which are queued for deletion", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: `app-${randomUUID()}`,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: false },
    };
    const storageKey = `${space.id}/import-${randomUUID()}`;
    const file = { sourceId: "t1/m1/0", name: "card.png", url: "https://files.test/card.png" };
    const withFile: Imported = { ...said("My card is 4242", false), files: [file] };
    const staged = {
      ref: file,
      messageSourceId: "t1/m1",
      storageKey,
      contentType: "image/webp",
      byteSize: 10,
      name: null,
    };
    await withWorkspace(db, space.id, async (tx) => {
      await writePage(tx, scope, [contact("a"), thread("a", []), withFile], [staged], NO_LIMITS);
    });
    const written = await withWorkspace(db, space.id, (tx) =>
      writePage(tx, scope, [{ kind: "removedMessage", sourceId: "t1/m1" }], [], NO_LIMITS),
    );
    expect(written.unused).toEqual([storageKey]);
    const [kept] = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(kept?.body).toBe("");
    expect((await rowsOf(space.id)).files).toBe(0);
  });

  test("a Yes writes the tool's user ID as it comes, and keeps it only where the tool does not report it, and a No clears it", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope = (appUserIdsConfirmed: boolean): JobScope => ({
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: "same-app",
      options: { bring: ["contacts"], teammates: {}, appUserIdsConfirmed },
    });
    const write = (confirmed: boolean, item: Imported) =>
      withWorkspace(db, space.id, (tx) => writePage(tx, scope(confirmed), [item], [], NO_LIMITS));
    const appUserId = async () => {
      const [row] = await owner
        .select({ appUserId: importedContact.appUserId })
        .from(importedContact)
        .where(eq(importedContact.workspaceId, space.id));
      return row?.appUserId;
    };
    await write(true, contact("a"));
    expect(await appUserId()).toBe("app-a");
    await write(true, { ...contactItem("a"), appUserId: UNKNOWN });
    expect(await appUserId()).toBe("app-a");
    await write(true, contactItem("a"));
    expect(await appUserId()).toBeNull();
    await write(true, contact("a"));
    await write(false, contact("a"));
    expect(await appUserId()).toBeNull();
  });

  test("retries a file that did not fit, and keeps a file it has", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    await start(conversationsOnly);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect((await rowsOf(space.id)).files).toBe(0);
    const again = await start(conversationsOnly);
    await runAll();
    expect(await job(again.id)).toMatchObject({ status: "done", counts: { files: 1 } });
    expect((await rowsOf(space.id)).files).toBe(1);
    const downloads = () => tool.seen.filter((one) => one.url === "https://files.crisp.test/r.pdf");
    const before = downloads().length;
    await start(conversationsOnly);
    await runAll();
    expect(downloads().length).toBe(before);
    expect((await rowsOf(space.id)).files).toBe(1);
  });

  test("a summary name the archive cannot hold is cut, so the export restores", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "csv",
      sourceAccount: "file",
      options: { bring: ["savedReplies", "contacts"], teammates: {}, appUserIdsConfirmed: false },
    };
    const written = await withWorkspace(db, space.id, (tx) =>
      writePage(
        tx,
        scope,
        [
          { kind: "savedReply", shortcut: "x".repeat(1001), text: "Hi" },
          { kind: "skipped", name: "y".repeat(5000), reason: "no_identity" },
          {
            kind: "contact",
            sourceId: "c1",
            email: "jo@example.com",
            name: null,
            appUserId: null,
            attributes: { ["k".repeat(500)]: "v".repeat(5000) },
            createdAt: null,
          },
          contactItem("z".repeat(1001)),
          thread("z".repeat(1001), []),
          thread("", []),
        ],
        [],
        NO_LIMITS,
      ),
    );
    expect((await rowsOf(space.id)).conversations).toBe(0);
    expect(written.skipped.map((one) => one.name.length)).toEqual([200, 200]);
    const people = await owner
      .select()
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(people).toHaveLength(1);
    const [[name, value] = []] = Object.entries(people[0]?.attributes ?? {});
    expect([name?.length, value?.length]).toEqual([100, 1000]);
  });
});

const contactItem = (sourceId: string): Extract<Imported, { kind: "contact" }> => ({
  kind: "contact",
  sourceId,
  email: null,
  name: null,
  appUserId: null,
  attributes: {},
  createdAt: null,
});
