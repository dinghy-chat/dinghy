import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createRoute, z } from "@hono/zod-openapi";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { pino } from "pino";
import { describe, expect, test, vi } from "vitest";
import { createTestDatabase } from "../test/database.ts";
import { DATABASE_URL } from "../test/env.ts";
import { type AppOptions, createApp, openApiDocument } from "./app.ts";
import * as schema from "./db/schema.ts";
import { inTurn, WORKSPACE_TURNS } from "./db/workspace-turns.ts";
import { ERROR_CODES } from "./errors.ts";
import { SCOPES } from "./oauth-authorize.ts";
import { startWorker } from "./worker.ts";
import { createWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const ok = async () => {};
const down = async () => {
  throw new Error("down");
};
const app = (options: Partial<AppOptions> = {}) =>
  createApp({
    logger,
    db: drizzle(new pg.Pool()),
    checks: { postgres: ok, valkey: ok },
    ...options,
  });

describe("app links", () => {
  test("the app claims only its own path, on iOS and Android", async () => {
    const apple = await app().request("/.well-known/apple-app-site-association");
    expect(apple.status).toBe(200);
    expect(apple.headers.get("content-type")).toContain("application/json");
    expect(await apple.json()).toEqual({
      applinks: {
        details: [
          {
            appIDs: ["46DR2RY722.chat.dinghy.operator"],
            components: [{ "/": "/open" }],
          },
        ],
      },
    });
    const android = await app().request("/.well-known/assetlinks.json");
    expect(android.status).toBe(200);
    expect(await android.json()).toMatchObject([
      { target: { namespace: "android_app", package_name: "chat.dinghy.operator" } },
    ]);
  });

  test("without the app, the link opens the same page of the web app", async () => {
    const query = "?workspace=a&conversation=b";
    const response = await app().request(`/open${query}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`/${query}`);
    expect((await app().request("/open")).headers.get("location")).toBe("/");
  });
});

describe("health", () => {
  test("the liveness route needs no service", async () => {
    const response = await app({ checks: { postgres: down, valkey: down } }).request("/healthz");
    expect(response.status).toBe(200);
  });

  test("the readiness route passes when both services answer", async () => {
    const response = await app().request("/readyz");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", postgres: "ok", valkey: "ok" });
  });

  test("the readiness route fails when Postgres is really unreachable", async () => {
    // Nothing listens on port 1.
    const pool = new pg.Pool({ connectionString: "postgres://x@127.0.0.1:1/x" });
    const postgres = async () => {
      await pool.query("select 1");
    };
    const response = await app({ checks: { postgres, valkey: ok } }).request("/readyz");
    await pool.end();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "failed",
      postgres: "failed",
      valkey: "ok",
    });
  });

  test("the readiness route passes when only Valkey is down, and says so", async () => {
    // Chat works without Valkey, so a proxy must keep sending traffic to this instance.
    const response = await app({ checks: { postgres: ok, valkey: down } }).request("/readyz");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", postgres: "ok", valkey: "failed" });
  });

  test("the readiness route and the metrics show whether the worker's passes still finish", async () => {
    const database = await createTestDatabase();
    try {
      const { db } = database.connect("app");
      const { db: workerDb } = database.connect("worker");
      const instance = app({ db, metricsToken: "metrics-token" });
      const worker = async () =>
        ((await (await instance.request("/readyz")).json()) as { worker: string }).worker;
      expect(await worker()).toBe("none");

      const running = startWorker({
        db: workerDb,
        appDb: db,
        logger,
        publicUrl: "http://localhost",
        secret: "a-test-secret",
        pollMs: 20,
      });
      try {
        await expect.poll(worker, { timeout: 5000 }).toBe("ok");
      } finally {
        await running.stop();
      }
      const metrics = await instance.request("/metrics", {
        headers: { authorization: "Bearer metrics-token" },
      });
      expect(await metrics.text()).toMatch(/^dinghy_worker_last_pass_timestamp_seconds \d/m);

      const { db: owner } = database.connect("migrator");
      await owner
        .update(schema.workerHeartbeat)
        .set({ passedAt: new Date(Date.now() - 10 * 60_000) });
      expect(await worker()).toBe("stale");
      // A stalled worker is not this instance's fault, so it stays ready.
      expect((await instance.request("/readyz")).status).toBe(200);
    } finally {
      await database.drop();
    }
    // It migrates its own database, which takes seconds while the other test files run.
  }, 30_000);
});

describe("/v1", () => {
  test("the meta route returns the name and version", async () => {
    const response = await app().request("/v1/meta");
    expect(await response.json()).toEqual({
      name: "dinghy",
      // The server package's version, which version.test.ts keeps equal to the release.
      version: JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
        .version,
      billing: false,
      signup: null,
      analytics: null,
      // This app has no mail server, so the server's admin hands out sign-in links.
      email: false,
    });
  });

  test("an invalid request gets a 400 in the standard error shape", async () => {
    const instance = app();
    instance.openapi(
      createRoute({
        method: "get",
        path: "/v1/test/{id}",
        request: { params: z.object({ id: z.uuid() }) },
        responses: { 200: { description: "ok" } },
      }),
      (c) => c.body(null, 200),
    );
    const response = await instance.request("/v1/test/not-a-uuid");
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.requestId).toEqual(expect.any(String));
  });

  test("unsupported media types use the same error envelope as invalid JSON", async () => {
    const instance = app();
    instance.openapi(
      createRoute({
        method: "post",
        path: "/v1/test",
        request: {
          body: { required: true, content: { "application/json": { schema: z.object({}) } } },
        },
        responses: { 200: { description: "ok" } },
      }),
      (c) => c.body(null, 200),
    );
    const response = await instance.request("/v1/test", { method: "POST", body: "{}" });
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({
      error: { code: "unsupported_media_type", requestId: expect.any(String) },
    });
  });

  test("an unknown route gets a 404 in the standard error shape", async () => {
    const response = await app().request("/v1/nothing");
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  test("an unhandled error gets a 500 and leaks no detail", async () => {
    const instance = app();
    instance.get("/v1/boom", () => {
      throw new Error("the database password is hunter2");
    });
    const response = await instance.request("/v1/boom");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("hunter2");
  });

  test("a request that finds no free connection in time gets a 503 busy, not a wait", async () => {
    const pool = new pg.Pool({
      connectionString: DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: 100,
    });
    const db = drizzle(pool, { schema });
    const instance = app({ db });
    instance.get("/v1/read", async (c) => c.json((await db.execute("select 1 as one")).rows));
    const taken = await pool.connect();
    try {
      const response = await instance.request("/v1/read");
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("busy");
    } finally {
      taken.release();
    }
    expect((await instance.request("/v1/read")).status).toBe(200);
    await pool.end();
  });

  test("a request that waits too long for its workspace's turn gets a 503 busy", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 100 });
    const workspaceId = crypto.randomUUID();
    const instance = app();
    instance.get("/v1/turn", async (c) =>
      c.json(await inTurn(pool, workspaceId, "write", async () => "ran")),
    );
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const running = Array.from({ length: WORKSPACE_TURNS.write }, () =>
      inTurn(pool, workspaceId, "write", () => held),
    );
    try {
      const response = await instance.request("/v1/turn");
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("busy");
    } finally {
      release();
      await Promise.all(running);
    }
    expect((await instance.request("/v1/turn")).status).toBe(200);
    await pool.end();
  });

  test("the committed OpenAPI spec is up to date", async () => {
    const committed = readFileSync(new URL("../openapi.json", import.meta.url), "utf8");
    expect(
      JSON.parse(committed),
      "Run bun run openapi:generate, then bun x biome format --write apps/server/openapi.json",
    ).toEqual(await openApiDocument());
  });

  test("the OpenAPI spec is built once, whoever asks, and a client that holds it gets 304", async () => {
    const instance = app();
    const build = vi.spyOn(instance, "getOpenAPI31Document");
    const get = (headers: Record<string, string> = {}, host = "localhost", method = "GET") =>
      instance.request(`http://${host}/v1/openapi.json`, { method, headers });
    const plain = await get();
    expect(plain.status).toBe(200);
    expect(plain.headers.get("content-type")).toBe("application/json");
    expect(plain.headers.get("content-encoding")).toBeNull();
    const text = await plain.text();
    // Another host, another client and a proxy's headers change nothing.
    const other = await get(
      { "x-forwarded-proto": "https", cookie: "dinghy.session=other", "accept-language": "fr" },
      "chat.example.com",
    );
    expect(await other.text()).toBe(text);
    const zipped = await get({ "accept-encoding": "gzip, deflate, br" });
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("vary")).toBe("Accept-Encoding");
    const bytes = Buffer.from(await zipped.arrayBuffer());
    expect(bytes.length).toBeLessThan(text.length / 5);
    expect(gunzipSync(bytes).toString()).toBe(text);
    const head = await get({}, "localhost", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("etag")).toBe(plain.headers.get("etag"));
    expect(await head.text()).toBe("");
    const held = await get({ "if-none-match": plain.headers.get("etag") ?? "" });
    expect(held.status).toBe(304);
    expect(await held.text()).toBe("");
    expect(build).toHaveBeenCalledTimes(1);
  });

  test("the OpenAPI spec names every operation once, in the form that function calling takes", async () => {
    const { paths } = (await openApiDocument()) as {
      paths: Record<string, Record<string, { operationId?: string }>>;
    };
    const names = Object.values(paths).flatMap((item) =>
      Object.values(item).map(({ operationId }) => operationId),
    );
    expect(names.filter((name) => !/^[a-zA-Z0-9]{1,64}$/.test(name ?? ""))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
    const conversations = "/v1/operator/workspaces/{workspaceId}/conversations";
    expect(paths[conversations]?.get?.operationId).toBe("getWorkspaceConversations");
    expect(paths[`${conversations}/{conversationId}`]?.patch?.operationId).toBe(
      "patchWorkspaceConversation",
    );
  });

  test("the OpenAPI spec names the OAuth scope of each route that takes an API key", async () => {
    type Scheme = Record<string, string[]>;
    const { paths, components } = (await openApiDocument()) as {
      paths: Record<string, Record<string, { security?: Scheme[] }>>;
      components: {
        securitySchemes: { oauth: { flows: { authorizationCode: { scopes: object } } } };
      };
    };
    const { scopes } = components.securitySchemes.oauth.flows.authorizationCode;
    expect(Object.keys(scopes)).toEqual([...SCOPES]);
    const scopeOf = (security: Scheme[] = []) => security.find((scheme) => scheme.oauth)?.oauth;
    const keyScope = (security: Scheme[] = []) => {
      if (security.some((scheme) => scheme.apiKey)) return ["conversations"];
      return security.some((scheme) => scheme.setupKey) ? ["setup"] : undefined;
    };
    for (const [path, item] of Object.entries(paths)) {
      for (const [method, { security }] of Object.entries(item)) {
        expect(scopeOf(security), `${method} ${path}`).toEqual(keyScope(security));
      }
    }
  });

  test("the published schemas accept real names and distinguish absent settings from null", async () => {
    const {
      components: { schemas },
      paths,
    } = (await openApiDocument()) as {
      components: { schemas: Record<string, unknown> };
      paths: object;
    };
    const selector = schemas.VisitorSelector as {
      anyOf: { properties: { name: { pattern: string } } }[];
    };
    const pattern = new RegExp(selector.anyOf[0]?.properties.name.pattern ?? "", "u");
    expect("João 李").toMatch(pattern);
    expect("João\n李").not.toMatch(pattern);
    expect(schemas.Conversation).toMatchObject({
      properties: { pageContext: { anyOf: expect.arrayContaining([{ type: "null" }]) } },
    });
    expect(schemas.Automations).toMatchObject({
      properties: { waitAlertMinutes: { anyOf: expect.arrayContaining([{ type: "null" }]) } },
    });
    expect(schemas.BusinessHours).toMatchObject({ type: "object" });
    const byKey = Object.keys(paths).filter((path) => /\/campaigns\/by-key\/[^/]+$/.test(path));
    expect(byKey).toEqual(["/v1/operator/workspaces/{workspaceId}/campaigns/by-key/{ref}"]);
  });

  test("the OpenAPI spec lists the answers that the middleware gives", async () => {
    const document = (await openApiDocument()) as {
      paths: Record<
        string,
        Record<
          string,
          { responses: object; security?: object[]; requestBody?: { content: object } }
        >
      >;
      components: {
        securitySchemes?: Record<string, unknown>;
        schemas: Record<string, { properties: { error: { properties: { code: object } } } }>;
      };
    };
    expect(Object.keys(document.components.securitySchemes ?? {}).sort()).toEqual([
      "apiKey",
      "oauth",
      "sessionCookie",
      "setupKey",
      "visitorToken",
    ]);
    expect(document.components.schemas.Error?.properties.error.properties.code).toMatchObject({
      enum: [...ERROR_CODES],
    });
    const missing: string[] = [];
    const expectAnswers = (operation: string, statuses: number[], listed: object) => {
      for (const status of statuses) {
        if (!(String(status) in listed)) missing.push(`${operation} ${status}`);
      }
    };
    const workspace = "/v1/operator/workspaces/{workspaceId}";
    const allowedWhileReadOnly = [
      "",
      "/presence",
      "/presence/leave",
      "/conversations/{conversationId}/read",
    ];
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, { responses, security, requestBody }] of Object.entries(operations)) {
        const operation = `${method.toUpperCase()} ${path}`;
        if (requestBody) {
          expectAnswers(operation, [413], responses);
          if (
            "application/json" in requestBody.content &&
            path !== "/v1/inbound-email/shipmail" &&
            path !== "/v1/mcp"
          )
            expectAnswers(operation, [415], responses);
        }
        const read = method === "get";
        // The logo and an article's image answer an <img>, which sends no Origin, and the appearance
        // answers any site, so they run before the widget's checks.
        const beforeChecks = [
          "/v1/widget/{key}/logo",
          "/v1/widget/{key}/article-images/{imageId}",
          "/v1/widget/{key}/appearance",
        ].includes(path);
        if (path.startsWith("/v1/widget/{key}/") && !beforeChecks) {
          expectAnswers(operation, [403, 429], responses);
        }
        const operatorRoute = path.startsWith("/v1/operator/");
        if (operatorRoute) {
          expectAnswers(operation, read ? [401] : [401, 403], responses);
          if (security === undefined) missing.push(`${operation} security`);
        }
        // A key has a rate limit of its own.
        if (security?.some((scheme) => "apiKey" in scheme || "setupKey" in scheme)) {
          expectAnswers(operation, operatorRoute ? [429] : [401, 429], responses);
        }
        if (path.startsWith(workspace)) {
          if (path === workspace && method === "delete") {
            expect(responses).not.toHaveProperty("402");
            expectAnswers(operation, [404], responses);
          } else expectAnswers(operation, [402, 404], responses);
          const rest = path.slice(workspace.length);
          if (!read && !allowedWhileReadOnly.includes(rest)) {
            expectAnswers(operation, [400, 503], responses);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test("every error code the server sends is in the OpenAPI enum", () => {
    const sources = ["apps/server/src", "ee/server"].flatMap((folder) =>
      readdirSync(new URL(`../../../${folder}`, import.meta.url), { recursive: true })
        .map(String)
        .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
        .map((file) =>
          readFileSync(new URL(`../../../${folder}/${file}`, import.meta.url), "utf8"),
        ),
    );
    const codes = new Set<string>();
    for (const source of sources) {
      for (const match of source.matchAll(/(?:code: |failure\(\s*)"([a-z_]+)"/g)) {
        if (match[1] !== undefined) codes.add(match[1]);
      }
    }
    const unknown = [...codes].filter((code) => !(ERROR_CODES as readonly string[]).includes(code));
    expect(unknown).toEqual([]);
  });
});

describe("metrics", () => {
  const TOKEN = "a-long-metrics-token";

  test("the route does not exist without a token in the config", async () => {
    expect((await app().request("/metrics")).status).toBe(404);
  });

  test("the route refuses a request with no token or a wrong one", async () => {
    const instance = app({ metricsToken: TOKEN });
    expect((await instance.request("/metrics")).status).toBe(401);
    const wrong = await instance.request("/metrics", {
      headers: { authorization: "Bearer wrong" },
    });
    expect(wrong.status).toBe(401);
  });

  test("a malformed authorization header keeps its WWW-Authenticate header", async () => {
    const response = await app({ metricsToken: TOKEN }).request("/metrics", {
      headers: { authorization: "Basic x" },
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
  });

  test("the route counts requests by route pattern, not by path", async () => {
    const instance = app({ metricsToken: TOKEN });
    await instance.request("/v1/meta");
    await instance.request("/v1/scanner-probe-123");
    const response = await instance.request("/metrics", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain('route="/v1/meta"');
    expect(text).not.toContain("scanner-probe-123");
  });
});

describe("logs", () => {
  function captureLogs() {
    const lines: string[] = [];
    const capture = pino({ level: "info" }, { write: (line: string) => lines.push(line) });
    const requests = () => lines.filter((line) => line.includes('"msg":"request"')).join("");
    return { lines, capture, requests };
  }

  test("a request log holds no query string", async () => {
    const { lines, capture } = captureLogs();
    await app({ logger: capture }).request("/v1/meta?token=secret-value");
    expect(lines.join("")).toContain('"route":"/v1/meta"');
    expect(lines.join("")).not.toContain("secret-value");
  });

  test("a passing health probe writes no line, and a failing one does", async () => {
    const { requests, capture } = captureLogs();
    await app({ logger: capture }).request("/healthz");
    await app({ logger: capture }).request("/readyz");
    expect(requests()).toBe("");
    await app({ logger: capture, checks: { postgres: down, valkey: ok } }).request("/readyz");
    expect(requests()).toContain('"route":"/readyz","status":503');
  });

  test("successful widget beats log unless metrics are enabled, and failures always log", async () => {
    const database = await createTestDatabase();
    try {
      const { db } = database.connect("app");
      const site = "https://app.example.com";
      const space = await createWorkspace(db, "Logs", [site]);
      const { requests, capture } = captureLogs();
      const instance = app({ db, logger: capture, metricsToken: "metrics-token" });
      const beat = (origin: string, tab: string, server = instance) =>
        server.request(`/v1/widget/${space.publicKey}/beat`, {
          method: "POST",
          headers: { origin, "content-type": "text/plain;charset=UTF-8" },
          body: JSON.stringify({ tab, page: `${origin}/pricing` }),
        });

      const defaults = captureLogs();
      const plain = app({ db, logger: defaults.capture });
      expect((await beat(site, "tab123456", plain)).status).toBe(200);
      expect(defaults.requests()).toContain('"route":"/v1/widget/:key/beat","status":200');

      expect((await beat(site, "tab123456")).status).toBe(200);
      expect(requests()).toBe("");
      const metrics = await instance.request("/metrics", {
        headers: { authorization: "Bearer metrics-token" },
      });
      const text = await metrics.text();
      const labels = 'method="POST",route="/v1/widget/:key/beat"';
      expect(text).toContain(`dinghy_http_requests_total{${labels},status="200"} 1`);
      expect(text).toContain(`dinghy_http_request_duration_seconds_count{${labels}} 1`);

      expect((await beat(site, "!")).status).toBe(400);
      expect((await beat("https://elsewhere.example", "tab123456")).status).toBe(403);
      expect(requests()).toContain('"status":400');
      // A check refused it before its route, and the log still names the route.
      expect(requests()).toContain('"route":"/v1/widget/:key/beat","status":403');
    } finally {
      await database.drop();
    }
  }, 30_000);
});
