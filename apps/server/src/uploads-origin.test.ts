import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET } from "../test/env.ts";
import { png } from "../test/images.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { chatLinkUrl, createChatLink } from "./chat-link.ts";
import { loadConfig } from "./config.ts";
import { attachment, message, visitor } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { appendMessage } from "./messages.ts";
import { localStore } from "./storage.ts";
import { createUploads, type Uploads } from "./uploads.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const APP = "https://chat.example.com";
const FILES = "https://files.example.com";
const SITE = "https://site.example";
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let directory: string;
let uploads: Uploads;
let app: App;
let space: NewWorkspace;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 5).db;
  owner = database.connect("migrator", 1).db;
  directory = await mkdtemp(join(tmpdir(), "dinghy-origin-"));
  await writeFile(join(directory, "index.html"), "<!doctype html><title>Dinghy</title>");
  uploads = createUploads({
    store: localStore(directory),
    secret: AUTH_SECRET,
    publicUrl: APP,
    origin: FILES,
  });
  app = createApp({
    auth: createAuth({ db, secret: AUTH_SECRET, baseURL: APP }),
    db,
    uploads,
    logger,
    operatorDirectory: directory,
    publicUrl: APP,
    checks: { postgres: ok, valkey: ok },
  });
  space = await createWorkspace(db, "Shop", [SITE]);
}, 30_000);

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

/** Stores bytes under a content type, as if the server had, and returns a signed URL. */
async function stored(bytes: Uint8Array, contentType: string): Promise<URL> {
  const attachmentId = randomUUID();
  const storageKey = `${space.id}/${attachmentId}`;
  await uploads.store.put(storageKey, bytes, contentType);
  await withWorkspace(db, space.id, async (tx) => {
    const [row] = await tx
      .insert(visitor)
      .values({ workspaceId: space.id, userId: randomUUID() })
      .returning({ id: visitor.id });
    const { message: sent } = await appendMessage(
      tx,
      space.id,
      { kind: "visitor", visitorId: row?.id ?? "" },
      {
        clientId: randomUUID(),
        attachment: {
          type: "image",
          attachmentId,
          storageKey,
          byteSize: bytes.byteLength,
          contentType,
          width: 1,
          height: 1,
        },
      },
    );
    const rows = await tx
      .select({ type: attachment.contentType, messageId: message.id })
      .from(attachment)
      .innerJoin(
        message,
        and(eq(message.workspaceId, attachment.workspaceId), eq(message.id, attachment.messageId)),
      )
      .where(and(eq(attachment.workspaceId, space.id), eq(attachment.id, attachmentId)));
    expect(rows).toEqual([{ type: contentType, messageId: sent.id }]);
  });
  return new URL(uploads.url(space.id, attachmentId));
}

describe("a separate origin for user uploads", () => {
  test("image URLs use it, and it serves the image with headers that stop scripts", async () => {
    const url = await stored(await png(2, 2), "image/png");
    expect(url.origin).toBe(FILES);
    const response = await app.request(url.toString());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe("inline");
  });

  test("the app's origin does not serve uploads", async () => {
    const url = await stored(await png(2, 2), "image/png");
    const onApp = new URL(`${url.pathname}${url.search}`, APP);
    expect((await app.request(onApp.toString())).status).toBe(404);
  });

  test("the image origin serves nothing else", async () => {
    for (const path of ["/", "/v1/meta", "/v1/operator/me", "/invite?token=x", "/healthz"]) {
      expect((await app.request(new URL(path, FILES).toString())).status, path).toBe(404);
    }
    const url = await stored(await png(2, 2), "image/png");
    expect((await app.request(url.toString(), { method: "POST" })).status).toBe(404);
    // The app itself still works on its own origin, and its pages may show these uploads.
    const page = await app.request(new URL("/", APP).toString());
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(`img-src 'self' data: ${FILES};`);
    // The image viewer reads the file to save it on the device.
    expect(page.headers.get("content-security-policy")).toContain(`connect-src 'self' ${FILES};`);
    // The chat page from a reply email fetches a file to save it, too.
    const token = await withWorkspace(owner, space.id, async (tx) => {
      const [row] = await tx
        .insert(visitor)
        .values({ workspaceId: space.id, userId: randomUUID() })
        .returning({ id: visitor.id });
      const visitorId = row?.id ?? "";
      const { message: sent } = await appendMessage(
        tx,
        space.id,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body: "Hello" },
      );
      return createChatLink(tx, space.id, visitorId, sent.conversationId);
    });
    const chat = await app.request(chatLinkUrl(APP, token));
    expect(chat.status).toBe(200);
    expect(chat.headers.get("content-security-policy")).toContain(`connect-src 'self' ${FILES};`);
  });

  test("an HTML or SVG body is never served, whatever its row says", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const html = Buffer.from("<!doctype html><script>alert(1)</script>");
    for (const [bytes, type] of [
      [svg, "image/svg+xml"],
      [html, "text/html"],
      [html, "text/html; charset=utf-8"],
    ] as const) {
      const url = await stored(bytes, type);
      const response = await app.request(url.toString());
      expect(response.status, type).toBe(404);
      expect(await response.text()).not.toContain("<script>");
    }
  });

  const base = {
    DATABASE_URL: "postgres://x@localhost/x",
    VALKEY_URL: "redis://localhost",
    AUTH_SECRET,
    PUBLIC_URL: APP,
  };
  test("it must be another host than the app's", () => {
    expect(loadConfig({ ...base, UPLOADS_ORIGIN: FILES }).UPLOADS_ORIGIN).toBe(FILES);
    expect(() => loadConfig({ ...base, UPLOADS_ORIGIN: `${APP}/files` })).toThrow(/UPLOADS_ORIGIN/);
  });

  test("the old name IMAGES_ORIGIN still works, with the same host check", () => {
    expect(loadConfig({ ...base, IMAGES_ORIGIN: FILES }).UPLOADS_ORIGIN).toBe(FILES);
    const other = "https://uploads.example.net";
    expect(
      loadConfig({ ...base, IMAGES_ORIGIN: FILES, UPLOADS_ORIGIN: other }).UPLOADS_ORIGIN,
    ).toBe(other);
    expect(() => loadConfig({ ...base, IMAGES_ORIGIN: `${APP}/files` })).toThrow(/UPLOADS_ORIGIN/);
  });
});

describe("with no separate origin", () => {
  test("the app's origin serves uploads, with the same headers", async () => {
    const plain = createUploads({ store: uploads.store, secret: AUTH_SECRET, publicUrl: APP });
    const server = createApp({ db, uploads: plain, logger, checks: { postgres: ok, valkey: ok } });
    const real = await stored(await png(2, 2), "image/png");
    const onApp = new URL(plain.url(space.id, real.pathname.split("/").at(-1) ?? ""));
    expect(onApp.origin).toBe(APP);
    const response = await server.request(onApp.toString());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });
});
