import { describe, expect, test } from "vitest";
import { fakeTool, type ToolAnswer } from "../../test/import-tool.ts";
import { createImportHttp, retryTime } from "./http.ts";
import { RetryLater, SourceError } from "./source.ts";

const API = { origin: "https://api.tool.test", headers: { authorization: "Basic secret" } };

const tool = (entries: [string, ToolAnswer][]) => fakeTool(new Map(entries));

describe("the import's HTTP client", () => {
  test("the credential goes to the API origin over https, and to nothing else", async () => {
    const { transport, seen } = tool([
      ["https://api.tool.test/v1/list", { json: { ok: true } }],
      ["https://files.tool.test/a.png", { bytes: new Uint8Array([1, 2]) }],
      ["https://api.tool.test/file", { status: 302, location: "https://cdn.other.test/b" }],
      ["https://cdn.other.test/b", { bytes: new Uint8Array([3]) }],
    ]);
    const http = createImportHttp({ api: API, transport });
    expect(await http.json("https://api.tool.test/v1/list")).toEqual({ ok: true });
    expect(await http.file("https://files.tool.test/a.png", 10)).toEqual(new Uint8Array([1, 2]));
    expect(await http.file("https://api.tool.test/file", 10)).toEqual(new Uint8Array([3]));
    expect(seen.map((one) => [one.url, one.headers.authorization ?? null])).toEqual([
      ["https://api.tool.test/v1/list", "Basic secret"],
      ["https://files.tool.test/a.png", null],
      ["https://api.tool.test/file", "Basic secret"],
      ["https://cdn.other.test/b", null],
    ]);
  });

  test("an API read that leaves the origin, or goes over http, is refused before it is sent", async () => {
    const { transport, seen } = tool([
      ["https://api.tool.test/v1/move", { status: 301, location: "https://evil.test/v1/move" }],
    ]);
    const http = createImportHttp({ api: API, transport });
    await expect(http.json("http://api.tool.test/v1/list")).rejects.toBeInstanceOf(SourceError);
    await expect(http.json("https://api.tool.test/v1/move")).rejects.toBeInstanceOf(SourceError);
    expect(seen.map((one) => one.url)).toEqual(["https://api.tool.test/v1/move"]);
  });

  test("a POST sends its JSON body to the API, and a redirect of it is refused", async () => {
    const { transport, seen } = tool([
      ['https://api.tool.test/v1/list {"limit":2}', { json: { ok: true } }],
      ['https://api.tool.test/v1/move {"limit":2}', { status: 307, location: "/v1/list" }],
    ]);
    const http = createImportHttp({ api: API, transport });
    expect(await http.json("https://api.tool.test/v1/list", { limit: 2 })).toEqual({ ok: true });
    await expect(http.json("https://api.tool.test/v1/move", { limit: 2 })).rejects.toBeInstanceOf(
      SourceError,
    );
    expect(seen.map((one) => [one.url, one.body, one.headers.authorization])).toEqual([
      ["https://api.tool.test/v1/list", '{"limit":2}', "Basic secret"],
      ["https://api.tool.test/v1/move", '{"limit":2}', "Basic secret"],
    ]);
  });

  test("private addresses, ports and logins in an address are refused on every hop", async () => {
    const { transport, seen } = tool([
      ["https://files.tool.test/x", { status: 302, location: "http://169.254.169.254/latest" }],
    ]);
    const http = createImportHttp({ api: API, transport });
    for (const url of [
      "http://127.0.0.1/a",
      "http://[::1]/a",
      "https://files.tool.test:8443/a",
      "https://user:pass@files.tool.test/a",
      "file:///etc/passwd",
      "https://files.tool.test/x",
    ]) {
      await expect(http.file(url, 10)).rejects.toBeInstanceOf(SourceError);
    }
    expect(seen.map((one) => one.url)).toEqual(["https://files.tool.test/x"]);
  });

  test("a name that resolves to a private address is refused by the real client", async () => {
    const http = createImportHttp({ api: null });
    await expect(http.file("http://localhost/", 10)).rejects.toThrow("private address");
  });

  test("redirects and rate limits release their unread responses", async () => {
    const discarded: string[] = [];
    const http = createImportHttp({
      api: API,
      transport: async (url) => ({
        status: url.pathname === "/move" ? 302 : 429,
        location: "/pause",
        retryAfter: "30",
        discard: () => discarded.push(url.pathname),
        read: async () => {
          throw new Error("unexpected body read");
        },
      }),
    });
    await expect(http.json("https://api.tool.test/move")).rejects.toBeInstanceOf(RetryLater);
    expect(discarded).toEqual(["/move", "/pause"]);
  });

  test("a form goes over https only, with no API credential, and follows no redirect", async () => {
    const { transport, seen } = tool([
      ["https://api.tool.test/token", { json: { access_token: "t" } }],
      ["https://api.tool.test/moved", { status: 307, location: "https://evil.test/token" }],
    ]);
    const http = createImportHttp({ api: API, transport });
    expect(await http.form("https://api.tool.test/token", { secret: "s&1" })).toEqual({
      access_token: "t",
    });
    await expect(http.form("https://api.tool.test/moved", { secret: "s" })).rejects.toBeInstanceOf(
      SourceError,
    );
    await expect(http.form("http://api.tool.test/token", { secret: "s" })).rejects.toBeInstanceOf(
      SourceError,
    );
    expect(seen).toEqual([
      { url: "https://api.tool.test/token", headers: {}, form: "secret=s%261" },
      { url: "https://api.tool.test/moved", headers: {}, form: "secret=s" },
    ]);
  });

  test("a 429 waits for Retry-After, and a 503 waits only when it says how long", async () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    const { transport } = tool([
      ["https://api.tool.test/limited", { status: 429, retryAfter: "120" }],
      ["https://api.tool.test/crisp", { status: 420 }],
      ["https://api.tool.test/busy", { status: 503, retryAfter: "180" }],
      ["https://api.tool.test/down", { status: 503, json: { message: "Maintenance" } }],
    ]);
    const http = createImportHttp({ api: API, transport, now: () => now });
    const limited = await http.json("https://api.tool.test/limited").catch((error) => error);
    expect(limited).toBeInstanceOf(RetryLater);
    expect((limited as RetryLater).at.toISOString()).toBe("2026-12-01T10:02:00.000Z");
    const crisp = await http.json("https://api.tool.test/crisp").catch((error) => error);
    expect((crisp as RetryLater).at.toISOString()).toBe("2026-12-01T10:01:00.000Z");
    await expect(http.json("https://api.tool.test/busy")).rejects.toMatchObject({
      at: new Date(now + 180_000),
    });
    await expect(http.json("https://api.tool.test/down")).rejects.toThrow(
      "api.tool.test answered 503: Maintenance",
    );
  });

  test("an error shows the tool's words, also when it nests them", async () => {
    const { transport } = tool([
      [
        "https://api.tool.test/a",
        { status: 401, json: { error: { type: "authentication", message: "Invalid token" } } },
      ],
      [
        "https://api.tool.test/b",
        { status: 403, json: { errors: [{ code: "forbidden", message: "Upgrade to Plus" }] } },
      ],
      [
        "https://api.tool.test/c",
        { status: 400, json: { error: true, reason: "invalid_session" } },
      ],
    ]);
    const http = createImportHttp({ api: API, transport });
    await expect(http.json("https://api.tool.test/a")).rejects.toThrow(
      "api.tool.test answered 401: Invalid token",
    );
    await expect(http.json("https://api.tool.test/b")).rejects.toThrow(
      "api.tool.test answered 403: Upgrade to Plus",
    );
    await expect(http.json("https://api.tool.test/c")).rejects.toThrow(
      "api.tool.test answered 400: invalid_session",
    );
  });

  test("Retry-After takes seconds or a date, and waits at most an hour", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(retryTime("30", now).toISOString()).toBe("2026-12-01T10:00:30.000Z");
    expect(retryTime("Tue, 01 Dec 2026 10:05:00 GMT", now).toISOString()).toBe(
      "2026-12-01T10:05:00.000Z",
    );
    expect(retryTime("86400", now).toISOString()).toBe("2026-12-01T11:00:00.000Z");
    expect(retryTime("soon", now).toISOString()).toBe("2026-12-01T10:01:00.000Z");
  });

  test("an answer longer than the limit is refused rather than cut", async () => {
    const { transport } = tool([["https://files.tool.test/big", { bytes: new Uint8Array(11) }]]);
    const http = createImportHttp({ api: null, transport });
    await expect(http.file("https://files.tool.test/big", 10)).rejects.toBeInstanceOf(SourceError);
  });
});
