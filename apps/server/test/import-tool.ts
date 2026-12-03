import type { Transport, WireAnswer } from "../src/imports/http.ts";

/** One answer a fake tool gives: a JSON body, raw bytes, or a status with headers. */
export interface ToolAnswer {
  status?: number;
  json?: unknown;
  bytes?: Uint8Array;
  location?: string;
  retryAfter?: string;
}

/** A request the fake tool saw, with the headers it carried. */
interface SeenRequest {
  url: string;
  headers: Record<string, string>;
}

export type ToolRoutes = Map<string, ToolAnswer | (() => ToolAnswer | Promise<ToolAnswer>)>;

/**
 * A tool on the internet, for tests: each URL answers from `routes`, which a test may change
 * between runs, or from a function called at the request. An unknown URL answers 404.
 */
export function fakeTool(routes: ToolRoutes) {
  const seen: SeenRequest[] = [];
  const transport: Transport = async (url, headers) => {
    seen.push({ url: url.toString(), headers });
    const route = routes.get(url.toString());
    const answer = typeof route === "function" ? await route() : (route ?? { status: 404 });
    const body =
      answer.bytes ??
      (answer.json === undefined ? new Uint8Array() : Buffer.from(JSON.stringify(answer.json)));
    const wire: WireAnswer = {
      status: answer.status ?? 200,
      location: answer.location,
      retryAfter: answer.retryAfter,
      read: async (maxBytes) => (body.byteLength > maxBytes ? null : body),
    };
    return wire;
  };
  return { transport, seen };
}
