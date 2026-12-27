import { randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator, callTool, withKey } from "../test/requests.ts";
import { SITE } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { savedReply } from "./db/schema.ts";
import type { Database } from "./db/tenant.ts";
import { type Live, noLive } from "./live.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });

let database: TestDatabase;
let owner: Database;
let auth: Auth;
let app: App;

interface SavedReply {
  id: string;
  shortcut: string;
  body: string;
}

async function team(role: "owner" | "member" = "owner") {
  const space: NewWorkspace = await createWorkspace(owner, "Acme", [SITE]);
  const { cookie } = await signedInOperator({ app, auth, owner, workspaceId: space.id, role });
  return { space, cookie };
}

const inSpace = (workspaceId: string, path: string) =>
  `/v1/operator/workspaces/${workspaceId}${path}`;
const base = (workspaceId: string) => inSpace(workspaceId, "/saved-replies");

async function list(cookie: string, workspaceId: string) {
  const response = await asOperator(app, cookie, "GET", base(workspaceId));
  expect(response.status).toBe(200);
  return ((await response.json()) as { savedReplies: SavedReply[] }).savedReplies;
}

/** The workspaces each write woke, so a test can see that open apps hear of it. */
const wakes: string[] = [];
const live: Live = {
  ...noLive,
  wake(workspaceId) {
    wakes.push(workspaceId);
  },
};

beforeAll(async () => {
  database = await createTestDatabase();
  const db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  app = createApp({ db, logger, auth, live, checks: { postgres: ok, valkey: ok } });
}, 30_000);

afterAll(async () => {
  await database.drop();
});

describe("saved replies", () => {
  test("any member adds, changes and deletes one, the list goes by shortcut, and each write wakes the apps", async () => {
    const { space, cookie } = await team("member");
    const wakesBefore = wakes.length;
    const add = (shortcut: string, body: string) =>
      asOperator(app, cookie, "POST", base(space.id), { shortcut, body });
    const refund = await add("refund", "Full refund within 30 days.");
    expect(refund.status).toBe(201);
    const made = (await refund.json()) as SavedReply;
    expect(made).toMatchObject({ shortcut: "refund" });
    expect((await add("hello", "Hi there!")).status).toBe(201);
    expect((await list(cookie, space.id)).map((one) => one.shortcut)).toEqual(["hello", "refund"]);

    const changed = await asOperator(app, cookie, "PATCH", `${base(space.id)}/${made.id}`, {
      body: "Full refund within 60 days.",
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      shortcut: "refund",
      body: "Full refund within 60 days.",
    });
    const gone = await asOperator(app, cookie, "DELETE", `${base(space.id)}/${made.id}`);
    expect(gone.status).toBe(200);
    expect((await list(cookie, space.id)).map((one) => one.shortcut)).toEqual(["hello"]);
    const again = await asOperator(app, cookie, "DELETE", `${base(space.id)}/${made.id}`);
    expect(again.status).toBe(404);
    // Two adds, a change and a delete. The missing one changed nothing.
    expect(wakes.slice(wakesBefore)).toEqual(Array(4).fill(space.id));
  });

  test("a shortcut is unique in its workspace, and only lowercase letters, digits and dashes", async () => {
    const { space, cookie } = await team();
    const add = (shortcut: string) =>
      asOperator(app, cookie, "POST", base(space.id), { shortcut, body: "Hi" });
    expect((await add("hello")).status).toBe(201);
    const taken = await add("hello");
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: { code: "saved_reply_shortcut_taken" } });
    for (const bad of ["Hello", "-hello", "hello world", "a".repeat(33)]) {
      expect((await add(bad)).status).toBe(400);
    }
    const other = (await (await add("other")).json()) as SavedReply;
    const renamed = await asOperator(app, cookie, "PATCH", `${base(space.id)}/${other.id}`, {
      shortcut: "hello",
    });
    expect(renamed.status).toBe(409);
    const empty = await asOperator(app, cookie, "PATCH", `${base(space.id)}/${other.id}`, {});
    expect(empty.status).toBe(400);
    // Another workspace has its own shortcuts.
    const elsewhere = await team();
    const theirs = await asOperator(app, elsewhere.cookie, "POST", base(elsewhere.space.id), {
      shortcut: "hello",
      body: "Hi",
    });
    expect(theirs.status).toBe(201);
  });

  test("only creating a saved reply can exceed the workspace limit", async () => {
    const response = await app.request("/v1/openapi.json");
    expect(response.status).toBe(200);
    const { paths } = (await response.json()) as {
      paths: Record<string, Record<string, { responses: Record<string, { description: string }> }>>;
    };
    const path = "/v1/operator/workspaces/{workspaceId}/saved-replies";
    expect(paths[path]?.post?.responses[409]?.description).toContain("saved_reply_limit");
    const edit = paths[`${path}/{savedReplyId}`]?.patch?.responses[409]?.description;
    expect(edit).toContain("saved_reply_shortcut_taken");
    expect(edit).not.toContain("saved_reply_limit");
  });

  test("a workspace keeps at most 200", async () => {
    const { space, cookie } = await team();
    await owner.insert(savedReply).values(
      Array.from({ length: 200 }, (_, index) => ({
        workspaceId: space.id,
        shortcut: `reply-${index}`,
        body: "Hi",
      })),
    );
    const over = await asOperator(app, cookie, "POST", base(space.id), {
      shortcut: "one-more",
      body: "Hi",
    });
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ error: { code: "saved_reply_limit" } });
  });

  test("an API key reads them, through the API and MCP, and cannot change them", async () => {
    const { space, cookie } = await team();
    const made = await asOperator(app, cookie, "POST", inSpace(space.id, "/api-keys"), {
      name: "Helper bot",
    });
    expect(made.status).toBe(201);
    const { token } = (await made.json()) as { token: string };
    await asOperator(app, cookie, "POST", base(space.id), {
      shortcut: "hello",
      body: "Hi there!",
    });
    const read = await withKey(app, token, "GET", base(space.id));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      savedReplies: [{ shortcut: "hello", body: "Hi there!" }],
    });
    const tool = await callTool(app, token, "list_saved_replies");
    expect(tool.structuredContent).toMatchObject({
      savedReplies: [{ shortcut: "hello", body: "Hi there!" }],
    });
    const add = await withKey(app, token, "POST", base(space.id), { shortcut: "bot", body: "Hi" });
    expect(add.status).toBe(403);
  });

  test("a missing saved reply is not found", async () => {
    const { space, cookie } = await team();
    const missing = await asOperator(app, cookie, "PATCH", `${base(space.id)}/${randomUUID()}`, {
      body: "Hi",
    });
    expect(missing.status).toBe(404);
  });
});
