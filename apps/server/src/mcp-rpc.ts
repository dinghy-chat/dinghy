import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { failure } from "./errors.ts";

// The JSON-RPC part of MCP over Streamable HTTP, for the workspace's own server and for the public
// one of each help center.

/**
 * 2026-07-28 has no `initialize`: each request names its version in `params._meta`, and its headers
 * repeat the version, the method and the tool's name.
 */
const STATELESS_VERSION = "2026-07-28";
/** Newest first. An `initialize` that asks for another version gets the newest. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SUPPORTED_VERSIONS = [STATELESS_VERSION, ...PROTOCOL_VERSIONS];
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
// JSON-RPC error codes, and the MCP ones past them.
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;
/** How long a client may keep the tool and prompt lists. They depend on the key, so they are private. */
const LIST_TTL_MS = 5 * 60_000;
const RpcId = z.union([z.string(), z.number()]).nullable();
export type RpcId = z.infer<typeof RpcId>;
export const RpcError = z.object({
  jsonrpc: z.literal("2.0"),
  id: RpcId,
  error: z.object({
    code: z.number().int(),
    message: z.string(),
    data: z.record(z.string(), z.unknown()).optional(),
  }),
});

const RpcMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: RpcId.optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const rpcError = (
  id: RpcId,
  code: number,
  message: string,
  data?: Record<string, unknown>,
) => ({
  jsonrpc: "2.0" as const,
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
});
export const rpcResult = (id: RpcId, result: Record<string, unknown>) => ({
  jsonrpc: "2.0" as const,
  id,
  result,
});

/** A tool's answer: its data, or an error body with a stable code, as the HTTP API gives. */
export type Outcome = { data: Record<string, unknown> } | { error: ReturnType<typeof failure> };

/** A tool's answer as MCP carries it: text for any client, and the same data as structured content. */
export function toolResult(outcome: Outcome): Record<string, unknown> {
  if ("data" in outcome) {
    return {
      content: [{ type: "text", text: JSON.stringify(outcome.data) }],
      structuredContent: outcome.data,
      isError: false,
    };
  }
  const { code, message } = outcome.error.error;
  return {
    content: [{ type: "text", text: `${code}: ${message}` }],
    structuredContent: outcome.error,
    isError: true,
  };
}

export type Params = Record<string, unknown>;

/** The `_meta` of a request's params, where a 2026-07-28 request names its version. */
const metaOf = (params: Params): Params => {
  const meta = params._meta;
  return typeof meta === "object" && meta !== null && !Array.isArray(meta) ? (meta as Params) : {};
};

/** An MCP header's value, which a client may send base64-encoded as `=?base64?...?=`. */
function headerValue(value: string | undefined): string | undefined {
  const encoded = value?.match(/^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/)?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, "base64").toString("utf8");
}

/**
 * Whether a 2026-07-28 request's headers differ from its body. A proxy routes on the headers,
 * so they must say what the body does.
 */
function headerMismatch(
  headers: { version: string | undefined; method: string | undefined; name: string | undefined },
  method: string | undefined,
  params: Params,
): boolean {
  if (headers.version !== STATELESS_VERSION || metaOf(params)[META_VERSION] !== STATELESS_VERSION) {
    return true;
  }
  if (method !== undefined && headers.method !== method) return true;
  const named = method === "tools/call" || method === "prompts/get";
  return named && (headers.name === undefined || headers.name !== params.name);
}

/** The protocol version a request asks for: its body's, or else its header's. */
function versionOf(params: Params, header: string | undefined): string | undefined {
  const asked = metaOf(params)[META_VERSION];
  return typeof asked === "string" ? asked : header;
}

type RpcAnswer = ReturnType<typeof rpcError> | ReturnType<typeof rpcResult>;

/** What one MCP server offers to the client of one request. */
export interface RpcServer {
  info: { name: string; title: string; version: string };
  instructions: string;
  /** Whether a proxy may share the lists between clients. */
  cacheScope: "private" | "public";
  listTools(): Record<string, unknown>[];
  callTool(id: RpcId, params: Params): Promise<RpcAnswer>;
  prompts?: {
    list(): Record<string, unknown>[];
    get(id: RpcId, params: Params): RpcAnswer;
  };
}

/** Answers the JSON-RPC message of a request. */
export async function answerRpc(c: Context, server: RpcServer): Promise<Response> {
  const { info, instructions, cacheScope, prompts } = server;
  const capabilities = {
    tools: { listChanged: false },
    ...(prompts !== undefined && { prompts: { listChanged: false } }),
  };

  /** Answers one request of the versions with a session handshake. */
  const answerLegacy = async (id: RpcId, method: string, params: Params) => {
    if (method === "initialize") {
      const asked = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion:
          typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0],
        capabilities,
        serverInfo: info,
        instructions,
      });
    }
    if (method === "ping") return rpcResult(id, {});
    if (method === "tools/list") return rpcResult(id, { tools: server.listTools() });
    if (method === "tools/call") return server.callTool(id, params);
    if (method === "prompts/list" && prompts) return rpcResult(id, { prompts: prompts.list() });
    if (method === "prompts/get" && prompts) return prompts.get(id, params);
    return rpcError(id, METHOD_NOT_FOUND, "This method does not exist.");
  };

  /** Answers one 2026-07-28 request, whose every result says it is complete and who answered. */
  const answerStateless = async (id: RpcId, method: string, params: Params) => {
    const complete = (result: Record<string, unknown>) =>
      rpcResult(id, {
        ...result,
        resultType: "complete",
        _meta: { [META_SERVER_INFO]: info },
      });
    if (method === "server/discover") {
      return complete({
        supportedVersions: SUPPORTED_VERSIONS,
        capabilities,
        serverInfo: info,
        instructions,
        // The instructions say the key's reply mode now, which an admin may change at any time.
        ttlMs: 0,
        cacheScope,
      });
    }
    if (method === "ping") return complete({});
    if (method === "tools/list") {
      return complete({ tools: server.listTools(), ttlMs: LIST_TTL_MS, cacheScope });
    }
    if (method === "tools/call" || (method === "prompts/get" && prompts)) {
      const answer =
        method === "prompts/get" && prompts
          ? prompts.get(id, params)
          : await server.callTool(id, params);
      return "result" in answer ? complete(answer.result) : answer;
    }
    if (method === "prompts/list" && prompts) {
      return complete({ prompts: prompts.list(), ttlMs: LIST_TTL_MS, cacheScope });
    }
    return null;
  };

  const raw: unknown = await c.req.json().catch(() => undefined);
  if (raw === undefined) return c.json(rpcError(null, PARSE_ERROR, "The body is not JSON."), 400);
  const parsed = RpcMessage.safeParse(raw);
  if (!parsed.success) {
    return c.json(rpcError(null, INVALID_REQUEST, "Send one JSON-RPC 2.0 message."), 400);
  }
  const { id, method, params = {} } = parsed.data;
  const header = c.req.header("mcp-protocol-version");
  const asked = versionOf(params, header);
  if (asked !== undefined && !SUPPORTED_VERSIONS.includes(asked)) {
    const data = { supported: SUPPORTED_VERSIONS, requested: asked };
    return c.json(
      rpcError(id ?? null, UNSUPPORTED_VERSION, "This protocol version is not supported.", data),
      400,
    );
  }
  const stateless = asked === STATELESS_VERSION || header === STATELESS_VERSION;
  if (stateless) {
    const headers = {
      version: header,
      method: headerValue(c.req.header("mcp-method")),
      name: headerValue(c.req.header("mcp-name")),
    };
    if (headerMismatch(headers, method, params)) {
      return c.json(
        rpcError(id ?? null, HEADER_MISMATCH, "The MCP headers do not match the body."),
        400,
      );
    }
  }
  // A notification, such as notifications/initialized, or a response: accepted, with no answer.
  if (id === undefined || method === undefined) return c.body(null, 202);
  if (!stateless) return c.json(await answerLegacy(id, method, params), 200);
  const answer = await answerStateless(id, method, params);
  if (answer === null)
    return c.json(rpcError(id, METHOD_NOT_FOUND, "This method does not exist."), 404);
  return c.json(answer, 200);
}
