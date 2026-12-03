import type { Transport, WireAnswer } from "../src/imports/http.ts";

/** One answer a fake tool gives: a JSON body, raw bytes, or a status with headers. */
export interface ToolAnswer {
  status?: number;
  json?: unknown;
  bytes?: Uint8Array;
  location?: string;
  retryAfter?: string;
}

/** A request the fake tool saw, with the headers and the POST body it carried. */
interface SeenRequest {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export type ToolRoutes = Map<string, ToolAnswer | (() => ToolAnswer | Promise<ToolAnswer>)>;

/**
 * A tool on the internet, for tests: each URL answers from `routes`, which a test may change
 * between runs, or from a function called at the request. A POST's route is the URL, a space and
 * its JSON body. An unknown route answers 404.
 */
export function fakeTool(routes: ToolRoutes) {
  const seen: SeenRequest[] = [];
  const transport: Transport = async (url, headers, _signal, payload) => {
    seen.push({
      url: url.toString(),
      headers,
      ...(payload === undefined ? {} : { body: payload }),
    });
    const route = routes.get(payload === undefined ? url.toString() : `${url} ${payload}`);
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
