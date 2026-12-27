import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AwsClient } from "aws4fetch";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { S3 } from "../test/env.ts";
import { jpeg, noise, png } from "../test/images.ts";
import { fromOwnAddress } from "../test/requests.ts";
import { newVisitor as createVisitor, SITE as ORIGIN, widgetHeaders } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { visitor, widgetSettings, workspace } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { appendMessage, ConversationClosedError } from "./messages.ts";
import { localStore, type ObjectStore, s3Store, smallKey } from "./storage.ts";
import {
  createUploads,
  MAX_BYTES,
  MAX_FILE_BYTES,
  MAX_UPLOADS_PER_ADDRESS,
  type Uploads,
} from "./uploads.ts";
import { purgeDeletedWorkspaces } from "./workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const PUBLIC_URL = "https://chat.example.com";
const logger = pino({ level: "silent" });
const ok = async () => {};

/** The smallest bytes each allowed type accepts: its signature, where it has one. */
const zip = Buffer.from("PK\x03\x04 a zip's entries", "latin1");
const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
const movie = Buffer.from("\x00\x00\x00\x18ftypisom", "latin1");
const ALLOWED = {
  pdf: Buffer.from("%PDF-1.7\n%%EOF\n"),
  txt: Buffer.from("Order 1042 never arrived."),
  csv: Buffer.from("order,total\n1042,19.90\n"),
  log: Buffer.from("12:00:01 ERROR checkout failed\n"),
  json: Buffer.from('{"order":1042}'),
  zip,
  docx: zip,
  xlsx: zip,
  pptx: zip,
  odt: zip,
  ods: zip,
  doc: ole,
  xls: ole,
  ppt: ole,
  mp4: movie,
  mov: movie,
};

let database: TestDatabase;
let db: Database;
let owner: Database;
let worker: Database;
let a: NewWorkspace;
let b: NewWorkspace;
let directory: string;

function trackWrites(store: ObjectStore) {
  const keys: string[] = [];
  const put: ObjectStore["put"] = (key, ...args) => {
    keys.push(key);
    return store.put(key, ...args);
  };
  return { keys, put };
}

async function s3ForTest() {
  const bucket = `dinghy-test-${crypto.randomUUID().slice(0, 8)}`;
  const client = new AwsClient({
    accessKeyId: S3.accessKeyId,
    secretAccessKey: S3.secretAccessKey,
    region: S3.region,
    service: "s3",
  });
  const created = await client.fetch(`${S3.endpoint}/${bucket}`, { method: "PUT" });
  if (!created.ok) throw new Error(`Could not create the bucket: ${created.status}`);
  const store = s3Store({ ...S3, bucket });
  const { keys, put } = trackWrites(store);
  return {
    store: { ...store, put },
    async cleanup() {
      await Promise.all(keys.map((key) => store.delete(key)));
      const removed = await client.fetch(`${S3.endpoint}/${bucket}`, { method: "DELETE" });
      if (!removed.ok) throw new Error(`Could not delete the bucket: ${removed.status}`);
    },
  };
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  // One connection each, because test files share the server's connection limit.
  owner = database.connect("migrator", 1).db;
  worker = database.connect("worker", 1).db;
  a = await createWorkspace(db, "A", [ORIGIN]);
  b = await createWorkspace(db, "B", [ORIGIN]);
  directory = await mkdtemp(join(tmpdir(), "dinghy-uploads-"));
}, 30_000);

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

describe.each([
  ["local storage", async () => ({ store: localStore(directory), cleanup: undefined })],
  ["S3-compatible storage", s3ForTest],
])("with %s", (_name, makeStore) => {
  let store: ObjectStore;
  let uploads: Uploads;
  let app: App;

  const newVisitor = async (key = a.publicKey) => (await createVisitor(app, key)).token;
  const keyOf = (url: string) => new URL(url).pathname.split("/").slice(3).join("/");
  const appWith = (changed: Partial<ObjectStore>, now = Date.now) =>
    createApp({
      db,
      logger,
      checks: { postgres: ok, valkey: ok },
      uploads: createUploads({
        store: { ...store, ...changed },
        now,
        secret: "a-test-secret",
        publicUrl: PUBLIC_URL,
      }),
    });

  const upload = (
    token: string,
    body: Uint8Array | undefined,
    clientId: string = crypto.randomUUID(),
    server = app,
  ) =>
    server.request(`/v1/widget/${a.publicKey}/uploads?clientId=${clientId}`, {
      method: "POST",
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: body as Uint8Array<ArrayBuffer> }),
    });

  interface Sent {
    id: string;
    kind: string;
    body: string | null;
    attachment: {
      type: "image";
      url: string;
      previewUrl?: string;
      width: number;
      height: number;
    };
  }

  const uploadFile = (token: string, body: Uint8Array, filename?: string, key = a.publicKey) =>
    app.request(
      `/v1/widget/${key}/uploads?clientId=${crypto.randomUUID()}${filename === undefined ? "" : `&filename=${encodeURIComponent(filename)}`}`,
      {
        method: "POST",
        headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
        body: body as Uint8Array<ArrayBuffer>,
      },
    );

  interface SentFile {
    id: string;
    attachment: { type: "file"; name: string; size: number; url: string };
  }

  const fetchFile = (url: string) => app.request(url.replace(PUBLIC_URL, ""));

  const exists = async (key: string) => {
    const stream = await store.get(key);
    await stream?.cancel();
    return stream !== null;
  };

  beforeAll(async () => {
    const fixture = await makeStore();
    store = fixture.store;
    uploads = createUploads({ store, secret: "a-test-secret", publicUrl: PUBLIC_URL });
    app = createApp({ db, uploads, logger, checks: { postgres: ok, valkey: ok } });
    return fixture.cleanup;
  });

  test("a valid image becomes a message, and its signed URL serves the re-encoded bytes", async () => {
    const response = await upload(await newVisitor(), await png());
    expect(response.status).toBe(201);
    const sent = (await response.json()) as Sent;
    expect(sent).toMatchObject({ kind: "image", body: null });
    expect(sent.attachment).toMatchObject({ type: "image", width: 40, height: 20 });
    expect(sent.attachment.url.startsWith(PUBLIC_URL)).toBe(true);
    const file = await fetchFile(sent.attachment.url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("content-security-policy")).toContain("sandbox");
    // The app reads the file to save it on the device.
    expect(file.headers.get("access-control-allow-origin")).toBe("*");
    const metadata = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect(metadata.format).toBe("png");
  });

  test("a reply to an image carries it, with a signed URL that serves it", async () => {
    const token = await newVisitor();
    const sent = (await (await upload(token, await png())).json()) as Sent;
    const response = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: widgetHeaders(ORIGIN, token),
      body: JSON.stringify({
        clientId: crypto.randomUUID(),
        body: "This one",
        replyToMessageId: sent.id,
      }),
    });
    expect(response.status).toBe(201);
    const { replyTo } = (await response.json()) as { replyTo: { image: { url: string } } };
    expect(replyTo).toMatchObject({
      id: sent.id,
      text: "",
      hasImage: true,
      image: { url: expect.any(String), width: 40, height: 20 },
    });
    expect((await fetchFile(replyTo.image.url)).headers.get("content-type")).toBe("image/png");
  });

  test("a retry returns the original and leaves one object", async () => {
    const token = await newVisitor();
    const { keys, put } = trackWrites(store);
    const watching = appWith({ put });
    const bytes = await png();
    const send = () => upload(token, bytes, "retry-image", watching);
    const initial = await send();
    expect(initial.status).toBe(201);
    const first = (await initial.json()) as Sent;
    const second = await send();
    expect(second.status).toBe(200);
    expect(((await second.json()) as Sent).id).toBe(first.id);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keyOf(first.attachment.url));
    expect(await Promise.all(keys.map(exists))).toEqual([true, false]);
    expect((await fetchFile(first.attachment.url)).status).toBe(200);
  });

  describe("the small copy of a large picture", () => {
    let photo: Buffer;
    beforeAll(async () => {
      photo = await jpeg(2000, 1500);
    });
    const sendPhoto = async () =>
      (await (await upload(await newVisitor(), photo)).json()) as Sent & {
        attachment: { previewUrl: string };
      };

    test("the preview URL serves it, and the URL still serves the full picture", async () => {
      const { attachment: shown } = await sendPhoto();
      expect(shown).toMatchObject({ width: 2000, height: 1500 });
      const small = await fetchFile(shown.previewUrl);
      expect(small.status).toBe(200);
      const full = await fetchFile(shown.url);
      expect(full.headers.get("content-type")).toBe("image/jpeg");
      const headersOf = (response: Response) => {
        const {
          "content-type": type,
          "content-length": _length,
          "x-request-id": _id,
          ...rest
        } = Object.fromEntries(response.headers);
        return { type, rest };
      };
      expect(headersOf(small)).toEqual({ type: "image/webp", rest: headersOf(full).rest });
      const [smallBytes, fullBytes] = [await small.arrayBuffer(), await full.arrayBuffer()];
      expect(await sharp(Buffer.from(smallBytes)).metadata()).toMatchObject({ width: 900 });
      expect(await sharp(Buffer.from(fullBytes)).metadata()).toMatchObject({ width: 2000 });
      expect(smallBytes.byteLength).toBeLessThan(fullBytes.byteLength / 2);
      const head = await app.request(shown.previewUrl.replace(PUBLIC_URL, ""), { method: "HEAD" });
      expect(head.headers.get("content-type")).toBe("image/webp");
    });

    test("it needs the same signature and expiry, and any other size is the full picture", async () => {
      const { previewUrl } = (await sendPhoto()).attachment;
      for (const [name, value, status, type] of [
        ["signature", "forged", 404, "application/json"],
        ["expires", "1", 404, "application/json"],
        ["size", "huge", 200, "image/jpeg"],
      ] as const) {
        const url = new URL(previewUrl);
        url.searchParams.set(name, value);
        const response = await fetchFile(url.toString());
        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toContain(type);
        await response.body?.cancel();
      }
    });

    test("a store without it, or that fails to read it, serves the full picture", async () => {
      const { previewUrl } = (await sendPhoto()).attachment;
      for (const answer of [
        () => Promise.resolve(null),
        () => Promise.reject(new Error("The store timed out")),
      ]) {
        const restored = appWith({
          get: (key) => (key.endsWith(smallKey("")) ? answer() : store.get(key)),
        });
        const response = await restored.request(previewUrl.replace(PUBLIC_URL, ""));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/jpeg");
        await response.body?.cancel();
      }
    });

    test("deleting the picture deletes it too", async () => {
      const key = keyOf((await sendPhoto()).attachment.url);
      expect([await exists(key), await exists(smallKey(key))]).toEqual([true, true]);
      await store.delete(key);
      expect([await exists(key), await exists(smallKey(key))]).toEqual([false, false]);
    });

    test("a retry leaves the first upload's 2 objects and none of its own", async () => {
      const { keys, put } = trackWrites(store);
      const watching = appWith({ put });
      const token = await newVisitor();
      const send = () => upload(token, photo, "retry-photo", watching);
      const key = keyOf(((await (await send()).json()) as Sent).attachment.url);
      expect((await send()).status).toBe(200);
      expect(keys).toHaveLength(4);
      const left = [];
      for (const one of keys) if (await exists(one)) left.push(one);
      // The copy goes first, so nothing follows the full picture's write under its key.
      expect(left).toEqual([smallKey(key), key]);
    });

    test("a store that refuses it does not fail the upload", async () => {
      const refusing = appWith({
        put: (key, bytes, type) =>
          key.endsWith(smallKey(""))
            ? Promise.reject(new Error("The store is full"))
            : store.put(key, bytes, type),
      });
      const response = await refusing.request(
        `/v1/widget/${a.publicKey}/uploads?clientId=no-copy`,
        {
          method: "POST",
          headers: { origin: ORIGIN, authorization: `Bearer ${await newVisitor()}` },
          body: photo as Uint8Array<ArrayBuffer>,
        },
      );
      expect(response.status).toBe(201);
      const { attachment: shown } = (await response.json()) as Sent;
      expect(shown).not.toHaveProperty("previewUrl");
      const full = await fetchFile(shown.url);
      expect(full.status).toBe(200);
      await full.body?.cancel();
    });

    test("an upload whose full picture cannot be stored leaves no copy", async () => {
      let copy = "";
      const failing = createUploads({
        store: {
          ...store,
          put: (key, bytes, type) => {
            if (!key.endsWith(smallKey(""))) return Promise.reject(new Error("The store is full"));
            copy = key;
            return store.put(key, bytes, type);
          },
        },
        secret: "s",
        publicUrl: PUBLIC_URL,
      });
      await expect(
        failing.receiveBytes(photo, a.id, async () => ({ created: true }), null),
      ).rejects.toThrow("The store is full");
      expect(copy).not.toBe("");
      await vi.waitFor(async () => expect(await exists(copy)).toBe(false));
    });

    test("a picture that is small already has no preview URL", async () => {
      const sent = (await (await upload(await newVisitor(), await png())).json()) as Sent;
      expect(sent.attachment).not.toHaveProperty("previewUrl");
    });
  });

  test.each([
    ["no body", undefined, 400],
    ["text", new TextEncoder().encode("not an image"), 400],
    ["an SVG", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 400],
  ])("%s is refused", async (_name, body, status) => {
    expect((await upload(await newVisitor(), body)).status).toBe(status);
  });

  test("an upload over 10 MB is refused with the widget origin", async () => {
    const response = await upload(await newVisitor(), new Uint8Array(MAX_FILE_BYTES + 1));
    expect(response.status).toBe(413);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  test("an image over 5 MB is refused, whatever its name", async () => {
    const big = Buffer.alloc(MAX_BYTES + 1);
    (await png()).copy(big);
    const response = await uploadFile(await newVisitor(), big, "big.pdf");
    expect(response.status).toBe(413);
  });

  describe("files", () => {
    test.each(Object.entries(ALLOWED))(
      "a %s is stored as it came, and only downloads",
      async (extension, bytes) => {
        const response = await uploadFile(
          await newVisitor(),
          bytes,
          `Notes.${extension.toUpperCase()}`,
        );
        expect(response.status).toBe(201);
        const sent = (await response.json()) as SentFile;
        expect(sent).toMatchObject({
          kind: "file",
          body: null,
          attachment: { type: "file", name: `Notes.${extension}`, size: bytes.length },
        });
        const download = await fetchFile(sent.attachment.url);
        expect(download.status).toBe(200);
        expect(download.headers.get("content-type")).toBe("application/octet-stream");
        expect(download.headers.get("content-disposition")).toBe(
          `attachment; filename="Notes.${extension}"; filename*=UTF-8''Notes.${extension}`,
        );
        expect(download.headers.get("x-content-type-options")).toBe("nosniff");
        expect(download.headers.get("content-security-policy")).toContain("sandbox");
        expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
      },
    );

    test.each([
      [
        "an SVG named .pdf",
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        "a.pdf",
      ],
      ["HTML named .docx", "<!doctype html><script>alert(1)</script>", "a.docx"],
      ["a type outside the list", '<svg xmlns="http://www.w3.org/2000/svg"/>', "logo.svg"],
      ["an executable", "MZ\x90\x00", "setup.exe"],
      ["a file with no name", "%PDF-1.7", undefined],
    ])("%s is refused with the list of types", async (_name, text, filename) => {
      const response = await uploadFile(await newVisitor(), Buffer.from(text), filename);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "type_not_allowed", message: expect.stringContaining("PDF, TXT, CSV") },
      });
    });

    test("HTML named .txt has no signature to check, so it only ever downloads", async () => {
      const page = Buffer.from("<!doctype html><script>alert(1)</script>");
      const sent = (await (
        await uploadFile(await newVisitor(), page, "page.txt")
      ).json()) as SentFile;
      const download = await fetchFile(sent.attachment.url);
      expect(download.headers.get("content-type")).toBe("application/octet-stream");
      expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(download.headers.get("content-security-policy")).toContain("sandbox");
    });

    test("an image named as a file is still an image, encoded again", async () => {
      const response = await uploadFile(await newVisitor(), await png(), "report.pdf");
      expect(response.status).toBe(201);
      const sent = (await response.json()) as Sent;
      expect(sent).toMatchObject({
        kind: "image",
        attachment: { type: "image", width: 40, height: 20 },
      });
      const shown = await fetchFile(sent.attachment.url);
      expect(shown.headers.get("content-type")).toBe("image/png");
      expect(shown.headers.get("content-disposition")).toBe("inline");
    });

    test("a name outside ASCII downloads under its own name, with a plain one for old clients", async () => {
      const sent = (await (
        await uploadFile(await newVisitor(), ALLOWED.pdf, "../Résumé (été)\u202e.pdf")
      ).json()) as SentFile;
      expect(sent.attachment.name).toBe("_Résumé (été)_.pdf");
      const download = await fetchFile(sent.attachment.url);
      expect(download.headers.get("content-disposition")).toBe(
        `attachment; filename="_R_sum_ (_t_)_.pdf"; filename*=UTF-8''_R%C3%A9sum%C3%A9%20%28%C3%A9t%C3%A9%29_.pdf`,
      );
    });

    test("with Visitors can send files off, a visitor's file is refused and an image still goes", async () => {
      const closed = await createWorkspace(db, "Images only", [ORIGIN]);
      await withWorkspace(db, closed.id, (tx) =>
        tx
          .update(widgetSettings)
          .set({ visitorFiles: false })
          .where(eq(widgetSettings.workspaceId, closed.id)),
      );
      const token = await newVisitor(closed.publicKey);
      const refused = await uploadFile(token, ALLOWED.pdf, "notes.pdf", closed.publicKey);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: { code: "not_an_image" } });
      expect((await uploadFile(token, await png(), "photo.png", closed.publicKey)).status).toBe(
        201,
      );
    });
  });

  test("an upload with no token or from another site is refused", async () => {
    expect((await upload("dbt_wrong", await png())).status).toBe(401);
    const response = await app.request(`/v1/widget/${a.publicKey}/uploads?clientId=x`, {
      method: "POST",
      headers: { origin: "https://evil.example.com" },
      body: (await png()) as Uint8Array<ArrayBuffer>,
    });
    expect(response.status).toBe(403);
  });

  test("a bad client ID is refused", async () => {
    expect((await upload(await newVisitor(), await png(), "a b")).status).toBe(400);
  });

  describe("when a commit fails", () => {
    const attempt = async (error: Error) => {
      const { keys, put } = trackWrites(store);
      const failing = createUploads({
        store: { ...store, put },
        secret: "s",
        publicUrl: PUBLIC_URL,
      });
      await expect(
        failing.receive(
          new Request("http://x", { method: "POST", body: await png() }),
          a.id,
          () => Promise.reject(error),
          randomUUID(),
          null,
        ),
      ).rejects.toBe(error);
      return keys[0] ?? "";
    };

    test("a known rollback leaves no object", async () => {
      await expect(exists(await attempt(new ConversationClosedError()))).resolves.toBe(false);
    });

    test("a commit that the database refused leaves no object", async () => {
      const refused = Object.assign(new Error("duplicate key"), { code: "23505" });
      await expect(exists(await attempt(refused))).resolves.toBe(false);
    });

    test("a commit whose connection dropped keeps the object, because it may have landed", async () => {
      const dropped = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
      await expect(exists(await attempt(dropped))).resolves.toBe(true);
      const wrapped = new Error("Failed query", {
        cause: new Error("Connection terminated unexpectedly"),
      });
      await expect(exists(await attempt(wrapped))).resolves.toBe(true);
      // Drizzle's ROLLBACK after the drop replaces the first error with this one.
      const rollback = new Error("Client has encountered a connection error and is not queryable");
      await expect(exists(await attempt(rollback))).resolves.toBe(true);
    });

    test("a commit that could not reach the database leaves no object", async () => {
      const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      await expect(exists(await attempt(refused))).resolves.toBe(false);
    });

    test("an upload that a workspace's purge overtakes leaves no object", async () => {
      const doomed = await createWorkspace(db, "Doomed", [ORIGIN]);
      const visitorId = await withWorkspace(db, doomed.id, async (tx) => {
        const [row] = await tx
          .insert(visitor)
          .values({ workspaceId: doomed.id, userId: "v" })
          .returning({ id: visitor.id });
        return row?.id ?? "";
      });
      let stored = "";
      // The owner deletes the workspace, and the worker purges it, while the image is stored.
      const racing: ObjectStore = {
        ...store,
        put: async (key, bytes, type) => {
          await store.put(key, bytes, type);
          stored = key;
          await owner
            .update(workspace)
            .set({ deletedAt: new Date() })
            .where(eq(workspace.id, doomed.id));
          await purgeDeletedWorkspaces(worker);
        },
      };
      const racingImages = createUploads({ store: racing, secret: "s", publicUrl: PUBLIC_URL });
      await expect(
        racingImages.receive(
          new Request("http://x", { method: "POST", body: await png() }),
          doomed.id,
          (attachment) =>
            withWorkspace(db, doomed.id, (tx) =>
              appendMessage(
                tx,
                doomed.id,
                { kind: "visitor", visitorId },
                { clientId: "c", attachment },
              ),
            ),
          randomUUID(),
          null,
        ),
      ).rejects.toThrow();
      expect(stored).not.toBe("");
      await expect(exists(stored)).resolves.toBe(false);
    });
  });

  describe("signed URLs", () => {
    let sent: Sent;
    beforeAll(async () => {
      sent = (await (await upload(await newVisitor(), await png())).json()) as Sent;
    });
    const parts = () => new URL(sent.attachment.url);

    test("HEAD answers the headers and opens no file", async () => {
      let opened = 0;
      const counting = appWith({
        get: (key) => {
          opened++;
          return store.get(key);
        },
      });
      const response = await counting.request(sent.attachment.url.replace(PUBLIC_URL, ""), {
        method: "HEAD",
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(opened).toBe(0);
    });

    test("a failed read answers 503, not the 404 of an expired URL", async () => {
      const failing = appWith({ get: () => Promise.reject(new Error("The store timed out")) });
      const response = await failing.request(sent.attachment.url.replace(PUBLIC_URL, ""));
      expect(response.status).toBe(503);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    });

    test("a changed signature fails", async () => {
      const url = parts();
      url.searchParams.set("signature", "forged");
      expect((await fetchFile(url.toString())).status).toBe(404);
    });

    test("a later expiry fails, because the signature covers it", async () => {
      const url = parts();
      url.searchParams.set("expires", String(Math.floor(Date.now() / 1000) + 99_999));
      expect((await fetchFile(url.toString())).status).toBe(404);
    });

    test("an image keeps its URL for minutes, so the browser's cache serves it again", () => {
      const [workspaceId = "", attachmentId = ""] = parts().pathname.split("/").slice(3);
      const start = Date.parse("2026-11-08T12:00:00Z");
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(start);
        const first = uploads.url(workspaceId, attachmentId);
        vi.setSystemTime(start + 4 * 60_000 + 59_000);
        expect(uploads.url(workspaceId, attachmentId)).toBe(first);
        // Even the last moment of its bucket hands out a URL with 15 minutes left.
        const expires = Number(new URL(first).searchParams.get("expires"));
        expect(expires * 1000 - Date.now()).toBeGreaterThanOrEqual(15 * 60_000);
        vi.setSystemTime(start + 5 * 60_000);
        expect(uploads.url(workspaceId, attachmentId)).not.toBe(first);
      } finally {
        vi.useRealTimers();
      }
    });

    test("the same signed URL stops working after it expires", async () => {
      let now = Date.now();
      const timed = appWith({}, () => now);
      const url = parts();
      const get = () => timed.request(url.pathname + url.search);
      const valid = await get();
      expect(valid.status).toBe(200);
      await valid.body?.cancel();
      now = Number(url.searchParams.get("expires")) * 1000 + 1;
      const gone = await get();
      expect(gone.status).toBe(404);
      expect(gone.headers.get("access-control-allow-origin")).toBe("*");
    });

    test("a signature for one image does not open another", async () => {
      const other = (await (await upload(await newVisitor(), await png())).json()) as Sent;
      const url = parts();
      const [workspaceId] = url.pathname.split("/").slice(3);
      const otherId = new URL(other.attachment.url).pathname.split("/").at(-1);
      url.pathname = `/v1/files/${workspaceId}/${otherId}`;
      expect((await fetchFile(url.toString())).status).toBe(404);
    });

    test("a signature cannot move to another workspace", async () => {
      const url = parts();
      const attachmentId = url.pathname.split("/").at(-1);
      url.pathname = `/v1/files/${b.id}/${attachmentId}`;
      expect((await fetchFile(url.toString())).status).toBe(404);
    });

    test("a malformed path is a 404, not a server error", async () => {
      expect(
        (await app.request("/v1/files/not-a-uuid/also-not?expires=1&signature=x")).status,
      ).toBe(404);
    });
  });

  test("a visitor gets no URL for an image in another conversation", async () => {
    const owner = await newVisitor();
    const sent = (await (await upload(owner, await png())).json()) as Sent;
    const other = await newVisitor();
    const history = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      headers: { origin: ORIGIN, authorization: `Bearer ${other}` },
    });
    expect(history.status).toBe(200);
    const data = await history.json();
    expect(data).toMatchObject({ messages: [] });
    expect(JSON.stringify(data)).not.toContain(new URL(sent.attachment.url).pathname);
  });
});

describe("uploads that stall or crawl", () => {
  const uploads = () =>
    createUploads({
      store: localStore(directory),
      secret: "s",
      publicUrl: PUBLIC_URL,
      readIdleMs: 150,
    });

  /** A body that sends its chunks with a pause between them, and may never end. */
  const paced = (chunks: Uint8Array[], pauseMs: number, end = true) =>
    new Request("http://x", {
      method: "POST",
      duplex: "half",
      body: new ReadableStream({
        async pull(controller) {
          const chunk = chunks.shift();
          if (chunk !== undefined) {
            await new Promise((resolve) => setTimeout(resolve, pauseMs));
            controller.enqueue(chunk);
          } else if (end) {
            controller.close();
          }
        },
      }),
    } as RequestInit);

  const commit = async () => ({ created: true });

  test("one address cannot hold more uploads than its limit, and another still can", async () => {
    const shared = uploads();
    const address = "198.51.100.7";
    const stalled = Array.from({ length: MAX_UPLOADS_PER_ADDRESS }, () =>
      shared.receive(paced([], 0, false), a.id, commit, address, null),
    );
    const body = await png();
    const request = () => new Request("http://x", { method: "POST", body });
    // Another workspace does not help, because the budget this protects is shared by all of them.
    expect(await shared.receive(request(), b.id, commit, address, null)).toEqual({
      refused: "busy",
    });
    expect(await shared.receive(request(), a.id, commit, "198.51.100.8", null)).toEqual({
      result: { created: true },
    });
    const outcomes = await Promise.all(stalled);
    for (const outcome of outcomes) expect(outcome).toEqual({ refused: "too_slow" });
    // A finished upload frees its place.
    expect(await shared.receive(request(), a.id, commit, address, null)).toEqual({
      result: { created: true },
    });
  });

  test("a stalled upload times out", async () => {
    const started = Date.now();
    const outcome = await uploads().receive(paced([], 0, false), a.id, commit, randomUUID(), null);
    expect(outcome).toEqual({ refused: "too_slow" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("a slow upload that keeps sending succeeds, past the idle time", async () => {
    // Random pixels do not compress, so each chunk below is more than the progress needed.
    const bytes = await sharp(randomBytes(500 * 500 * 3), {
      raw: { width: 500, height: 500, channels: 3 },
    })
      .png()
      .toBuffer();
    expect(bytes.length).toBeGreaterThan(6 * 70 * 1024);
    const size = Math.ceil(bytes.length / 6);
    const chunks = Array.from({ length: 6 }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
    const outcome = await uploads().receive(paced(chunks, 80), a.id, commit, randomUUID(), null);
    expect(outcome).toEqual({ result: { created: true } });
  });

  test("one byte at a time cannot hold the budget past the idle time", async () => {
    const started = Date.now();
    const drip = Array.from({ length: 200 }, () => new Uint8Array(1));
    const outcome = await uploads().receive(paced(drip, 50), a.id, commit, randomUUID(), null);
    expect(outcome).toEqual({ refused: "too_slow" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("uploads in one workspace cannot block another", async () => {
    const shared = uploads();
    const big = new Uint8Array(MAX_FILE_BYTES);
    const holders = Array.from({ length: 2 }, () =>
      shared.receive(paced([big], 0, false), a.id, commit, randomUUID(), null),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    // That is this workspace's whole share, so its next upload waits for those to go.
    const request = () => new Request("http://x", { method: "POST", body: Buffer.alloc(1000) });
    expect(await shared.receive(request(), a.id, commit, randomUUID(), null)).toEqual({
      refused: "busy",
    });
    // Another workspace still has its own.
    const other = new Request("http://x", { method: "POST", body: await png() });
    expect(await shared.receive(other, b.id, commit, randomUUID(), null)).toEqual({
      result: { created: true },
    });
    await Promise.all(holders);
  });

  test("the global budget refuses uploads once it is full, across workspaces", async () => {
    const shared = uploads();
    const big = new Uint8Array(MAX_FILE_BYTES);
    // Four files' worth, held by uploads that stall after sending their bytes.
    const holders = Array.from({ length: 4 }, (_, i) =>
      shared.receive(paced([big], 0, false), `workspace-${i}`, commit, randomUUID(), null),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const request = new Request("http://x", { method: "POST", body: Buffer.alloc(1000) });
    expect(await shared.receive(request, "another-workspace", commit, randomUUID(), null)).toEqual({
      refused: "busy",
    });
    await Promise.all(holders);
  });

  test("stalled connections do not block another image", async () => {
    const shared = uploads();
    const stalled = Array.from({ length: 20 }, () =>
      shared.receive(paced([], 0, false), a.id, commit, randomUUID(), null),
    );
    const request = new Request("http://x", { method: "POST", body: await png() });
    expect(await shared.receive(request, a.id, commit, randomUUID(), null)).toEqual({
      result: { created: true },
    });
    await Promise.all(stalled);
  });
});

describe("many small files that decode to large images", () => {
  test("the decode queue is limited, whatever the file size", async () => {
    const uploads = createUploads({
      store: localStore(directory),
      secret: "s",
      publicUrl: PUBLIC_URL,
    });
    // Tiny on disk, and 16 megapixels when decoded.
    const tiny = await sharp({
      create: { width: 4000, height: 4000, channels: 3, background: "#123456" },
    })
      .png()
      .toBuffer();
    expect(tiny.length).toBeLessThan(300_000);
    const outcomes = await Promise.all(
      Array.from({ length: 30 }, () =>
        uploads.receive(
          new Request("http://x", { method: "POST", body: tiny }),
          a.id,
          async () => ({
            created: true,
          }),
          randomUUID(),
          null,
        ),
      ),
    );
    const refused = outcomes.filter((outcome) => "refused" in outcome);
    expect(refused.length).toBeGreaterThan(20);
    expect(refused.every((outcome) => outcome.refused === "busy")).toBe(true);
  }, 60_000);
});

describe("a burst of uploads", () => {
  test("it is refused past the limit and stays inside a set memory limit", async () => {
    const uploads = createUploads({
      store: localStore(directory),
      secret: "s",
      publicUrl: PUBLIC_URL,
    });
    const app = createApp({
      db,
      uploads,
      logger,
      trustedProxyHops: 1,
      checks: { postgres: ok, valkey: ok },
    });
    // Pad a 16 megapixel JPEG to the exact 5 MB limit so eight fill the global budget.
    const worst = Buffer.alloc(MAX_BYTES);
    const photo = await noise(4000, 4000).jpeg({ quality: 30 }).toBuffer();
    expect(photo.length).toBeLessThanOrEqual(MAX_BYTES);
    photo.copy(worst);

    // Three per workspace fit its 20 MB share. Each request has its own address.
    const others = await Promise.all(
      Array.from({ length: 9 }, (_, i) => createWorkspace(db, `Burst ${i}`, [ORIGIN])),
    );
    const senders = await Promise.all(
      [a, ...others].map(async ({ publicKey }) => ({
        publicKey,
        ...(await createVisitor(app, publicKey)),
      })),
    );
    const count = senders.length * 3;
    let pending = count;
    let refusedBeforeDecode = 0;
    const { promise: ready, resolve: release } = Promise.withResolvers<void>();
    const counted = () => {
      if (--pending === 0) release();
    };
    // Hold the bytes until every request has reached the budget check, before any decode.
    const body = () =>
      new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controller.enqueue(worst);
          },
          async pull(controller) {
            counted();
            await ready;
            controller.close();
          },
          cancel() {
            refusedBeforeDecode++;
            counted();
          },
        },
        { highWaterMark: 0 },
      );
    const before = process.memoryUsage().rss;
    let peak = before;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 20);
    const responses = await Promise.all(
      Array.from({ length: count }, (_, i) => {
        const sender = senders[i % senders.length];
        if (!sender) throw new Error("Missing burst sender");
        return fromOwnAddress(app).request(
          `/v1/widget/${sender.publicKey}/uploads?clientId=${randomUUID()}`,
          {
            method: "POST",
            headers: { origin: ORIGIN, authorization: `Bearer ${sender.token}` },
            body: body(),
            duplex: "half",
          } as RequestInit,
        );
      }),
    ).finally(() => clearInterval(sampler));
    expect(refusedBeforeDecode).toBe(count - 8);
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201).length).toBeGreaterThan(0);
    const busy = responses.filter((response) => response.status === 503);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy[0]?.headers.get("retry-after")).toBe("1");
    expect(statuses.every((status) => status === 201 || status === 503)).toBe(true);
    // Eight 5 MB images fit the byte budget, and only one decodes at a time.
    expect((peak - before) / 1024 / 1024).toBeLessThan(700);
    const files = await readdir(directory, { recursive: true });
    expect(files.some((file) => file.endsWith(".tmp"))).toBe(false);
  }, 60_000);
});
